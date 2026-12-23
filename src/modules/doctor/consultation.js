import { createHash, randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import ApiError from '../../../utils/ApiError.js';
import Booking from '../../booking/booking.model.js';
import { doctorContext, ref, requireAssigned } from './doctor-access.js';
import { isBusinessSubscriptionActive } from '../subscription/subscription.service.js';
import { reviewDigest } from '../../shared/prescriptionReview.js';
import Prescription from './prescription.model.js';
import { scribeNoticeVersion as noticeVersion } from '../../shared/prescriptionReview.js';

const speechModel = 'browser-on-device';
const extractionModel = 'local-rules-v1';

const id = mongoose.Schema.Types.ObjectId;
const schema = new mongoose.Schema({
  business: { type: id, required: true, immutable: true },
  booking: { type: id, required: true, immutable: true },
  doctor: { type: id, required: true, immutable: true },
  staff: { type: id, required: true, immutable: true },
  patient: { type: id, required: true, immutable: true },
  aliasHash: { type: String, unique: true, required: true },
  active: Boolean, expiresAt: Date, consentAt: Date, noticeVersion: Number,
  language: String, speechModel: String, extractionModel: String, stage: String, events: [{ _id: false, action: String, at: Date }],
}, { versionKey: false });
schema.index({ business: 1, booking: 1 }, { unique: true, partialFilterExpression: { active: true } });
export const Consultation = mongoose.model('ConsultationSession', schema);
const random = () => randomBytes(32).toString('hex');
const hash = value => createHash('sha256').update(value).digest('hex');
const event = action => ({ action, at: new Date() });

export function recordingEnabled(user, business) {
  return user.role === 'doctor' && !business.adminTestKind && process.env.SCRIBE_CLINIC_ID === ref(business)
    && /^[a-f0-9]{64}$/i.test(process.env.PRESCRIPTION_ENCRYPTION_KEY || '');
}

export async function checkedVisit(user, body = {}) {
  const context = await doctorContext(user);
  if (!mongoose.isObjectIdOrHexString(body.bookingId)) throw new ApiError(400, 'Select a linked visit.');
  const booking = await Booking.findById(body.bookingId).populate('userId', 'name');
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
  if (!recordingEnabled(user, context.business) || !booking.assignedStaff?.staffId || booking.status === 'completed') {
    throw new ApiError(403, 'Recording requires an active visit assigned to a doctor at an enrolled clinic.');
  }
}

function activeSession(scope, sessionId) {
  if (typeof sessionId !== 'string' || !/^[a-f0-9]{64}$/.test(sessionId)) throw new ApiError(400, 'Select a valid scribe session.');
  return { ...scope, aliasHash: hash(sessionId), noticeVersion, active: true, expiresAt: { $gt: new Date() } };
}

export async function beginConsultation(user, body = {}) {
  const allowed = ['bookingId', 'patientId', 'clinicId', 'doctorId', 'identityConfirmed', 'noticeVersion', 'consent', 'language'];
  if (Object.keys(body).some(key => !allowed.includes(key))) throw new ApiError(400, 'Only visit and consent details are accepted.');
  const visit = await checkedVisit(user, body);
  requireRecording(user, visit);
  if (body.noticeVersion !== noticeVersion) throw new ApiError(409, 'Reload the scribe and review the on-device recording notice.');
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
    { $set: { active: false, stage: 'expired' }, $push: { events: event('expired') } });
  try {
    await Consultation.create({ ...visit.scope, aliasHash: hash(sessionId), active, expiresAt,
      consentAt: now, noticeVersion, speechModel, extractionModel, language: body.language, stage: active ? 'capture' : 'declined', events: [event(body.consent)] });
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
  if (ref(session.staff) !== ref(visit.scope.staff) || session.speechModel !== speechModel || session.extractionModel !== extractionModel) {
    throw new ApiError(409, 'The visit or recording configuration changed. Start a new session.');
  }
  return { ...visit, session };
}

// The transcript and draft stay in the browser. Only the review decision crosses this boundary.
export async function confirmReview(user, body = {}) {
  if (body.verified !== true || Object.keys(body).some(key => !['sessionId', 'verified'].includes(key))) {
    throw new ApiError(400, 'Confirm speaker and privacy review without submitting the transcript.');
  }
  const { scope } = await currentConsultation(user, body.sessionId);
  const changed = await Consultation.findOneAndUpdate({ ...activeSession(scope, body.sessionId), stage: 'capture' },
    { $set: { stage: 'draft' }, $push: { events: event('reviewed') } });
  if (!changed) throw new ApiError(409, 'Session expired or review already completed.');
}

// Possession of the random, memory-only capability can only revoke. This still works after logout.
export async function endConsultation({ sessionId, reason }) {
  if (typeof sessionId !== 'string' || !/^[a-f0-9]{64}$/.test(sessionId) ||
      !['withdrawn', 'closed', 'failed', 'expired'].includes(reason)) throw new ApiError(400, 'Invalid session closure.');
  const aliasHash = hash(sessionId);
  // A browser disconnect can precede the withdrawal request. Preserve the explicit decision.
  const eligible = reason === 'withdrawn' ? { stage: { $in: ['capture', 'transcribing', 'review', 'extracting', 'draft', 'closed', 'failed', 'expired'] } } : { active: true };
  await Consultation.updateOne({ aliasHash, ...eligible },
    { $set: { active: false, stage: reason }, $push: { events: event(reason) } });
}

export async function approvePrescription(user, body, visit, record) {
  const { source, sessionId, digest } = body;
  const { scope, booking } = visit;
  if (!['manual', 'notes', 'recording', 'demo'].includes(source) || body.approved !== true ||
      (record.medications && body.medicationsConfirmed !== true) || (record.followUpDate && body.dateConfirmed !== true)) {
    throw new ApiError(400, 'Review and explicitly approve the final prescription.');
  }
  if ((source === 'demo' && user.role !== 'admin') || (user.role === 'admin' && ref(user) !== ref(scope.patient))) {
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
    const consent = await Consultation.findOneAndUpdate({ ...activeSession(scope, sessionId), stage: 'draft', speechModel, extractionModel },
      { $set: { active: false, stage: 'approved' }, $push: { events: event('approved') } }, { session });
    if (!consent) throw new ApiError(409, 'Consent was withdrawn or the session expired.');
    const assigned = await Booking.exists({ _id: scope.booking, businessId: scope.business, userId: scope.patient,
      'assignedStaff.staffId': scope.staff, status: { $in: ['serving', 'in-progress'] } }).session(session);
    if (!assigned) throw new ApiError(409, 'The visit changed. Reopen it before continuing.');
    const [saved] = await Prescription.create([{ ...record, approval: { ...approval, consultation: consent._id } }], { session });
    return saved;
  });
}
