import mongoose from 'mongoose';
import { emailOutboxSchema, indexEmailOutbox } from '../transactional-email/outbox.js';

const subscriptionOrderSchema = new mongoose.Schema({
  orderId: { type: String, required: true, unique: true },
  owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  plan: { type: String, enum: ['BASIC', 'PRO'], required: true },
  amount: { type: Number, required: true },
  paymentId: String,
  activatedAt: Date,
  expiresAt: Date,
  invoiceEmail: { type: emailOutboxSchema, select: false, transform: () => undefined },
}, { timestamps: true });

indexEmailOutbox(subscriptionOrderSchema, 'invoiceEmail');

export default mongoose.model('SubscriptionOrder', subscriptionOrderSchema);
