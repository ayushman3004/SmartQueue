import test from 'node:test';
import { EventEmitter, once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { Server } from 'socket.io';
import { io as connect } from 'socket.io-client';
import { initSocket } from '../realtime/socket.js';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import express from 'express';
import jwt from 'jsonwebtoken';
import doctorRoutes from '../src/modules/doctor/doctor.routes.js';
import { buildDraft, fromNotes, maskIdentifiers } from '../src/components/scribe/draft.js';
import { developmentPreviewNoticeVersion, reviewDigest, scribeWorkflow } from '../src/shared/prescriptionReview.js';
import { acquireStream, releaseStream, approvePrescription, beginConsultation, checkedVisit, Consultation, currentConsultation, endConsultation, confirmReview } from '../src/modules/doctor/consultation.js';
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
test('Render consent, live speech, scope, withdrawal, expiry and atomic encrypted approval', { skip: !mongo }, async t => {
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
  const env = { SCRIBE_INTERNAL_ADDRESS: 'serveq-scribe-test:10000', SCRIBE_SERVICE_TOKEN: randomBytes(32).toString('hex'),
    JWT_SECRET: randomBytes(32).toString('hex'), SCRIBE_CLINIC_ID: business.id, PRESCRIPTION_ENCRYPTION_KEY: randomBytes(32).toString('hex') };
  for (const [name, value] of Object.entries(env)) {
    const old = process.env[name];
    process.env[name] = value;
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
  }
  const body = { bookingId: visit.id, patientId: patient.id, doctorId: doctor.id, clinicId: business.id, identityConfirmed: true,
    language: 'en', consent: 'granted', noticeVersion: scribeWorkflow.noticeVersion, locale: 'en-IN', previewOnly: false };
  const rx = { ...body, source: 'recording', approved: true, diagnosis: 'Synthetic', medications: 'Example medicine',
    medicationsConfirmed: true, followUpDate: '2099-01-26', dateConfirmed: true };
  const checked = await checkedVisit(doctor, body);
  const record = { booking: visit._id, business: business._id, patient: patient._id, doctor: doctor._id, clinicName: business.name,
    patientName: patient.name, doctorName: doctor.name, doctorId: staff.doctorId, diagnosis: rx.diagnosis,
    medications: rx.medications, followUpDate: rx.followUpDate };
  const send = globalThis.fetch;
  const upstream = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer ' + env.SCRIBE_SERVICE_TOKEN);
    if (url === 'http://serveq-scribe-test:10000/ready') return Response.json({ languages: ['en-IN'] });
    if (url === 'http://serveq-scribe-test:10000/roles') {
      assert.deepEqual(JSON.parse(options.body), ['Hello [patient]', 'Synthetic complaint', 'Unclear']);
      return Response.json({ roles: ['doctor', 'patient', 'unknown'] });
    }
    assert.equal(url, 'http://serveq-scribe-test:10000/classify');
    assert.deepEqual(JSON.parse(options.body), [{ role: 'doctor', text: 'Synthetic statement' }]);
    return Response.json({ selections: ['diagnosis'] });
  });
  await assert.rejects(beginConsultation(doctor, { ...body, consent: undefined }), { statusCode: 400 });
  await assert.rejects(beginConsultation(doctor, { ...body, noticeVersion: 2 }), { statusCode: 409 });
  await assert.rejects(beginConsultation(doctor, { ...body, noticeVersion: 3 }), { statusCode: 409 });
  await assert.rejects(beginConsultation(doctor, { ...body, noticeVersion: 4 }), { statusCode: 409 });
  await assert.rejects(beginConsultation(doctor, { ...body, noticeVersion: 5 }), { statusCode: 409 });
  await assert.rejects(beginConsultation(doctor, { ...body, engine: 'cloud' }), { statusCode: 400 });
  await assert.rejects(beginConsultation(doctor, { ...body, locale: ['hi-IN'] }), { statusCode: 400 });
  await assert.rejects(beginConsultation(doctor, { ...body, transcript: 'Private text' }), { statusCode: 400 });
  assert.deepEqual(await beginConsultation(doctor, { ...body, consent: 'declined' }), { declined: true });
  const first = await beginConsultation(doctor, body);
  assert.deepEqual(Object.keys(first).sort(), ['expiresAt', 'sessionId']);
  await assert.rejects(beginConsultation(doctor, body), { statusCode: 409 });
  const sessionBody = { ...rx, sessionId: first.sessionId };
  const approve = async () => approvePrescription(doctor, { ...sessionBody, digest: await reviewDigest(sessionBody) }, checked, record);
  await assert.rejects(approve(), { statusCode: 409 });
  const confirmation = { sessionId: first.sessionId, verified: true, turns: [] };
  await assert.rejects(confirmReview(doctor, { ...confirmation, verified: false }), { statusCode: 400 });
  await assert.rejects(confirmReview(doctor, confirmation), { statusCode: 409 });
  const stream = await acquireStream(doctor, first.sessionId);
  await assert.rejects(acquireStream(doctor, first.sessionId), { statusCode: 409 });
  await assert.rejects(confirmReview(doctor, confirmation), { statusCode: 409 });
  assert.equal(await releaseStream(stream.session), true);
  await assert.rejects(confirmReview(doctor, confirmation), { statusCode: 409 });
  const resumed = await acquireStream(doctor, first.sessionId);
  assert.deepEqual(resumed.session.captureUntil, stream.session.captureUntil);
  assert.equal(await releaseStream(resumed.session, { complete: true }), true);
  await confirmReview(doctor, confirmation);
  await assert.rejects(confirmReview(doctor, confirmation), { statusCode: 409 });
  await endConsultation({ sessionId: first.sessionId, reason: 'withdrawn' });
  await assert.rejects(approve(), { statusCode: 409 });
  const interrupted = await beginConsultation(doctor, body);
  await endConsultation({ sessionId: interrupted.sessionId, reason: 'closed' });
  await endConsultation({ sessionId: interrupted.sessionId, reason: 'withdrawn' });
  assert.equal(await Consultation.countDocuments({ stage: 'withdrawn' }), 2);
  // An interrupted browser cannot be relied on to send a separate close request.
  const reviewing = await beginConsultation(doctor, body);
  const recording = await acquireStream(doctor, reviewing.sessionId);
  await releaseStream(recording.session, { complete: true });
  const controller = new AbortController();
  upstream.mock.mockImplementationOnce(async () => {
    controller.abort();
    throw new Error('Disconnected');
  });
  await assert.rejects(confirmReview(doctor, {
    sessionId: reviewing.sessionId, verified: true, turns: [{ role: 'doctor', text: 'Synthetic statement' }],
  }, controller.signal), { statusCode: 409 });
  const abandoned = await Consultation.findById(recording.session._id);
  assert.equal(abandoned.active, false);
  assert.equal(abandoned.stage, 'failed');
  assert.equal(abandoned.events.at(-1).action, 'failed');
  await endConsultation({ sessionId: reviewing.sessionId, reason: 'withdrawn' });
  assert.equal((await Consultation.findById(recording.session._id)).stage, 'withdrawn');
  const hosted = await beginConsultation(doctor, body);
  const { session: remote } = await currentConsultation(doctor, hosted.sessionId);
  assert.equal(remote.speechModel, 'render-vosk-v1');
  assert.equal(remote.extractionModel, 'render-qwen-labels-v2');
  await Consultation.updateOne({ _id: remote._id }, { $set: { noticeVersion: 3 } });
  await assert.rejects(currentConsultation(doctor, hosted.sessionId), { statusCode: 409 });
  await endConsultation({ sessionId: hosted.sessionId, reason: 'withdrawn' });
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
  const status = await request(doctor, 'scribe/status');
  assert.deepEqual((await status.json()).data, { languages: ['en-IN'] });
  const io = new Server(server);
  t.after(() => io.close());
  const frames = [];
  initSocket(io, { connectSpeech(locale) {
    assert.equal(locale, 'en-IN');
    const speech = new EventEmitter();
    const message = result => speech.emit('message', JSON.stringify(result));
    speech.terminate = () => {};
    speech.send = pcm => {
      frames.push(pcm);
      message(pcm === 'finish' ? { text: 'Test patient', start: 0, done: true } : { partial: 'Live' });
    };
    queueMicrotask(() => message({ ready: true }));
    return speech;
  } });
  const openSocket = () => connect(new URL(base).origin, { transports: ['websocket'], reconnection: false,
    extraHeaders: { Cookie: 'token=' + jwt.sign({ id: doctor.id }, env.JWT_SECRET) } });
  const lost = await beginConsultation(doctor, body);
  const lostClient = openSocket();
  t.after(() => lostClient.disconnect());
  const connected = once(lostClient, 'scribe:ready', { signal: AbortSignal.timeout(5000) });
  lostClient.emit('scribe:open', lost.sessionId);
  await connected;
  const lostId = (await currentConsultation(doctor, lost.sessionId)).session._id;
  lostClient.disconnect();
  for (let i = 0; i < 100 && await Consultation.exists({ _id: lostId, active: true }); i++) await delay(20);
  const disconnected = await Consultation.findById(lostId);
  assert.equal(disconnected.stage, 'failed');
  assert.equal(disconnected.stream, undefined);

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
  const speakers = { sessionId, segments: ['Hello Test patient', 'Synthetic complaint', 'Unclear'] };
  assert.equal((await request(patient, 'scribe/roles', speakers)).status, 403);
  assert.equal((await request(doctor, 'scribe/roles', speakers)).status, 409);
  const streamClient = openSocket();
  t.after(() => streamClient.disconnect());
  const ready = once(streamClient, 'scribe:ready', { signal: AbortSignal.timeout(5000) });
  streamClient.emit('scribe:open', sessionId);
  const [capture] = await ready;
  assert.ok(capture.remainingMs > 0 && capture.remainingMs <= 300000);
  const receive = () => once(streamClient, 'scribe:result', { signal: AbortSignal.timeout(5000) });
  const partial = receive();
  streamClient.emit('scribe:frame', Buffer.alloc(6400));
  assert.deepEqual(await partial, [{ partial: 'Live' }]);
  const final = receive();
  streamClient.emit('scribe:finish');
  assert.deepEqual(await final, [{ text: '[patient]', start: 0, done: true }]);
  streamClient.disconnect();
  assert.deepEqual(frames, [Buffer.alloc(6400), 'finish']);
  assert.equal((await request(doctor, 'scribe/roles', { ...speakers, patientId: patient.id })).status, 400);
  const suggestions = await request(doctor, 'scribe/roles', speakers);
  assert.equal(suggestions.status, 200);
  assert.match(suggestions.headers.get('cache-control'), /no-store/);
  assert.deepEqual((await suggestions.json()).data, { roles: ['doctor', 'patient', 'unknown'] });
  assert.equal((await currentConsultation(doctor, sessionId)).session.stage, 'capture');
  await assert.rejects(approvePrescription(doctor, approval, checked, record), { statusCode: 409 });
  const review = { sessionId, verified: true, turns: [{ role: 'doctor', text: 'Synthetic statement' }] };
  assert.equal((await request(doctor, 'scribe/review', { ...review, verified: false })).status, 400);
  const analysis = await request(doctor, 'scribe/review', review);
  assert.equal(analysis.status, 200);
  assert.deepEqual((await analysis.json()).data, { selections: ['diagnosis'] });
  assert.equal((await request(doctor, 'scribe/roles', speakers)).status, 409);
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
  assert.equal(upstream.mock.callCount(), 4);
  const admin = await User.create({ role: 'admin', name: 'Test admin', email: 'admin@example.test' });
  const testBusiness = await Business.create({
    owner: admin._id, name: 'Preview Clinic', category: 'clinic', adminTestKind: 'clinic', approvalStatus: 'approved',
    subscription: { status: 'ACTIVE', plan: 'PRO' }, staff: [{ name: 'Test admin', email: admin.email, doctorId: 'TEST-2' }],
  });
  const preview = await Booking.create({ businessId: testBusiness._id, assignedStaff: { staffId: testBusiness.staff[0]._id },
    userId: admin._id, duration: 10, startTime: new Date(), endTime: new Date(Date.now() + 600000), status: 'serving' });
  const adminInput = { ...body, clinicId: testBusiness.id, doctorId: admin.id, bookingId: preview.id, patientId: admin.id };
  await assert.rejects(beginConsultation(admin, adminInput), { statusCode: 403 });
  const previewInput = { ...adminInput, previewOnly: true };
  const testSession = await beginConsultation(admin, previewInput);
  assert.equal((await currentConsultation(admin, testSession.sessionId)).session.previewOnly, true);
  await assert.rejects(approvePrescription(admin, { ...approval, sessionId: testSession.sessionId },
    await checkedVisit(admin, previewInput), record), { statusCode: 403 });
  await endConsultation({ sessionId: testSession.sessionId, reason: 'closed' });

  await t.test('development preview requires its own notice and only allows the admin test clinic', async t => {
    const token = randomBytes(32).toString('hex');
    const options = { NODE_ENV: 'development', RENDER: '', SCRIBE_INTERNAL_ADDRESS: '', SCRIBE_SERVICE_TOKEN: '',
      SCRIBE_CLINIC_ID: '', SCRIBE_DEV_PREVIEW_TOKEN: token };
    for (const [key, value] of Object.entries(options)) {
      const old = process.env[key];
      process.env[key] = value;
      t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
    }
    upstream.mock.mockImplementationOnce(async (url, init) => {
      assert.equal(url, 'http://127.0.0.1:19161/ready');
      assert.equal(init.headers.Authorization, 'Bearer ' + token);
      return Response.json({ languages: ['en-US', 'en-IN', 'hi-IN'] });
    });
    const status = await request(admin, 'scribe/status');
    assert.deepEqual((await status.json()).data, { languages: ['en-US', 'en-IN', 'hi-IN'], localPreview: true });
    assert.equal((await request(doctor, 'scribe/status')).status, 503);
    await assert.rejects(beginConsultation(doctor, body), { statusCode: 403 });
    await assert.rejects(beginConsultation(admin, previewInput), { statusCode: 409 });
    await assert.rejects(beginConsultation(admin, { ...previewInput, noticeVersion: 6 }), { statusCode: 409 });
    const local = await beginConsultation(admin, { ...previewInput, noticeVersion: developmentPreviewNoticeVersion });
    const { session } = await currentConsultation(admin, local.sessionId);
    assert.equal(session.previewOnly, true);
    assert.equal(session.speechModel, 'dev-vosk-v1');
    assert.equal(session.extractionModel, 'dev-qwen-labels-v2');
    const claim = await acquireStream(admin, local.sessionId);
    await releaseStream(claim.session, { complete: true });
    upstream.mock.mockImplementationOnce(async (url, init) => {
      assert.equal(url, 'http://127.0.0.1:19161/roles');
      assert.equal(init.headers.Authorization, 'Bearer ' + token);
      return Response.json({ roles: ['patient'] });
    });
    const localRoles = { sessionId: local.sessionId, segments: ['Synthetic example'] };
    assert.deepEqual((await (await request(admin, 'scribe/roles', localRoles)).json()).data, { roles: ['patient'] });
    process.env.SCRIBE_INTERNAL_ADDRESS = env.SCRIBE_INTERNAL_ADDRESS;
    process.env.SCRIBE_SERVICE_TOKEN = env.SCRIBE_SERVICE_TOKEN;
    await assert.rejects(currentConsultation(admin, local.sessionId), { statusCode: 409 });
    delete process.env.SCRIBE_INTERNAL_ADDRESS;
    delete process.env.SCRIBE_SERVICE_TOKEN;
    upstream.mock.mockImplementationOnce(async () => {
      await endConsultation({ sessionId: local.sessionId, reason: 'withdrawn' });
      return Response.json({ roles: ['doctor'] });
    });
    assert.equal((await request(admin, 'scribe/roles', localRoles)).status, 409);
  });
  const audit = JSON.stringify(await Consultation.find().lean());
  assert.ok(!audit.includes(sessionId) && !audit.includes('Synthetic') && !audit.includes('Private'));
});
