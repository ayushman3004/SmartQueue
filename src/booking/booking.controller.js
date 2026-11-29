import mongoose from "mongoose";
import { notifyUser } from '../modules/notification/notification.service.js';
import * as bookingService from "./booking.service.js";
import asyncHandler from "../../utils/asyncHandler.js";
import ApiResponse from "../../utils/ApiResponse.js";
import ApiError from "../../utils/ApiError.js";
import Booking from './booking.model.js';
import { bookingInvoice, renderInvoice } from '../modules/transactional-email/invoice.js';

export const downloadBookingInvoice = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new ApiError(404, 'Invoice not found.');
  const booking = await Booking.findOne({ _id: req.params.id, userId: req.user._id }).select('+invoiceEmail');
  if (!booking?.invoiceEmail?.snapshot) throw new ApiError(404, 'Invoice not found.');
  const invoice = bookingInvoice(booking._id, booking.invoiceEmail.snapshot, booking.invoiceEmail.createdAt);
  const pdf = await renderInvoice(invoice);
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${invoice.reference}.pdf"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
  res.send(pdf);
});

// GET /api/bookings/slots/:businessId?date=2026-03-27
export const getSlots = asyncHandler(async (req, res) => {
  const date = req.query.date || new Date().toISOString().split("T")[0];
  const result = await bookingService.getAvailableSlots(req.params.businessId, date);
  res.json(new ApiResponse(200, result));
});

// POST /api/bookings
export const book = asyncHandler(async (req, res) => {
  const {
    businessId,
    startTime,
    serviceType,
    services,
    preferredStaff,
    notes,
    pricingLabel,
    couponCode,
    isGroupBooking,
    guestCount,
    paymentMethod,
  } = req.body;
  if (!mongoose.isObjectIdOrHexString(businessId) || !startTime) {
    throw new ApiError(400, "A valid clinic ID and startTime are required");
  }
  if (isNaN(new Date(startTime).getTime())) throw new ApiError(400, "Invalid startTime format");

  const io = req.app.get("io");
  const result = await bookingService.createBooking({
    businessId,
    userId: req.user._id,
    startTime,
    serviceType,
    services,
    preferredStaff,
    notes,
    pricingLabel,
    couponCode,
    isGroupBooking,
    guestCount,
    paymentMethod,
    invoiceRecipient: { email: req.user.email, name: req.user.name },
  }, io);

  await notifyUser({ recipient: req.user._id, type: 'booking', title: result.booking.status === 'confirmed' ? 'Booking confirmed' : 'Booking created',
    message: result.booking.status === 'confirmed' ? 'Your appointment is reserved. View your booking for visit details.' : 'Your booking is awaiting payment. Complete payment to confirm your appointment.',
    href: '/history', eventKey: `booking:created:${result.booking._id}` }, io);
  res.status(201).json(new ApiResponse(201, result, "Booking reserved successfully!"));
});

// PATCH /api/bookings/:id/collect-payment (Owner / Staff counter payment collection)
export const collectPayment = asyncHandler(async (req, res) => {
  const io = req.app.get("io");
  const booking = await bookingService.collectCounterPayment(req.params.id, req.user, io);
  res.json(new ApiResponse(200, { booking }, "Counter payment marked as collected"));
});

// POST /api/bookings/extend/:id
export const extend = asyncHandler(async (req, res) => {
  const { extraMinutes } = req.body;
  if (extraMinutes == null) throw new ApiError(400, "extraMinutes is required");

  const io = req.app.get("io");
  const result = await bookingService.extendBooking(
    req.params.id,
    extraMinutes,
    req.user._id,
    req.user.role,
    io
  );
  res.json(new ApiResponse(200, result, `Extended by ${extraMinutes} min.`));
});

// POST /api/bookings/:id/respond
export const respondDelay = asyncHandler(async (req, res) => {
  const { accept } = req.body;
  const io = req.app.get("io");
  const result = await bookingService.respondToDelay(req.params.id, req.user._id, accept, io);
  const msg = result.action === "cancelled" ? `Delay rejected & refunded ₹${result.refunded}` : "Delay accepted";
  res.json(new ApiResponse(200, result, msg));
});

// PATCH /api/bookings/:id/start
export const startService = asyncHandler(async (req, res) => {
  const booking = await bookingService.startService(req.params.id, req.user._id, req.user.role, null, req.app.get('io'));
  const io = req.app.get("io");
  if (io) {
    io.to(`business:${booking.businessId}`).emit("service:started", { businessId: booking.businessId });
    io.to(`user:${booking.userId?._id || booking.userId}`).emit("service:started", { businessId: booking.businessId, bookingId: booking._id, booking });
    io.to(`business:${booking.businessId}`).emit("bookings:updated");
  }
  res.json(new ApiResponse(200, { booking }, "Service started"));
});

// PATCH /api/bookings/:id/complete
export const completeService = asyncHandler(async (req, res) => {
  const booking = await bookingService.completeService(req.params.id, req.user._id, req.user.role);
  const io = req.app.get("io");
  if (io) {
    io.to(`business:${booking.businessId}`).emit("service:completed", { businessId: booking.businessId });
    io.to(`user:${booking.userId?._id || booking.userId}`).emit("service:completed", { businessId: booking.businessId, bookingId: booking._id, booking });
    io.to(`business:${booking.businessId}`).emit("bookings:updated");
  }
  res.json(new ApiResponse(200, { booking }, "Service completed"));
});

// GET /api/bookings/mine
export const myBookings = asyncHandler(async (req, res) => {
  const bookings = await bookingService.getMyBookings(req.user._id);
  res.json(new ApiResponse(200, { bookings }));
});

// GET /api/bookings/:businessId/all
export const businessBookings = asyncHandler(async (req, res) => {
  const bookings = await bookingService.getBusinessBookings(
    req.params.businessId,
    req.user._id,
    req.user.role
  );
  res.json(new ApiResponse(200, { bookings }));
});

// PATCH /api/bookings/:id/cancel
export const cancel = asyncHandler(async (req, res) => {
  const io = req.app.get("io");
  const result = await bookingService.cancelBooking(req.params.id, req.user._id, io);
  const message = result.refunded > 0
    ? `Booking cancelled. ₹${result.refunded} refunded to your wallet.`
    : "Booking cancelled.";
  await notifyUser({ recipient: req.user._id, type: 'booking', title: 'Booking cancelled', message,
    href: '/history', eventKey: `booking:cancelled:${req.params.id}` }, io);
  res.json(new ApiResponse(200, result, message));
});
