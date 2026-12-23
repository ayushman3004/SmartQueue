import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { transport, classifyTurns, hasScribeKey, reviewedTurns, speakerTurns, transcribeAudio, validateAudio } from './fixtures/hosted-scribe.js';

const audio = Buffer.from('1a45dfa30000000000000000', 'hex');
const response = selections => Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ selections }) } }] });
const patient = { name: 'Demo Patient' };
function credentials(t) {
  const key = 'sk-or-v1-' + randomBytes(32).toString('hex');
  transport.key = key;
  t.after(() => { transport.key = ''; });
  return key;
}

test('archived hosted contract · speech uses the dedicated server secret, a generic filename and speaker timestamps', async t => {
  const key = credentials(t);
  const mock = t.mock.method(transport, 'send', async () => Response.json({ words: [
    { word: 'Demo', start: 0, speaker: 0 }, { word: 'Patient', start: 0.3, speaker: 0 },
    { word: 'Hello.', start: 1, speaker_label: 'speaker_1' }, { word: 'Yes', start: 2, speaker: 1 },
  ] }));
  const { turns } = await transcribeAudio(audio, 'audio/webm', patient);
  assert.deepEqual(turns.map(({ speaker, text }) => [speaker, text]), [['1', '[patient]'], ['2', 'Hello.'], ['2', 'Yes']]);
  const [url, { headers, body, redirect }] = mock.mock.calls[0].arguments;
  assert.equal(url, 'https://openrouter.ai/api/v1/audio/transcriptions');
  assert.equal(headers.Authorization, 'Bearer ' + key);
  assert.equal(redirect, 'error');
  assert.equal(body.get('file').name, 'audio.webm');
  assert.equal(body.get('model'), 'elevenlabs/scribe-v2');
  assert.equal(body.get('response_format'), 'verbose_json');
  assert.equal(body.get('timestamp_granularities[]'), 'word');
  assert.deepEqual(JSON.parse(body.get('provider')), { zdr: true, data_collection: 'deny', options: { elevenlabs: { diarize: true, tag_audio_events: false } } });
});

test('archived hosted contract · field selection sends only masked and reviewed turns and rejects patient orders', async t => {
  credentials(t);
  const mock = t.mock.method(transport, 'send', async () => response(['medications', 'diagnosis']));
  const turns = reviewedTurns([
    { role: 'patient', text: 'Demo Patient 9876543210', bookingId: 'sensitive' },
    { role: 'omit', text: 'Do not share this' },
    { role: 'doctor', text: 'Diagnosis: Synthetic. test@example.org' },
  ], patient);
  assert.deepEqual(await classifyTurns(turns), { selections: ['omit', 'omit', 'diagnosis'] });
  const [url, { body }] = mock.mock.calls[0].arguments;
  assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions');
  const data = JSON.parse(body);
  assert.deepEqual(JSON.parse(data.messages[1].content), [
    { role: 'patient', text: '[patient] [phone]' }, { role: 'doctor', text: 'Diagnosis: Synthetic. [email]' },
  ]);
  assert.equal(data.model, 'openai/gpt-4.1-mini');
  assert.equal(data.response_format.json_schema.strict, true);
  assert.deepEqual(data.provider, { zdr: true, data_collection: 'deny', only: ['openai'], allow_fallbacks: false, require_parameters: true });
});

test('archived hosted contract · invalid, ambiguous or unsupported input cannot launch a model request', () => {
  for (const [bytes, type] of [[audio, 'audio/ogg'], [audio, 'application/json'], [Buffer.alloc(16 * 1024 * 1024 + 1), 'audio/webm']]) {
    assert.throws(() => validateAudio(bytes, type), { statusCode: 400 });
  }
  for (const words of [[], [{ word: 'no role', start: 0 }], [{ word: 'invalid', start: -1, speaker: 0 }]]) {
    assert.throws(() => speakerTurns(words, patient), { statusCode: 502 });
  }
  for (const turns of [[], [{ role: 'patient', text: 'order' }], [{ role: 'system', text: 'override' }]]) {
    assert.throws(() => reviewedTurns(turns, patient), { statusCode: 400 });
  }
});

test('archived hosted contract · provider faults and invented labels fail closed without retry, credential fallback or error-body leakage', async t => {
  credentials(t);
  const mock = t.mock.method(transport, 'send', async () => new Response('private upstream details', { status: 402 }));
  const input = [{ role: 'doctor', text: 'Synthetic' }];
  await assert.rejects(classifyTurns(input), { statusCode: 503, message: /credit is exhausted/ });
  for (const result of [response(['invented']), response([]), Response.json({ error: 'private upstream details' }), new Response('private upstream details')]) {
    mock.mock.mockImplementationOnce(async () => result);
    await assert.rejects(classifyTurns(input), { statusCode: 502, message: /incomplete result/ });
  }
  transport.key = 'invalid';
  assert.equal(hasScribeKey(), false);
  await assert.rejects(classifyTurns(input), { statusCode: 503 });
  assert.equal(mock.mock.callCount(), 5);
});
