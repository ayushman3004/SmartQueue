import mongoose from "mongoose";
import { indexVisitNotices, visitNoticeSchema } from '../modules/whatsapp/visit-notice-outbox.js';
import { emailOutboxSchema, indexEmailOutbox } from '../modules/transactional-email/outbox.js';

const bookingSchema = new mongoose.Schema(
  {
    invoiceEmail: { type: emailOutboxSchema, select: false, transform: () => undefined },
    hasInvoice: { type: Boolean, default: false },
    whatsappVisitNotice: { type: visitNoticeSchema, select: false, transform: () => undefined },
    businessId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Business",
      required: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    walkIn: { type: Boolean },
    walkInWhatsApp: {
      type: new mongoose.Schema({ phone: String, consentAt: Date }, { _id: false }),
      select: false,
    },
    startTime: {
      type: Date,
      required: true,
    },
    endTime: {
      type: Date,
      required: true,
    },
    duration: {
      type: Number, // minutes
      required: true,
    },
    serviceType: {
      type: String,
      default: "general",
    },
    serviceStep: { type: Number, min: 0 },
    services: {
      type: [
        {
          name: { type: String, required: true },
          duration: { type: Number, default: 15 },
          price: { type: Number, default: 0 },
        },
      ],
      default: [],
    },
    assignedStaff: {
      staffId: { type: mongoose.Schema.Types.ObjectId },
      name: { type: String, default: "" },
      role: { type: String, default: "" },
      specialties: { type: String, default: "" },
      autoAssigned: { type: Boolean, default: false },
    },
    isGroupBooking: {
      type: Boolean,
      default: false,
    },
    guestCount: {
      type: Number,
      default: 1,
    },
    status: {
      type: String,
      enum: [
        "pending_payment",
        "confirmed",
        "waiting",
        "serving",
        "completed",
        "cancelled",
        "refunded",
        "delayed",
        // Backward-compatibility aliases
        "scheduled",
        "in-progress",
      ],
      default: "confirmed",
    },
    extendedTime: {
      type: Number, // total extra minutes added
      default: 0,
    },
    extraCharge: {
      type: Number, // total extra cost
      default: 0,
    },
    notes: {
      type: String,
      default: "",
    },
    delayMinutes: {
      type: Number, // how much this booking was delayed by others
      default: 0,
    },
    delayAccepted: {
      type: Boolean,
      default: null, // null = pending, true = accepted, false = cancelled
    },
    pricingLabel: {
      type: String,
      default: "",
    },
    paidAmount: {
      type: Number,
      default: 0,
    },
    // ── Payment & Settlement Details ──────────────────
    paymentMethod: {
      type: String,
      enum: ["online", "counter", "WALLET", "PAY_AT_BUSINESS"],
      default: "counter",
    },
    paymentStatus: {
      type: String,
      enum: ["pending", "paid", "failed", "refunded", "partially_refunded"],
      default: "pending",
    },
    amount: {
      type: Number,
      default: 0,
    },
    currency: {
      type: String,
      default: "INR",
    },
    razorpayOrderId: {
      type: String,
      default: "",
    },
    razorpayOrderAmount: {
      type: Number, // Expected amount in paise for the current order.
      default: 0,
    },
    razorpayPaymentId: {
      type: String,
      default: "",
    },
    razorpaySignature: {
      type: String,
      default: "",
    },
    paymentFailureReason: {
      type: String,
      default: "",
    },
    paidAt: {
      type: Date,
      default: null,
    },
    collectedByStaff: {
      type: Boolean,
      default: false,
    },
    collectedAt: {
      type: Date,
      default: null,
    },
    refundReference: {
      type: String,
      default: "",
    },
    refundedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

bookingSchema.index({ razorpayOrderId: 1 }, { sparse: true });

// Compound indexes for efficient queries
bookingSchema.index({ businessId: 1, startTime: 1 });
bookingSchema.index({ businessId: 1, userId: 1, startTime: 1 });
bookingSchema.index({ businessId: 1, status: 1, startTime: 1 }); // for filtered status queries
bookingSchema.index({ businessId: 1, extendedTime: 1, createdAt: 1 }); // for AI buffer history
bookingSchema.index({ userId: 1, status: 1 }); // for getMyBookings
bookingSchema.index({ status: 1, endTime: 1 }); // automatic completion of expired appointments
indexVisitNotices(bookingSchema);
indexEmailOutbox(bookingSchema, 'invoiceEmail');

const Booking = mongoose.models.Booking || mongoose.model("Booking", bookingSchema);
if (!mongoose.models.Appointment) {
  mongoose.model("Appointment", bookingSchema);
}
export default Booking;
