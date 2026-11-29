import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import Booking from '../src/booking/booking.model.js';
import Prescription from '../src/modules/doctor/prescription.model.js';
import SubscriptionOrder from '../src/modules/subscription/subscription-order.model.js';
import SubscriptionCoupon from '../src/modules/subscription/subscription-coupon.model.js';
import User from '../src/modules/auth/auth.model.js';
import { scheduleEmail } from '../src/modules/transactional-email/outbox.js';
import { bookingInvoice, subscriptionInvoice, renderInvoice } from '../src/modules/transactional-email/invoice.js';
import { dispatchEmail, scheduleDueSubscriptionReminders } from '../src/modules/transactional-email/worker.js';
import { deliverEmail } from '../src/modules/transactional-email/provider.js';
import express from 'express';
import jwt from 'jsonwebtoken';
import bookingRoutes from '../src/booking/booking.routes.js';
import subscriptionRoutes from '../src/modules/subscription/subscription.routes.js';
import { resolveBookingServices } from '../src/booking/booking.service.js';

const now = new Date();
const bookingSnapshot = { customerName: 'Test Patient', clinicName: 'Clinic', services: [{ name: 'Consultation', price: 500 }], amount: 450, startTime: now, paymentStatus: 'pending', paymentMethod: 'counter' };

test('booking and subscription PDFs reflect the actual payment state and amounts', async () => {
  const booking = bookingInvoice('abc', bookingSnapshot, now);
  assert.ok(booking.lines.includes('Discount: INR 50.00'));
  assert.ok(booking.lines.includes('Payment status: Due at the clinic'));
  assert.ok((await renderInvoice(booking)).subarray(0, 5).equals(Buffer.from('%PDF-')));
  const sub = subscriptionInvoice('abc', { amount: 99900, plan: 'BASIC', orderId: 'order_1', paymentId: 'pay_1' }, now, now);
  assert.ok(sub.lines.includes('Total: INR 999.00'));
  assert.ok(sub.lines.includes('Payment status: Paid'));
});

test('booking invoice prices and duration come from the clinic catalog', () => {
  const business = { services: [{ name: 'Consultation', duration: 20, price: 500 }] };
  assert.deepEqual(resolveBookingServices([{ name: 'Consultation' }], business), [{ name: 'Consultation', duration: 20, price: 500 }]);
  assert.throws(() => resolveBookingServices([{ name: 'Consultation', duration: 1, price: 1 }], business), /changed/);
  assert.throws(() => resolveBookingServices([{ name: 'Unknown', price: 1 }], business), /unavailable/);
  assert.throws(() => resolveBookingServices([{ name: 'Consultation' }, { name: 'Consultation' }], business), /unavailable/);
});

