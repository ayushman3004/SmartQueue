import WebSocket from 'ws';
import ApiError from '../../../utils/ApiError.js';
import { prescriptionKeys, speakerBatchSize, speechLanguages } from '../../shared/prescriptionReview.js';
import { maskIdentifiers } from '../../shared/scribePrivacy.js';

const unavailable = () => new ApiError(503, 'The scribe is unavailable. Try again or use notes.');

// Clinical recording always requires Render's internal service address.
export function scribeConfigured(env = process.env) {
  return /^serveq-scribe(?:-[a-z0-9-]{1,45})?:10000$/.test(env.SCRIBE_INTERNAL_ADDRESS || '') &&
    /^[a-f0-9]{64}$/i.test(env.SCRIBE_SERVICE_TOKEN || '');
}

// A separate credential opts a development API into the local admin preview.
// Never redirect a configured Render service or use its token on loopback.
export function developmentPreview(env = process.env) {
  return env.NODE_ENV === 'development' && !env.RENDER && !env.SCRIBE_CLINIC_ID &&
    !env.SCRIBE_INTERNAL_ADDRESS && !env.SCRIBE_SERVICE_TOKEN &&
    /^[a-f0-9]{64}$/i.test(env.SCRIBE_DEV_PREVIEW_TOKEN || '');
}

function service() {
  if (developmentPreview()) return {
    address: '127.0.0.1:19161',
    headers: { Authorization: 'Bearer ' + process.env.SCRIBE_DEV_PREVIEW_TOKEN },
  };
  if (!scribeConfigured()) throw unavailable();
  return {
    address: process.env.SCRIBE_INTERNAL_ADDRESS,
    headers: { Authorization: 'Bearer ' + process.env.SCRIBE_SERVICE_TOKEN },
  };
}

async function request(path, signal, turns) {
  const { address, headers } = service();
  try {
    const response = await fetch('http://' + address + path, {
      method: turns ? 'POST' : 'GET', redirect: 'error', cache: 'no-store',
      headers: { ...headers, ...(turns && { 'Content-Type': 'application/json' }) },
      body: turns && JSON.stringify(turns),
      signal: AbortSignal.any([AbortSignal.timeout(turns ? 60000 : 5000), ...(signal ? [signal] : [])]),
    });
    if (!response.ok || !/^application\/json\b/.test(response.headers.get('content-type')) ||
        Number(response.headers.get('content-length')) > 8192) {
      await response.body?.cancel();
      throw unavailable();
    }
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body) {
      length += chunk.byteLength;
      if (length > 8192) throw unavailable();
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch { throw unavailable(); }
}

export async function scribeLanguages() {
  const { languages } = await request('/ready');
  const supported = Object.keys(speechLanguages).filter(locale => Array.isArray(languages) && languages.includes(locale));
  if (!supported.length) throw unavailable();
  return supported;
}

export function speechSocket(locale) {
  if (!Object.hasOwn(speechLanguages, locale)) throw unavailable();
  const { address, headers } = service();
  return new WebSocket('ws://' + address + '/live/' + locale, {
    headers, handshakeTimeout: 5000, maxPayload: 64000, perMessageDeflate: false, followRedirects: false,
  });
}

// Before speaker review, send only masked text in transcript order. A label
// can never replace the transcript or supply a prescription field.
export async function identifySpeakers(segments, patient, signal) {
  if (!Array.isArray(segments) || !segments.length || segments.length > speakerBatchSize ||
      segments.some(text => typeof text !== 'string' || !text.trim() || text.length > 10000)) {
    throw new ApiError(400, `Send up to ${speakerBatchSize} transcript segments at a time.`);
  }
  const masked = segments.map(text => maskIdentifiers(text.trim(), patient));
  if (Buffer.byteLength(JSON.stringify(masked)) > 64000) throw new ApiError(400, 'Keep the transcript under 64 KB.');
  const { roles } = await request('/roles', signal, masked);
  if (!Array.isArray(roles) || roles.length !== masked.length ||
      roles.some(role => !['doctor', 'patient', 'unknown'].includes(role))) throw unavailable();
  return { roles };
}

export function reviewedStatements(turns, patient) {
  if (!Array.isArray(turns) || turns.length > 250 || Buffer.byteLength(JSON.stringify(turns)) > 64000) {
    throw new ApiError(400, 'Keep the reviewed transcript to 250 lines and 64 KB.');
  }
  return turns.map(turn => {
    if (!['doctor', 'patient'].includes(turn?.role) || Object.keys(turn).length !== 2 ||
        typeof turn.text !== 'string' || !turn.text.trim() || turn.text.length > 10000) {
      throw new ApiError(400, 'Verify each speaker and statement.');
    }
    const text = maskIdentifiers(turn.text.trim(), patient);
    if (/\[(patient|email|phone|ID)\]/i.test(text)) throw new ApiError(400, 'Remove personal details before review.');
    return { role: turn.role, text };
  });
}

export async function classifyStatements(turns, signal) {
  if (!turns.length) return { selections: [] };
  const { selections } = await request('/classify', signal, turns);
  if (!Array.isArray(selections) || selections.length !== turns.length ||
      selections.some(field => field !== 'omit' && !prescriptionKeys.includes(field))) throw unavailable();
  return { selections: selections.map((field, index) =>
    turns[index].role === 'doctor' || field === 'symptoms' ? field : 'omit') };
}
