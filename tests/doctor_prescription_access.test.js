import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import express from 'express';
import jwt from 'jsonwebtoken';
import { reviewDigest } from '../src/shared/prescriptionReview.js';
import doctorRoutes from '../src/modules/doctor/doctor.routes.js';
import User from '../src/modules/auth/auth.model.js';
import Business from '../src/modules/business/business.model.js';
import Queue from '../src/queue/queue.model.js';
import Booking from '../src/booking/booking.model.js';
import Prescription from '../src/modules/doctor/prescription.model.js';
import { requireAssigned } from '../src/modules/doctor/doctor-access.js';
import { readPrescription } from '../src/modules/doctor/prescription-encryption.js';

const clinicId = '111111111111111111111111';
const doctorId = '222222222222222222222222';
const otherDoctorId = '333333333333333333333333';
const patientId = '444444444444444444444444';
const bookingId = '555555555555555555555555';
const rxId = '666666666666666666666666';
const staff = { _id: '777777777777777777777777', name: 'Dr. Demo', email: 'doctor@example.test', doctorId: 'DEMO-10' };
const clinic = { subscription: { status: 'ACTIVE', plan: 'BASIC' }, _id: clinicId, owner: 'owner', name: 'Demo Clinic', category: 'clinic', approvalStatus: 'approved', staff: [staff] };
const doctor = { _id: doctorId, role: 'doctor', email: staff.email, doctorAccess: { businessId: clinicId, staffId: staff._id, doctorId: staff.doctorId, status: 'ACTIVE' } };
const patient = { _id: patientId, role: 'customer', name: 'Demo Patient' };
const visit = { _id: bookingId, businessId: clinicId, userId: patient, status: 'serving', assignedStaff: { staffId: staff._id, name: staff.name } };

test('a stable staff ID takes precedence over a reused name, and ambiguous old assignments are rejected', () => {
  const context = { business: clinic, staff };
  assert.doesNotThrow(() => requireAssigned(visit, context));
  assert.throws(() => requireAssigned({ ...visit, assignedStaff: { staffId: otherDoctorId, name: staff.name } }, context), /not assigned/);
  assert.throws(() => requireAssigned({ createdAt: new Date('2050-01-01'), assignedStaff: { name: staff.name } }, { staff, business: { ...clinic, staff: [staff, { ...staff, _id: otherDoctorId }] } }), /not assigned/);
});

