import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import express from 'express';
import jwt from 'jsonwebtoken';
import doctorRoutes from '../src/modules/doctor/doctor.routes.js';
import { buildDraft, fromNotes, maskIdentifiers, sample } from '../src/components/scribe/draft.js';
import { reviewDigest } from '../src/shared/prescriptionReview.js';
import { approvePrescription, beginConsultation, checkedVisit, Consultation, currentConsultation, endConsultation, confirmReview } from '../src/modules/doctor/consultation.js';
import User from '../src/modules/auth/auth.model.js';
import Business from '../src/modules/business/business.model.js';
import Booking from '../src/booking/booking.model.js';
import Prescription from '../src/modules/doctor/prescription.model.js';
import { readPrescription } from '../src/modules/doctor/prescription-encryption.js';

test('labelled notes only copy supported statements and leave uncertain fields empty', () => {
  const patient = { name: 'Example Patient' };
  const notes = fromNotes([
    'Symptoms: Corrected wording', 'Diagnosis: possible condition', 'Medicine: name 0.25 mg unchanged',
    'Follow-up date: next week', 'Advice: contact Example Patient', 'Tests: unsure?', 'Free text',
  ].join('\n'), patient);
  const { fields, evidence, skipped } = buildDraft(notes);
  assert.equal(fields.symptoms, 'Corrected wording');
  assert.equal(fields.medications, 'name 0.25 mg unchanged');
  assert.deepEqual(evidence.medications, [2]);
  for (const field of ['diagnosis', 'advice', 'investigations', 'followUpDate']) assert.equal(fields[field], '');
  assert.deepEqual(skipped, [1, 3, 4, 5, 6]);
  assert.equal(buildDraft(sample).fields.diagnosis, sample[1].text.split(': ')[1]);
  assert.equal(maskIdentifiers('Example Patient example@test.in +91 9876543210', patient), '[patient] [email] [phone]');
  const dates = buildDraft(fromNotes('Follow-up date: 2098-04-01\nFollow-up date: 2099-04-01', patient));
  assert.equal(dates.fields.followUpDate, '');
  assert.deepEqual(dates.skipped, [0, 1]);
});

test('a model cannot invent a field, turn a patient statement into an order or reuse an omitted turn', () => {
  const { fields, skipped } = buildDraft([
    { role: 'patient', text: 'Diagnosis: patient belief' },
    { role: 'doctor', text: 'Discussed earlier' },
    { role: 'patient', text: 'Medicines: historical' },
    { role: 'doctor', text: 'Diagnosis: demo' },
    { role: 'omit', text: 'Advice: third party' },
    { role: 'doctor', text: 'Follow-up: next visit' },
  ], ['diagnosis', 'medications', 'medications', 'generated prose', 'advice', 'followUp']);
  assert.deepEqual(skipped, [0, 1, 2, 3]);
  assert.deepEqual(Object.values(fields).filter(Boolean), ['next visit']);
  const spoken = buildDraft([
    { role: 'doctor', text: 'My diagnosis is synthetic.' },
    { role: 'doctor', text: 'I prescribe no medication.' },
    { role: 'doctor', text: 'I advise synthetic review.' },
  ], ['diagnosis', 'medications', 'advice']);
  assert.equal(spoken.fields.diagnosis, 'My diagnosis is synthetic.');
  assert.equal(spoken.fields.medications, '');
  assert.equal(spoken.fields.advice, 'I advise synthetic review.');
  assert.equal(buildDraft(fromNotes('উপসর্গ: নমুনা')).fields.symptoms, 'নমুনা');
});

