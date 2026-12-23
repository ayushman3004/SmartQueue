import { randomUUID } from 'node:crypto';
import Booking from '../../booking/booking.model.js';
import Prescription from '../doctor/prescription.model.js';
import SubscriptionOrder from '../subscription/subscription-order.model.js';
import SubscriptionCoupon from '../subscription/subscription-coupon.model.js';
import User from '../auth/auth.model.js';
import { scheduleEmail } from './outbox.js';
import { bookingInvoice, subscriptionInvoice, renderInvoice } from './invoice.js';
import { deliverEmail } from './provider.js';
import { readPrescription } from '../doctor/prescription-encryption.js';
import { prescriptionPdf } from '../doctor/prescription.pdf.js';

const minute = 60_000;
const day = 24 * 60 * minute;
const leaseLength = 2 * minute;
const targets = [
  { model: Booking, path: 'invoiceEmail', kind: 'booking' },
  { model: SubscriptionOrder, path: 'invoiceEmail', kind: 'subscription' },
  { model: SubscriptionCoupon, path: 'invoiceEmail', kind: 'coupon' },
  { model: Prescription, path: 'prescriptionEmail', kind: 'prescription' },
  { model: User, path: 'subscriptionReminderEmail', kind: 'reminder' },
];
const validEmail = value => typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && !value.toLowerCase().endsWith('.invalid');
const displayDate = value => new Intl.DateTimeFormat('en-IN', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(value));

export async function scheduleDueSubscriptionReminders(now = new Date()) {
  const owners = await User.find({ role: 'owner', 'subscription.status': 'ACTIVE',
    'subscription.expiresAt': { $gt: now, $lte: new Date(now.getTime() + 7 * day) },
    $expr: { $ne: [{ $ifNull: ['$subscriptionReminderEmail.snapshot.expiresAt', null] }, '$subscription.expiresAt'] },
  }).select('name email subscription').limit(100).lean();
  for (const owner of owners) {
    const expiry = owner.subscription.expiresAt;
    await User.updateOne({ _id: owner._id, 'subscription.status': 'ACTIVE', 'subscription.expiresAt': expiry,
      'subscriptionReminderEmail.snapshot.expiresAt': { $ne: expiry } }, {
      $set: { subscriptionReminderEmail: scheduleEmail(owner.email, { expiresAt: expiry, plan: owner.subscription.plan }, now) },
    });
  }
}

async function prepareMessage(target, record) {
  const event = record[target.path];
  const snapshot = event.snapshot || {};
  let recipient = event.recipient;
  let subject;
  let text;
  let attachment;
  if (target.kind === 'prescription') {
    const patient = await User.findById(record.patient).select('email role isEmailVerified').lean();
    recipient = patient?.role === 'customer' ? patient.email : null;
    const base = new URL(process.env.CLIENT_URL || 'https://www.serveq.tech');
    if (!['http:', 'https:'].includes(base.protocol) || (process.env.NODE_ENV === 'production' && base.protocol !== 'https:')) throw new Error('Invalid client URL');
    subject = 'Your prescription is available on ServeQ';
    text = `Your doctor has provided a prescription. Sign in to view or download it from your visit history: ${new URL('/history', base.origin).href}\n\nServeQ`;
    if (!snapshot.linkOnly && validEmail(recipient) && patient.isEmailVerified) {
      attachment = { filename: `prescription-${record._id}.pdf`, content: await prescriptionPdf(readPrescription(record)) };
    } else if (!snapshot.linkOnly) {
      text += '\n\nFor your privacy, verify your email address to receive prescription PDF attachments.';
    }
  } else if (target.kind === 'reminder') {
    if (record.subscription?.status !== 'ACTIVE' || !record.subscription.expiresAt ||
        new Date(record.subscription.expiresAt).getTime() !== new Date(snapshot.expiresAt).getTime() || new Date(snapshot.expiresAt) <= new Date()) return null;
    recipient = record.email;
    subject = 'Your ServeQ subscription ends soon';
    text = `Your ServeQ ${snapshot.plan} subscription ends on ${displayDate(snapshot.expiresAt)} IST. Sign in to review your subscription and renew if needed.\n\nServeQ`;
  } else {
    const invoice = target.kind === 'booking'
      ? bookingInvoice(record._id, snapshot, event.createdAt)
      : subscriptionInvoice(record._id, snapshot, event.createdAt, target.kind === 'coupon' ? record.subscriptionExpiresAt : record.expiresAt);
    subject = `${invoice.title} ${invoice.reference}`;
    text = `${invoice.title}\nReference: ${invoice.reference}\n\n${invoice.lines.join('\n')}\n\nA PDF copy is attached.\n\nServeQ`;
    attachment = { filename: `${invoice.reference}.pdf`, content: await renderInvoice(invoice) };
  }
  if (!validEmail(recipient)) return null;
  return { to: recipient, subject, text, attachment, key: `serveq-${target.kind}-${record._id}-${target.kind === 'reminder' ? new Date(snapshot.expiresAt).getTime() : 'v1'}` };
}