test('prescriptions are saved for the assigned patient and readable only by that patient and doctor', async t => {
  const secret = 'test-only-doctor-routes';
  const original = process.env.JWT_SECRET;
  process.env.JWT_SECRET = secret;
  t.after(() => { if (original === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = original; });
  const users = {
    [doctorId]: doctor, [patientId]: patient,
    stranger: { _id: 'stranger', role: 'customer' },
    owner: { _id: 'owner', role: 'owner' },
    admin: { _id: 'admin', role: 'admin' },
  };
  t.mock.method(User, 'findById', id => ({ select: async () => users[id] }));
  t.mock.method(Business, 'findById', async () => clinic);
  const queue = {
    users: [
      { userId: patientId, status: 'serving', serviceTime: 15, assignedStaff: visit.assignedStaff },
      { userId: otherDoctorId, status: 'serving', serviceTime: 25, assignedStaff: { staffId: otherDoctorId, name: 'Dr. Other' } },
    ],
    save: async () => {},
  };
  t.mock.method(Queue, 'findOne', async () => queue);
  let activeVisit = visit;
  t.mock.method(Booking, 'findById', () => ({ populate: async () => activeVisit }));
  let saved;
  t.mock.method(Prescription, 'create', data => new Prescription({ ...data, _id: rxId }).save());
  t.mock.method(Prescription.collection, 'insertOne', async document => {
    saved = document;
    return { insertedId: document._id };
  });
  function matches(filter) {
    return saved &&
      (!filter.$or || filter.$or.some(clause => clause.doctor === String(saved.doctor) || clause.patient === String(saved.patient))) &&
      (!filter.patient || filter.patient === String(saved.patient)) &&
      (!filter.doctor || filter.doctor === String(saved.doctor));
  }
  t.mock.method(Prescription, 'find', filter => ({ sort: () => ({ select: async () => matches(filter) ? [saved] : [] }) }));
  t.mock.method(Prescription, 'findOne', async filter => matches(filter) ? saved : null);
  const events = [];
  const app = express();
  app.set('io', { to(room) { return { emit(event, payload) { events.push({ room, event, payload }); } }; } });
  app.use(express.json());
  app.use('/api/doctors', doctorRoutes);
  app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ message: error.message }));
  const server = await new Promise((resolve, reject) => {
    const value = app.listen(0, '127.0.0.1', () => resolve(value));
    value.on('error', reject);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const request = (role, path, body) => fetch(`http://127.0.0.1:${server.address().port}/api/doctors${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${jwt.sign({ id: role }, secret)}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  assert.equal((await request(doctorId, `/queue/${otherDoctorId}/extend`, { minutes: 5 })).status, 403);
  assert.equal((await request(doctorId, `/queue/${patientId}/extend`, { minutes: 5 })).status, 200);
  assert.deepEqual(queue.users.map(entry => entry.serviceTime), [20, 25]);
  const input = { bookingId, patientId, doctorId, clinicId, approved: true, identityConfirmed: true, source: 'notes', diagnosis: 'Synthetic diagnosis for testing', advice: 'Synthetic advice', patient: 'stranger', doctor: otherDoctorId };
  input.digest = await reviewDigest(input);
  assert.equal((await request(doctorId, '/prescriptions', { ...input, approved: false })).status, 400);
  assert.equal((await request(doctorId, '/prescriptions', { ...input, diagnosis: 'Changed after approval' })).status, 409);
  assert.equal((await request(doctorId, '/prescriptions', { ...input, patientId: otherDoctorId })).status, 409);
  assert.equal((await request(doctorId, '/prescriptions', { ...input, identityConfirmed: false })).status, 409);
  assert.equal((await request(doctorId, '/prescriptions', { ...input, medications: 'Synthetic medicine' })).status, 400);
  assert.equal((await request(doctorId, '/prescriptions', { ...input, source: 'demo' })).status, 403);
  assert.equal((await request('owner', '/scribe/start', input)).status, 403);
  assert.equal((await request('admin', '/scribe/start', input)).status, 403);
  assert.equal((await request(patientId, '/scribe/extract', input)).status, 403);
  assert.equal((await request('admin', '/scribe/transcribe', input)).status, 403);
  assert.equal((await request(doctorId, '/scribe/transcribe', input)).status, 400);
  assert.equal((await request(doctorId, '/scribe/extract', input)).status, 400);
  activeVisit = { ...visit, assignedStaff: { staffId: otherDoctorId, name: staff.name } };
  assert.equal((await request(doctorId, '/prescriptions', input)).status, 403);
  activeVisit = visit;
  const originalEncryptionKey = process.env.PRESCRIPTION_ENCRYPTION_KEY;
  t.after(() => {
    if (originalEncryptionKey === undefined) delete process.env.PRESCRIPTION_ENCRYPTION_KEY;
    else process.env.PRESCRIPTION_ENCRYPTION_KEY = originalEncryptionKey;
  });
  delete process.env.PRESCRIPTION_ENCRYPTION_KEY;
  assert.equal((await request(doctorId, '/prescriptions', input)).status, 503);
  assert.equal(saved, undefined);
  process.env.PRESCRIPTION_ENCRYPTION_KEY = randomBytes(32).toString('hex');
  activeVisit = { ...visit, businessId: otherDoctorId };
  assert.equal((await request(doctorId, '/prescriptions', input)).status, 403);
  activeVisit = { ...visit, status: 'confirmed' };
  assert.equal((await request(doctorId, '/prescriptions', input)).status, 400);
  assert.equal(saved, undefined);
  activeVisit = visit;
  app.locals.whatsapp = { config: { enabled: true } };
  const followUpDate = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const final = { ...input, followUpDate, dateConfirmed: true };
  final.digest = await reviewDigest(final);
  const created = await request(doctorId, '/prescriptions', final);
  assert.equal(created.status, 201);
  assert.deepEqual(events.filter(item => item.event === 'prescriptions:updated'), [
    { room: 'user:' + patientId, event: 'prescriptions:updated', payload: undefined },
  ]);
  const createdData = (await created.json()).data;
  assert.equal(createdData.whatsappNotification, 'queued');
  const prescription = createdData.prescription;
  assert.equal(saved.whatsappNotification.state, 'pending');
  assert.equal(saved.approval.source, 'notes');
  assert.equal(saved.approval.digest, final.digest);
  assert.equal(saved.prescriptionEmail.snapshot.linkOnly, true);
  assert.equal(prescription.approval, undefined);
  assert.equal(prescription.whatsappNotification, undefined);
  assert.equal(prescription.followUpDate, followUpDate);
  assert.equal(prescription.diagnosis, input.diagnosis);
  assert.equal(prescription.encryptedClinicalData, undefined);
  assert.equal(prescription.reminderNextRunAt, undefined);
  assert.ok(saved.reminderNextRunAt instanceof Date);
  assert.equal(String(saved.patient), patientId);
  assert.equal(String(saved.doctor), doctorId);
  assert.match(saved.encryptedClinicalData, /^v1\./);
  for (const field of ['diagnosis', 'advice', 'followUpDate', 'patientName', 'doctorName', 'doctorId', 'clinicName']) {
    assert.equal(saved[field], undefined);
  }
  assert.throws(() => readPrescription({ ...saved, _id: bookingId }), { statusCode: 500 });
  assert.throws(() => readPrescription({ ...saved, patient: otherDoctorId }), { statusCode: 500 });
  assert.equal(readPrescription({ _id: bookingId, diagnosis: 'Legacy data' }).diagnosis, 'Legacy data');
  const records = (await (await request(patientId, '/prescriptions')).json()).data.prescriptions;
  assert.equal(records.length, 1);
  assert.equal(records[0].diagnosis, input.diagnosis);
  assert.equal((await (await request('stranger', '/prescriptions')).json()).data.prescriptions.length, 0);
  const path = `/prescriptions/${rxId}/pdf`;
  assert.equal((await request('stranger', path)).status, 404);
  assert.equal((await request('owner', path)).status, 403);
  assert.equal((await request('admin', path)).status, 404);
  const pdf = await request(patientId, path);
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get('cache-control'), 'private, no-store');
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
  assert.equal((await request(doctorId, path)).status, 200);
  // A doctor advancing their own queue announces the action to the clinic desk.
  const nextPatient = '888888888888888888888888';
  queue.users.push({ userId: nextPatient, status: 'waiting', serviceTime: 15, assignedStaff: visit.assignedStaff });
  t.mock.method(Booking, 'findOne', () => ({ sort: async () => null }));
  t.mock.method(Booking, 'create', async data => ({ ...data, _id: bookingId }));
  t.mock.method(Business, 'findById', async () => ({ ...clinic, async save() {} }));
  assert.equal((await request(doctorId, `/queue/${otherDoctorId}/next`, {})).status, 403);
  assert.equal(events.filter(entry => entry.event === 'doctor:called-next').length, 0);
  const next = await request(doctorId, `/queue/${patientId}/next`, {});
  assert.equal(next.status, 200, await next.text());
  const announcements = events.filter(entry => entry.event === 'doctor:called-next');
  assert.equal(announcements.length, 1);
  assert.deepEqual(announcements[0].room, [`business:${clinicId}:admin`, `user:${clinic.owner}`]);
  assert.equal(announcements[0].payload.doctorName, staff.name);
  assert.equal(announcements[0].payload.businessId, clinicId);
  assert.ok(Number.isFinite(Date.parse(announcements[0].payload.calledAt)));
  assert.equal(queue.users.find(entry => entry.userId === nextPatient).status, 'serving');

});