const mongo = process.env.SCRIBE_TEST_MONGO_URL;
test('live consent, scope, withdrawal, expiry and atomic encrypted approval', { skip: !mongo }, async t => {
  await mongoose.connect(mongo, { dbName: 'scribe_test_' + randomBytes(8).toString('hex') });
  t.after(async () => { await mongoose.connection.dropDatabase(); await mongoose.disconnect(); });
  await Promise.all([Consultation.init(), Prescription.init()]);
  const owner = await User.create({ name: 'Test Owner', email: 'owner@example.test', role: 'owner' });
  const business = await Business.create({
    owner: owner._id, name: 'Test Clinic', category: 'clinic', approvalStatus: 'approved', subscription: { status: 'ACTIVE', plan: 'BASIC' },
    staff: [{ name: 'Test doctor', email: 'test@example.test', doctorId: 'TEST-1' }],
  });
  const [staff] = business.staff;
  const doctor = await User.create({ name: staff.name, email: staff.email, role: 'doctor',
    doctorAccess: { status: 'ACTIVE', staffId: staff._id, businessId: business._id, doctorId: staff.doctorId } });
  const patient = await User.create({ name: 'Test patient', email: 'patient@example.test', role: 'customer' });
  const visit = await Booking.create({ businessId: business._id, assignedStaff: { staffId: staff._id }, userId: patient._id,
    duration: 10, startTime: new Date(), endTime: new Date(Date.now() + 600000), status: 'serving' });
  const env = { JWT_SECRET: randomBytes(32).toString('hex'), SCRIBE_CLINIC_ID: business.id, PRESCRIPTION_ENCRYPTION_KEY: randomBytes(32).toString('hex') };
  for (const [name, value] of Object.entries(env)) {
    const old = process.env[name];
    process.env[name] = value;
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
  }
  const body = { bookingId: visit.id, patientId: patient.id, doctorId: doctor.id, clinicId: business.id, identityConfirmed: true,
    language: 'en', consent: 'granted', noticeVersion: 3 };
  const rx = { ...body, source: 'recording', approved: true, diagnosis: 'Synthetic', medications: 'Example medicine',
    medicationsConfirmed: true, followUpDate: '2099-01-26', dateConfirmed: true };
  const checked = await checkedVisit(doctor, body);
  const record = { booking: visit._id, business: business._id, patient: patient._id, doctor: doctor._id, clinicName: business.name,
    patientName: patient.name, doctorName: doctor.name, doctorId: staff.doctorId, diagnosis: rx.diagnosis,
    medications: rx.medications, followUpDate: rx.followUpDate };
  const send = globalThis.fetch;
  const upstream = t.mock.method(globalThis, 'fetch', async () => assert.fail('No provider requests are permitted'));
  await assert.rejects(beginConsultation(doctor, { ...body, consent: undefined }), { statusCode: 400 });
  await assert.rejects(beginConsultation(doctor, { ...body, noticeVersion: 2 }), { statusCode: 409 });
  await assert.rejects(beginConsultation(doctor, { ...body, transcript: 'Private text' }), { statusCode: 400 });
  assert.deepEqual(await beginConsultation(doctor, { ...body, consent: 'declined' }), { declined: true });
  const first = await beginConsultation(doctor, body);
  assert.deepEqual(Object.keys(first).sort(), ['expiresAt', 'sessionId']);
  await assert.rejects(beginConsultation(doctor, body), { statusCode: 409 });
  const sessionBody = { ...rx, sessionId: first.sessionId };
  const approve = async () => approvePrescription(doctor, { ...sessionBody, digest: await reviewDigest(sessionBody) }, checked, record);
  await assert.rejects(approve(), { statusCode: 409 });
  const confirmation = { sessionId: first.sessionId, verified: true };
  await assert.rejects(confirmReview(doctor, { ...confirmation, verified: false }), { statusCode: 400 });
  await assert.rejects(confirmReview(doctor, { ...confirmation, turns: [] }), { statusCode: 400 });
  await confirmReview(doctor, confirmation);
  await assert.rejects(confirmReview(doctor, confirmation), { statusCode: 409 });
  await endConsultation({ sessionId: first.sessionId, reason: 'withdrawn' });
  await assert.rejects(approve(), { statusCode: 409 });
  const interrupted = await beginConsultation(doctor, body);
  await endConsultation({ sessionId: interrupted.sessionId, reason: 'closed' });
  await endConsultation({ sessionId: interrupted.sessionId, reason: 'withdrawn' });
  assert.equal(await Consultation.countDocuments({ stage: 'withdrawn' }), 2);
  const expired = await beginConsultation(doctor, body);
  await Consultation.updateOne({ active: true }, { $set: { expiresAt: new Date(0) } });
  await assert.rejects(currentConsultation(doctor, expired.sessionId), { statusCode: 409 });

  const app = express();
  app.use(express.json());
  app.use('/api/doctors', doctorRoutes);
  app.use((err, _req, res, _next) => res.status(err.statusCode || 500).end());
  const server = await new Promise((resolve, reject) => {
    const value = app.listen(0, '127.0.0.1', () => resolve(value));
    value.on('error', reject);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port + '/api/doctors/';
  const request = (who, path, input) => send(base + path, {
    method: input ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + jwt.sign({ id: who.id }, env.JWT_SECRET), 'Content-Type': 'application/json' },
    body: input && JSON.stringify(input),
  });
  const opened = await request(doctor, 'scribe/start', body);
  assert.equal(opened.status, 200);
  assert.match(opened.headers.get('cache-control'), /no-store/);
  const { sessionId } = (await opened.json()).data;
  const approval = { ...rx, sessionId };
  approval.digest = await reviewDigest(approval);
  for (const path of ['scribe/transcribe', 'scribe/extract']) {
    assert.equal((await request(doctor, path, { sessionId, turns: ['Private'] })).status, 400);
  }
  assert.equal((await request(patient, 'scribe/review', { sessionId, verified: true })).status, 403);
  assert.equal((await request(doctor, 'scribe/review', { sessionId, verified: true })).status, 204);
  await Booking.updateOne({ _id: visit._id }, { $set: { status: 'completed' } });
  await assert.rejects(approvePrescription(doctor, approval, checked, record), { statusCode: 409 });
  assert.equal(await Consultation.countDocuments({ active: true }), 1);
  await Booking.updateOne({ _id: visit._id }, { $set: { status: 'serving' } });
  assert.equal((await request(doctor, 'prescriptions', { ...approval, dateConfirmed: false })).status, 400);
  assert.equal((await request(doctor, 'prescriptions', { ...approval, medicationsConfirmed: false })).status, 400);
  const savedResponse = await request(doctor, 'prescriptions', approval);
  assert.equal(savedResponse.status, 201);
  const saved = await Prescription.findOne().select('+approval +reminderNextRunAt +prescriptionEmail');
  assert.equal(readPrescription(saved).diagnosis, 'Synthetic');
  assert.equal(saved.diagnosis, undefined);
  assert.equal(saved.medications, undefined);
  assert.equal(saved.followUpDate, undefined);
  assert.ok(saved.reminderNextRunAt instanceof Date);
  assert.equal(saved.prescriptionEmail.snapshot.linkOnly, true);
  assert.equal((await request(doctor, 'prescriptions', approval)).status, 409);
  assert.equal(await Consultation.countDocuments({ active: true }), 0);
  assert.equal((await Consultation.findById(saved.approval.consultation)).stage, 'approved');
  assert.equal(await Prescription.countDocuments(), 1);
  const other = await User.create({ name: patient.name, email: 'duplicate@example.test', role: 'customer' });
  for (const who of [doctor, patient, other]) {
    const { data } = await (await request(who, 'prescriptions')).json();
    if (who === other) assert.deepEqual(data.prescriptions, []);
    else {
      assert.equal(data.prescriptions.length, 1);
      assert.equal(data.prescriptions[0].patient, patient.id);
      assert.equal(data.prescriptions[0].medications, rx.medications);
      assert.equal(data.prescriptions[0].followUpDate, rx.followUpDate);
    }
  }
  assert.equal(upstream.mock.callCount(), 0);
  const audit = JSON.stringify(await Consultation.find().lean());
  assert.ok(!audit.includes(sessionId) && !audit.includes('Synthetic') && !audit.includes('Private'));
});
