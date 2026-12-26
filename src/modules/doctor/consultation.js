import { createHash, randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import ApiError from '../../../utils/ApiError.js';
import Booking from '../../booking/booking.model.js';
import { doctorContext, ref, requireAssigned } from './doctor-access.js';
import { isBusinessSubscriptionActive } from '../subscription/subscription.service.js';
import { developmentPreviewNoticeVersion, reviewDigest, scribeWorkflow, speechLanguages } from '../../shared/prescriptionReview.js';
import { developmentPreview, scribeConfigured, classifyStatements, identifySpeakers, reviewedStatements } from './scribe-service.js';
import Prescription from './prescription.model.js';

const id = mongoose.Schema.Types.ObjectId;
const schema = new mongoose.Schema({
  business: { type: id, required: true, immutable: true },
  booking: { type: id, required: true, immutable: true },
  doctor: { type: id, required: true, immutable: true },
  staff: { type: id, required: true, immutable: true },
  patient: { type: id, required: true, immutable: true },
  aliasHash: { type: String, unique: true, required: true },
  active: Boolean, expiresAt: Date, consentAt: Date, noticeVersion: Number,
  previewOnly: Boolean, locale: String, stream: String, captureUntil: Date, captureComplete: Boolean,
  language: String, speechModel: String, extractionModel: String, stage: String, events: [{ _id: false, action: String, at: Date }],
}, { versionKey: false });
schema.index({ business: 1, booking: 1 }, { unique: true, partialFilterExpression: { active: true } });
export const Consultation = mongoose.model('ConsultationSession', schema);
const random = () => randomBytes(32).toString('hex');
const hash = value => createHash('sha256').update(value).digest('hex');
const event = action => ({ action, at: new Date() });
const workflow = () => developmentPreview()
  ? { noticeVersion: developmentPreviewNoticeVersion, speechModel: 'dev-vosk-v1', extractionModel: 'dev-qwen-labels-v2' }
  : scribeWorkflow;

export function recordingEnabled(user, business) {
  if (user.role === 'admin') return business.adminTestKind === 'clinic' && ref(business.owner) === ref(user)
    && (scribeConfigured() || developmentPreview());
  return scribeConfigured() && user.role === 'doctor' && !business.adminTestKind && process.env.SCRIBE_CLINIC_ID === ref(business)
    && /^[a-f0-9]{64}$/i.test(process.env.PRESCRIPTION_ENCRYPTION_KEY || '');
}

export async function checkedVisit(user, body = {}) {
  const context = await doctorContext(user);
  if (!mongoose.isObjectIdOrHexString(body.bookingId)) throw new ApiError(400, 'Select a linked visit.');
  const booking = await Booking.findById(body.bookingId).populate('userId', 'name email phone');
  requireAssigned(booking, context);
  if (!await isBusinessSubscriptionActive(context.business)) throw new ApiError(403, 'Clinic subscription inactive.');
  if (!['serving', 'completed', 'in-progress'].includes(booking.status)) throw new ApiError(400, 'Start the consultation first.');
  if (!booking.userId?._id || body.patientId !== ref(booking.userId) || body.clinicId !== ref(context.business)
      || body.doctorId !== ref(user) || body.identityConfirmed !== true) {
    throw new ApiError(409, 'Patient, doctor or clinic changed. Reopen the visit and confirm identity.');
  }
  return { context, booking, scope: { booking: booking._id, business: context.business._id,
    doctor: user._id, patient: booking.userId._id, staff: context.staff._id } };
}

function requireRecording(user, visit) {
  const { context, booking } = visit;
  if (!recordingEnabled(user, context.business) || (user.role !== 'admin' && (!booking.assignedStaff?.staffId || booking.status === 'completed'))) {
    throw new ApiError(403, 'Recording requires an active visit assigned to a doctor at an enrolled clinic.');
  }
}

function activeSession(scope, sessionId) {
  if (typeof sessionId !== 'string' || !/^[a-f0-9]{64}$/.test(sessionId)) throw new ApiError(400, 'Select a valid scribe session.');
  return { ...scope, aliasHash: hash(sessionId), ...workflow(), active: true, expiresAt: { $gt: new Date() } };
}

export async function beginConsultation(user, body = {}) {
  if (user.role === 'admin' && body.previewOnly !== true) throw new ApiError(403, 'Only preview recording is available for administrators.');
  const allowed = ['bookingId', 'patientId', 'clinicId', 'doctorId', 'identityConfirmed', 'noticeVersion', 'consent', 'language', 'locale', 'previewOnly'];
  if (Object.keys(body).some(key => !allowed.includes(key))) throw new ApiError(400, 'Only visit and consent details are accepted.');
  const visit = await checkedVisit(user, body);
  requireRecording(user, visit);
  const previewOnly = user.role === 'admin';
  const recording = workflow();
  if (body.noticeVersion !== recording.noticeVersion || body.previewOnly !== previewOnly) {
    throw new ApiError(409, 'Reload the scribe and review the recording notice.');
  }
  if (typeof body.locale !== 'string' || !Object.hasOwn(speechLanguages, body.locale)) {
    throw new ApiError(400, 'Select a supported speech language.');
  }
  if (!['granted', 'declined'].includes(body.consent) || !['en', 'hi', 'bn', 'other'].includes(body.language)) {
    throw new ApiError(400, 'Record the decision and notice language before capture.');
  }
  const active = body.consent === 'granted';
  if (active && await Prescription.exists({ booking: visit.booking._id, doctor: user._id })) {
    throw new ApiError(409, 'This visit already has an approved prescription.');
  }
  const sessionId = random();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 15 * 60000);
  await Consultation.updateMany({ booking: visit.booking._id, active: true, expiresAt: { $lte: now } },
    { $set: { active: false, stage: 'expired' }, $unset: { stream: 1 }, $push: { events: event('expired') } });
  try {
    await Consultation.create({ ...visit.scope, aliasHash: hash(sessionId), active, expiresAt,
      consentAt: now, ...recording, previewOnly, locale: body.locale, language: body.language, stage: active ? 'capture' : 'declined', events: [event(body.consent)] });
  } catch (error) {
    if (error.code === 11000) throw new ApiError(409, 'This visit already has an open recording session.');
    throw error;
  }
  return active ? { sessionId, expiresAt } : { declined: true };
}

