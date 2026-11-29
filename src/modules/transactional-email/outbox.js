import mongoose from 'mongoose';

// Stored on the source record so committing the event and scheduling mail are atomic.
export const emailOutboxSchema = new mongoose.Schema({
  state: String, nextAt: Date, lease: String, leaseUntil: Date, attempts: Number,
  createdAt: Date, acceptedAt: Date, reason: String, recipient: String,
  snapshot: mongoose.Schema.Types.Mixed,
}, { _id: false });

export const scheduleEmail = (recipient, snapshot, now = new Date()) => ({
  state: 'pending', nextAt: now, createdAt: now, attempts: 0, recipient, snapshot,
});

export function indexEmailOutbox(schema, path) {
  schema.index({ [`${path}.state`]: 1, [`${path}.nextAt`]: 1 }, {
    partialFilterExpression: { [`${path}.state`]: { $exists: true } },
  });
  schema.index({ [`${path}.state`]: 1, [`${path}.leaseUntil`]: 1 }, {
    partialFilterExpression: { [`${path}.leaseUntil`]: { $exists: true } },
  });
}