export async function dispatchEmail(target, id, { now = new Date(), send = deliverEmail } = {}) {
  const { model, path } = target;
  const field = key => `${path}.${key}`;
  const lease = randomUUID();
  const record = await model.findOneAndUpdate({ _id: id, [field('state')]: 'pending', [field('nextAt')]: { $lte: now } }, {
    $set: { [field('state')]: 'claimed', [field('lease')]: lease, [field('leaseUntil')]: new Date(now.getTime() + leaseLength) },
  }, { returnDocument: 'after' }).select(`+${path}`).lean();
  if (!record) return;
  const owned = { _id: id, [field('lease')]: lease };
  const finish = (state, extra = {}) => model.updateOne(owned, { $set: { [field('state')]: state, ...extra }, $unset: { [field('lease')]: '', [field('leaseUntil')]: '' } });
  let message;
  try { message = await prepareMessage(target, record); }
  catch { return finish('pending', { [field('nextAt')]: new Date(now.getTime() + 15 * minute), [field('reason')]: 'preparation_failed' }); }
  if (!message) return finish('skipped', { [field('reason')]: 'no_recipient_or_expired' });
  // A renewed subscription must invalidate an already claimed reminder.
  if (target.kind === 'reminder') {
    const stillActive = await User.exists({ _id: id, 'subscription.status': 'ACTIVE', 'subscription.expiresAt': record.subscription.expiresAt });
    if (!stillActive) return finish('skipped', { [field('reason')]: 'subscription_changed' });
  }
  const transition = await model.updateOne({ ...owned, [field('state')]: 'claimed', [field('leaseUntil')]: { $gt: new Date() } }, {
    $set: { [field('state')]: 'sending' }, $inc: { [field('attempts')]: 1 },
  });
  if (!transition.modifiedCount) return;
  let outcome;
  try { outcome = await send(message); } catch { outcome = 'unknown'; }
  if (outcome === 'accepted') return finish('accepted', { [field('acceptedAt')]: new Date() });
  const attempts = (record[path].attempts || 0) + 1;
  if (outcome === 'retry' && attempts < 8) return finish('pending', { [field('nextAt')]: new Date(Date.now() + Math.min(6 * 60, 15 * 2 ** (attempts - 1)) * minute), [field('reason')]: 'provider_unavailable' });
  console.error('[transactional-email] delivery requires review', { kind: target.kind, id: String(id), outcome });
  return finish(outcome === 'unknown' ? 'unknown' : 'failed', { [field('reason')]: outcome === 'retry' ? 'attempts_exhausted' : 'provider_result' });
}

export async function processTransactionalEmails(now = new Date()) {
  await scheduleDueSubscriptionReminders(now);
  for (const target of targets) {
    const { model, path } = target;
    await model.updateMany({ [`${path}.state`]: 'claimed', [`${path}.leaseUntil`]: { $lte: now } }, {
      $set: { [`${path}.state`]: 'pending', [`${path}.nextAt`]: now }, $unset: { [`${path}.lease`]: '', [`${path}.leaseUntil`]: '' },
    });
    await model.updateMany({ [`${path}.state`]: 'sending', [`${path}.leaseUntil`]: { $lte: now } }, {
      $set: { [`${path}.state`]: 'unknown', [`${path}.reason`]: 'ambiguous' }, $unset: { [`${path}.lease`]: '', [`${path}.leaseUntil`]: '' },
    });
    const pending = await model.find({ [`${path}.state`]: 'pending', [`${path}.nextAt`]: { $lte: now } }).select('_id').sort({ [`${path}.nextAt`]: 1 }).limit(25).lean();
    for (const item of pending) await dispatchEmail(target, item._id, { now });
  }
}

export function startTransactionalEmailWorker() {
  let running;
  let stopped = false;
  const run = () => {
    if (stopped || running) return;
    running = processTransactionalEmails().catch(() => console.error('[transactional-email] worker failed')).finally(() => { running = null; });
  };
  run();
  const timer = setInterval(run, minute);
  timer.unref?.();
  return async () => { stopped = true; clearInterval(timer); await running; };
}