// Recheck the original patient, clinic and current staff assignment at every transition.
export async function currentConsultation(user, sessionId) {
  const session = await Consultation.findOne(activeSession({ doctor: user._id }, sessionId)).lean();
  if (!session) throw new ApiError(409, 'The recording session has ended.');
  const visit = await checkedVisit(user, {
    bookingId: ref(session.booking), patientId: ref(session.patient), clinicId: ref(session.business),
    doctorId: ref(user), identityConfirmed: true,
  });
  requireRecording(user, visit);
  if (session.previewOnly !== (user.role === 'admin') || ref(session.staff) !== ref(visit.scope.staff)) {
    throw new ApiError(409, 'The visit or recording configuration changed. Start a new session.');
  }
  return { ...visit, session };
}

// One stream per visit across all API replicas. Pausing releases the stream,
// but the five-minute capture deadline survives reconnects and pauses.
export async function acquireStream(user, sessionId) {
  const { scope, session, booking } = await currentConsultation(user, sessionId);
  const stream = random();
  const captureUntil = session.captureUntil || new Date(Date.now() + 5 * 60000);
  const claimed = await Consultation.findOneAndUpdate({
    ...activeSession(scope, sessionId), stage: 'capture', stream: null,
    $or: [{ captureUntil: null }, { captureUntil: { $gt: new Date() } }],
  }, { $set: { stream, captureUntil, captureComplete: false } }, { returnDocument: 'after' }).lean();
  if (!claimed) throw new ApiError(409, 'The recording is already in progress or ended.');
  return { session: claimed, patient: booking.userId };
}

export async function releaseStream(session, { complete = false } = {}) {
  const result = await Consultation.updateOne({ _id: session._id, stream: session.stream, active: true, stage: 'capture' },
    { $unset: { stream: 1 }, $set: { captureComplete: complete } });
  return result.modifiedCount === 1;
}

export async function suggestSpeakerRoles(user, body = {}, signal) {
  if (!body || Object.keys(body).some(key => !['sessionId', 'segments'].includes(key))) {
    throw new ApiError(400, 'Only the session and speech segments are accepted.');
  }
  const checkCapture = async () => {
    const { booking, session } = await currentConsultation(user, body.sessionId);
    if (signal?.aborted || session.stage !== 'capture' || session.stream || !session.captureComplete) {
      throw new ApiError(409, 'Finish recording before checking speakers.');
    }
    return booking.userId;
  };
  const patient = await checkCapture();
  const suggestions = await identifySpeakers(body.segments, patient, signal);
  // Discard late replies after withdrawal, reassignment, expiry or review.
  await checkCapture();
  return suggestions;
}

