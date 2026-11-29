import mongoose from "mongoose";
import { emailOutboxSchema, indexEmailOutbox } from '../transactional-email/outbox.js';

const userSchema = new mongoose.Schema(
  {
    subscriptionReminderEmail: { type: emailOutboxSchema, select: false, transform: () => undefined },
    name: {
      type: String,
      required: [true, "Name is required"],
      trim: true,
    },
    email: {
      type: String,
      required: [true, "Email is required"],
      unique: true,
      lowercase: true,
      trim: true,
      match: [/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/, "Please enter a valid email address"],
    },
    password: {
      type: String,
      select: false, // don't return password by default
    },
    googleId: {
      type: String,
      sparse: true,
    },
    avatar: {
      type: String,
      default: "",
    },
    role: {
      type: String,
      enum: ["customer", "owner", "admin", "doctor"],
      default: "customer",
    },
    businessCategories: { type: [String], default: [] },
    walletBalance: {
      type: Number,
      default: 0,
    },
    authProvider: {
      type: String,
      enum: ["local", "google", "both"],
      default: "local",
    },
    phone: {
      type: String,
      default: "",
    },
    walkInAccount: { type: Boolean, default: false, select: false },
    isPhoneVerified: {
      type: Boolean,
      default: false,
    },
    phoneVerification: {
      provider: { type: String, enum: ["firebase", "whatsapp"] },
      phone: String,
      verifiedAt: Date,
    },
    phoneRevision: { type: Number, default: 0 },
    whatsappVerifiedAt: Date,
    whatsappConsent: { type: Boolean, default: false },
    whatsappConsentAt: Date,
    whatsappConsentVersion: String,
    whatsappConsentRevokedAt: Date,
    clinicVisitWhatsAppConsent: {
      enabled: Boolean, version: String, grantedAt: Date, revokedAt: Date, phoneProofAt: Date, phone: String, revision: Number,
    },
    whatsappAudit: {
      type: [{ _id: false, action: String, at: Date, version: String }],
      select: false,
      default: undefined,
    },
    whatsappFollowUpPhone: { type: String, default: "" },
    isEmailVerified: {
      type: Boolean,
      default: false,
    },
    bio: {
      type: String,
      default: "",
    },
    location: {
      type: String,
      default: "",
    },
    tokenVersion: { type: Number, default: 0 },
    revokedSessions: {
      type: [{ _id: false, digest: String, expiresAt: Date }],
      select: false,
      default: undefined,
    },
    doctorAccess: {
      businessId: { type: mongoose.Schema.Types.ObjectId, ref: "Business" },
      staffId: mongoose.Schema.Types.ObjectId,
      doctorId: String,
      status: { type: String, enum: ["ACTIVE", "REVOKED"] },
      mustChangePassword: Boolean,
      invitationDelivery: { type: String, enum: ["SENT", "FAILED", "DELIVERED", "BOUNCED", "DELAYED"] },
      invitationResendId: String,
    },
    ownerAccess: {
      applicationId: { type: mongoose.Schema.Types.ObjectId, ref: "BusinessApplication" },
      status: { type: String, enum: ["INVITED", "ACTIVE", "EXPIRED", "SUSPENDED"] },
      activationTokenHash: { type: String, select: false },
      invitationIssuedAt: Date, invitationExpiresAt: Date, activatedAt: Date, firstLoginAt: Date,
      mustChangePassword: { type: Boolean, default: false }, passwordChangeDeadline: Date, passwordChangedAt: Date,
    },
    clinicActivationRevision: { type: Number, select: false },
    subscription: {
      businessId: { type: mongoose.Schema.Types.ObjectId, ref: "Business", default: null },
      plan: {
        type: String,
        enum: ["NONE", "BASIC", "PRO"],
        default: "NONE",
      },
      status: {
        type: String,
        enum: ["INACTIVE", "ACTIVE", "EXPIRED"],
        default: "INACTIVE",
      },
      amount: {
        type: Number,
        default: 0,
      },
      activatedAt: {
        type: Date,
        default: null,
      },
      expiresAt: {
        type: Date,
        default: null,
      },
      razorpayOrderId: {
        type: String,
        default: "",
      },
      razorpayPaymentId: {
        type: String,
        default: "",
      },
    },
  },
  { timestamps: true }
);

export const whatsappPhoneIndex = { "phoneVerification.phone": 1 };
export const whatsappPhoneIndexOptions = {
  name: "unique_whatsapp_verified_phone",
  unique: true,
  partialFilterExpression: { "phoneVerification.provider": "whatsapp", "phoneVerification.phone": { $type: "string" } },
};
userSchema.index(whatsappPhoneIndex, whatsappPhoneIndexOptions);
indexEmailOutbox(userSchema, 'subscriptionReminderEmail');
userSchema.index({ role: 1, 'subscription.status': 1, 'subscription.expiresAt': 1 });

const User = mongoose.model("User", userSchema);
export default User;
