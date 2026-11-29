import { Router } from "express";
import {
  getPlansHandler,
  createOrderHandler,
  verifyPaymentHandler,
  getCurrentSubscriptionHandler,
  redeemCouponHandler,
} from "./subscription.controller.js";
import { protect, allowRoles } from "../../../middleware/auth.middleware.js";
import { paymentOrderLimit } from "../../gateway/endpointRateLimits.js";
import mongoose from 'mongoose';
import SubscriptionOrder from './subscription-order.model.js';
import SubscriptionCoupon from './subscription-coupon.model.js';
import asyncHandler from '../../../utils/asyncHandler.js';
import ApiError from '../../../utils/ApiError.js';
import { subscriptionInvoice, renderInvoice } from '../transactional-email/invoice.js';

const router = Router();

// Public / Authenticated plans catalog
router.get("/plans", getPlansHandler);

// Authenticated Business Owner endpoints
router.get("/current", protect, getCurrentSubscriptionHandler);
router.get('/invoices', protect, allowRoles('owner', 'admin'), asyncHandler(async (req, res) => {
  const [orders, coupons] = await Promise.all([
    SubscriptionOrder.find({ owner: req.user._id, activatedAt: { $ne: null }, 'invoiceEmail.snapshot': { $exists: true } })
      .select('plan amount activatedAt expiresAt').sort({ activatedAt: -1 }).limit(100).lean(),
    SubscriptionCoupon.find({ redeemedBy: req.user._id, status: 'REDEEMED', 'invoiceEmail.snapshot': { $exists: true } })
      .select('plan redeemedAt subscriptionExpiresAt').sort({ redeemedAt: -1 }).limit(100).lean(),
  ]);
  const invoices = [...orders.map(order => ({ ...order, kind: 'subscription' })),
    ...coupons.map(coupon => ({ _id: coupon._id, plan: coupon.plan, amount: 0, activatedAt: coupon.redeemedAt, expiresAt: coupon.subscriptionExpiresAt, kind: 'coupon' }))]
    .sort((a, b) => new Date(b.activatedAt) - new Date(a.activatedAt)).slice(0, 100);
  res.set('Cache-Control', 'private, no-store').json({ data: { invoices } });
}));
router.get('/invoices/coupon/:id', protect, allowRoles('owner', 'admin'), asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new ApiError(404, 'Invoice not found.');
  const coupon = await SubscriptionCoupon.findOne({ _id: req.params.id, redeemedBy: req.user._id, status: 'REDEEMED' }).select('+invoiceEmail');
  if (!coupon?.invoiceEmail?.snapshot) throw new ApiError(404, 'Invoice not found.');
  const invoice = subscriptionInvoice(coupon._id, coupon.invoiceEmail.snapshot, coupon.invoiceEmail.createdAt, coupon.subscriptionExpiresAt);
  const pdf = await renderInvoice(invoice);
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${invoice.reference}.pdf"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
  res.send(pdf);
}));
router.get('/invoices/:id', protect, allowRoles('owner', 'admin'), asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new ApiError(404, 'Invoice not found.');
  const order = await SubscriptionOrder.findOne({ _id: req.params.id, owner: req.user._id, activatedAt: { $ne: null } }).select('+invoiceEmail');
  if (!order?.invoiceEmail?.snapshot) throw new ApiError(404, 'Invoice not found.');
  const invoice = subscriptionInvoice(order._id, order.invoiceEmail.snapshot, order.invoiceEmail.createdAt, order.expiresAt);
  const pdf = await renderInvoice(invoice);
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${invoice.reference}.pdf"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
  res.send(pdf);
}));
router.post("/redeem-coupon", protect, allowRoles("owner"), redeemCouponHandler);
router.post("/create-order", protect, allowRoles("owner", "admin"), paymentOrderLimit, createOrderHandler);
router.post("/verify", protect, allowRoles("owner", "admin"), verifyPaymentHandler);

export default router;