test('Resend receives PDF attachments and idempotency key; ambiguous errors are not reported as safe retries', async t => {
  const old = process.env.RESEND_API_KEY;
  process.env.RESEND_API_KEY = 'test-only';
  t.after(() => { if (old === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = old; });
  const fetchMock = t.mock.method(globalThis, 'fetch', async (_url, options) => {
    assert.equal(options.headers['Idempotency-Key'], 'stable-key');
    assert.equal(JSON.parse(options.body).attachments[0].content, Buffer.from('pdf').toString('base64'));
    return { ok: true };
  });
  assert.equal(await deliverEmail({ to: 'patient@example.test', subject: 'Invoice', text: 'Invoice', key: 'stable-key', attachment: { filename: 'invoice.pdf', content: Buffer.from('pdf') } }), 'accepted');
  fetchMock.mock.mockImplementation(async () => { throw new Error('timeout'); });
  assert.equal(await deliverEmail({ to: 'patient@example.test', subject: 'Invoice', text: 'Invoice', key: 'stable-key' }), 'unknown');
});

const mongoUrl = process.env.TRANSACTIONAL_TEST_MONGO_URL || process.env.WHATSAPP_TEST_MONGO_URL;
test('outboxes deliver once, prescriptions respect verification, and reminders track the current expiry', { skip: !mongoUrl }, async t => {
  process.env.PRESCRIPTION_ENCRYPTION_KEY = '11'.repeat(32);
  await mongoose.connect(mongoUrl, { dbName: `serveq_email_test_${process.pid}` });
  t.after(async () => { await mongoose.connection.dropDatabase(); await mongoose.disconnect(); });
  const patient = await User.create({ name: 'Patient', email: 'patient@example.test', role: 'customer', isEmailVerified: true });
  const owner = await User.create({ name: 'Owner', email: 'owner@example.test', role: 'owner', subscription: { status: 'ACTIVE', plan: 'PRO', expiresAt: new Date(Date.now() + 6 * 86400000) } });
  const businessId = new mongoose.Types.ObjectId();
  const doctorId = new mongoose.Types.ObjectId();
  const booking = await Booking.create({ businessId, userId: patient._id, startTime: now, endTime: new Date(now.getTime() + 900000), duration: 15, invoiceEmail: scheduleEmail(patient.email, bookingSnapshot) });
  const target = { model: Booking, path: 'invoiceEmail', kind: 'booking' };
  const sent = [];
  const send = async message => { sent.push(message); return 'accepted'; };
  await Promise.all([dispatchEmail(target, booking._id, { send }), dispatchEmail(target, booking._id, { send })]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].attachment.content.subarray(0, 5).toString(), '%PDF-');
  assert.equal((await Booking.findById(booking._id).select('+invoiceEmail')).invoiceEmail.state, 'accepted');
  const prescription = await Prescription.create({ booking: booking._id, business: businessId, doctor: doctorId, patient: patient._id, doctorName: 'Doctor', doctorId: 'REG1', patientName: 'Patient', clinicName: 'Clinic', diagnosis: 'Sensitive', prescriptionEmail: scheduleEmail() });
  await dispatchEmail({ model: Prescription, path: 'prescriptionEmail', kind: 'prescription' }, prescription._id, { send });
  assert.equal(sent[1].attachment.content.subarray(0, 5).toString(), '%PDF-');
  assert.doesNotMatch(sent[1].text, /Sensitive/);
  await User.updateOne({ _id: patient._id }, { $set: { isEmailVerified: false } });
  const second = await Prescription.create({ booking: new mongoose.Types.ObjectId(), business: businessId, doctor: doctorId, patient: patient._id, doctorName: 'Doctor', doctorId: 'REG1', patientName: 'Patient', clinicName: 'Clinic', diagnosis: 'Sensitive', prescriptionEmail: scheduleEmail() });
  await dispatchEmail({ model: Prescription, path: 'prescriptionEmail', kind: 'prescription' }, second._id, { send });
  assert.equal(sent[2].attachment, undefined);
  await scheduleDueSubscriptionReminders();
  const reminder = await User.findById(owner._id).select('+subscriptionReminderEmail');
  assert.equal(reminder.subscriptionReminderEmail.state, 'pending');
  await dispatchEmail({ model: User, path: 'subscriptionReminderEmail', kind: 'reminder' }, owner._id, { send });
  await scheduleDueSubscriptionReminders();
  assert.equal((await User.findById(owner._id).select('+subscriptionReminderEmail')).subscriptionReminderEmail.state, 'accepted');
  const newExpiry = new Date(Date.now() + 5 * 86400000);
  await User.updateOne({ _id: owner._id }, { $set: { 'subscription.expiresAt': newExpiry } });
  await scheduleDueSubscriptionReminders();
  assert.equal((await User.findById(owner._id).select('+subscriptionReminderEmail')).subscriptionReminderEmail.state, 'pending');
  const purchase = await SubscriptionOrder.create({ orderId: 'order_123', owner: owner._id, plan: 'PRO', amount: 199900, expiresAt: newExpiry, invoiceEmail: scheduleEmail(owner.email, { customerName: owner.name, plan: 'PRO', amount: 199900, orderId: 'order_123', paymentId: 'pay_123' }) });
  await dispatchEmail({ model: SubscriptionOrder, path: 'invoiceEmail', kind: 'subscription' }, purchase._id, { send });
  assert.equal(sent.at(-1).to, owner.email);
  const coupon = await SubscriptionCoupon.create({ businessId, ownerId: owner._id, createdBy: owner._id, businessName: 'Clinic', code: 'TEST-COUPON', email: owner.email, redeemBy: newExpiry, status: 'REDEEMED', redeemedBy: owner._id, redeemedAt: now, subscriptionExpiresAt: newExpiry, invoiceEmail: scheduleEmail(owner.email, { customerName: owner.name, plan: 'PRO', amount: 0, complimentary: true }) });
  await dispatchEmail({ model: SubscriptionCoupon, path: 'invoiceEmail', kind: 'coupon' }, coupon._id, { send });
  assert.match(sent.at(-1).text, /Payment status: Complimentary/);

  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'transactional-email-test-secret';
  t.after(() => { if (previousSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = previousSecret; });
  const app = express();
  app.use('/api/bookings', bookingRoutes);
  app.use('/api/subscriptions', subscriptionRoutes);
  app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ message: error.message }));
  const server = await new Promise((resolve, reject) => {
    const socket = app.listen(0, '127.0.0.1', () => resolve(socket));
    socket.on('error', reject);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const request = (path, user) => fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    headers: { Authorization: `Bearer ${jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET)}` },
  });
  const ownBooking = await request(`/api/bookings/${booking._id}/invoice`, patient);
  assert.equal(ownBooking.status, 200);
  assert.equal(ownBooking.headers.get('content-type'), 'application/pdf');
  assert.equal((await request(`/api/bookings/${booking._id}/invoice`, owner)).status, 404);
  await SubscriptionOrder.updateOne({ _id: purchase._id }, { $set: { activatedAt: now } });
  assert.equal((await request(`/api/subscriptions/invoices/${purchase._id}`, owner)).status, 200);
  const otherOwner = await User.create({ name: 'Other', email: 'other@example.test', role: 'owner' });
  assert.equal((await request(`/api/subscriptions/invoices/${purchase._id}`, otherOwner)).status, 404);
  assert.equal((await request(`/api/subscriptions/invoices/coupon/${coupon._id}`, owner)).status, 200);
  assert.equal((await request(`/api/subscriptions/invoices/coupon/${coupon._id}`, otherOwner)).status, 404);
  const list = await (await request('/api/subscriptions/invoices', owner)).json();
  assert.equal(list.data.invoices.length, 2);
});