export async function confirmReview(user, body = {}, signal) {
  if (body.verified !== true || Object.keys(body).some(key => !['sessionId', 'verified', 'turns'].includes(key))) {
    throw new ApiError(400, 'Confirm speaker and privacy review.');
  }
  const { scope, booking } = await currentConsultation(user, body.sessionId);
  const turns = reviewedStatements(body.turns, booking.userId);
  const filter = () => activeSession(scope, body.sessionId);
  const changed = await Consultation.findOneAndUpdate({ ...filter(), stage: 'capture', stream: null, captureComplete: true },
    { $set: { stage: 'extracting' }, $push: { events: event('reviewed') } });
  if (!changed) throw new ApiError(409, 'Recording incomplete or already reviewed.');
  try {
    const result = await classifyStatements(turns, signal).catch(() => ({ fallback: true }));
    if (signal?.aborted) throw new ApiError(409, 'Review interrupted.');
    await currentConsultation(user, body.sessionId);
    const updated = await Consultation.updateOne({ ...filter(), stage: 'extracting' }, { $set: { stage: 'draft' } });
    if (!updated.modifiedCount) throw new ApiError(409, 'The recording session has ended.');
    if (signal?.aborted) throw new ApiError(409, 'Review interrupted.');
    return result;
  } catch (error) {
    // Only the request that claimed review may release the visit on failure.
    await endConsultation({ sessionId: body.sessionId, reason: 'failed' });
    throw error;
  }
}

// Possession of the random, memory-only capability can only revoke. This still works after logout.
export async function endConsultation({ sessionId, reason }) {
  if (typeof sessionId !== 'string' || !/^[a-f0-9]{64}$/.test(sessionId) ||
      !['withdrawn', 'closed', 'failed', 'expired'].includes(reason)) throw new ApiError(400, 'Invalid session closure.');
  const aliasHash = hash(sessionId);
  // A browser disconnect can precede the withdrawal request. Preserve the explicit decision.
  const eligible = reason === 'withdrawn' ? { stage: { $in: ['capture', 'transcribing', 'review', 'extracting', 'draft', 'closed', 'failed', 'expired'] } } : { active: true };
  await Consultation.updateOne({ aliasHash, ...eligible },
    { $set: { active: false, stage: reason }, $unset: { stream: 1 }, $push: { events: event(reason) } });
}

export async function approvePrescription(user, body, visit, record) {
  const { source, sessionId, digest } = body;
  const { scope, booking } = visit;
  if (source === 'demo') throw new ApiError(403, 'Sample prescriptions are no longer supported.');
  if (!['manual', 'notes', 'recording'].includes(source) || body.approved !== true ||
      (record.medications && body.medicationsConfirmed !== true) || (record.followUpDate && body.dateConfirmed !== true)) {
    throw new ApiError(400, 'Review and explicitly approve the final prescription.');
  }
  if (user.role === 'admin' && (source === 'recording' || ref(user) !== ref(scope.patient))) {
    throw new ApiError(403, 'Test drafts can only be saved to your own test visit.');
  }
  if (source !== 'recording' && sessionId) throw new ApiError(400, 'Invalid prescription source.');
  if (source === 'recording') requireRecording(user, visit);
  const expected = await reviewDigest({ ...record, bookingId: ref(booking), doctorId: ref(user), clinicId: ref(scope.business),
    patientId: ref(scope.patient), source, sessionId });
  if (digest !== expected) throw new ApiError(409, 'The reviewed prescription changed. Check the preview again.');
  const approval = { source, version: 1, at: new Date(), digest, staff: scope.staff };
  if (source !== 'recording') return Prescription.create({ ...record, approval });
  return mongoose.connection.transaction(async session => {
    const consent = await Consultation.findOneAndUpdate({ ...activeSession(scope, sessionId), previewOnly: false, stage: 'draft' },
      { $set: { active: false, stage: 'approved' }, $push: { events: event('approved') } }, { session });
    if (!consent) throw new ApiError(409, 'Consent was withdrawn or the session expired.');
    const assigned = await Booking.exists({ _id: scope.booking, businessId: scope.business, userId: scope.patient,
      'assignedStaff.staffId': scope.staff, status: { $in: ['serving', 'in-progress'] } }).session(session);
    if (!assigned) throw new ApiError(409, 'The visit changed. Reopen it before continuing.');
    const [saved] = await Prescription.create([{ ...record, approval: { ...approval, consultation: consent._id } }], { session });
    return saved;
  });
}
