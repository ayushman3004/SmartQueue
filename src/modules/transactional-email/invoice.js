import PDFDocument from 'pdfkit';
import { readFileSync } from 'node:fs';

const font = readFileSync(new URL('../doctor/fonts/NotoSans-Regular.ttf', import.meta.url));
const money = amount => `INR ${Number(amount || 0).toFixed(2)}`;
const date = value => new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(value));

export function bookingInvoice(id, snapshot, issuedAt) {
  const services = Array.isArray(snapshot.services) ? snapshot.services : [];
  const subtotal = services.reduce((sum, service) => sum + Number(service.price || 0), 0);
  const amount = Number(snapshot.amount || 0);
  return {
    reference: `BOOK-${id}`,
    title: 'Appointment invoice',
    lines: [
      `Issued: ${date(issuedAt)} IST`, `Customer: ${snapshot.customerName || 'Customer'}`,
      `Clinic: ${snapshot.clinicName || 'Clinic'}`, `Appointment: ${date(snapshot.startTime)} IST`,
      ...services.map(service => `${service.name}: ${money(service.price)}`),
      `Subtotal: ${money(subtotal)}`,
      ...(subtotal > amount ? [`Discount: ${money(subtotal - amount)}`] : []),
      `Total: ${money(amount)}`,
      snapshot.paymentStatus === 'paid' ? `Payment status: Paid (${snapshot.paymentMethod})` : 'Payment status: Due at the clinic',
    ],
  };
}

export function subscriptionInvoice(id, snapshot, issuedAt, expiresAt) {
  return {
    reference: `SUB-${id}`,
    title: 'Subscription invoice',
    lines: [
      `Issued: ${date(issuedAt)} IST`, `Customer: ${snapshot.customerName || 'Business owner'}`,
      `Plan: ServeQ ${snapshot.plan}`, `Subscription ends: ${date(expiresAt)} IST`,
      `Total: ${money(Number(snapshot.amount || 0) / 100)}`, snapshot.complimentary ? 'Payment status: Complimentary' : 'Payment status: Paid',
      ...(snapshot.orderId ? [`Order reference: ${snapshot.orderId}`] : []),
      ...(snapshot.paymentId ? [`Payment reference: ${snapshot.paymentId}`] : []),
    ],
  };
}

export function renderInvoice(invoice) {
  const document = new PDFDocument({ size: 'A4', margins: { top: 52, bottom: 52, left: 52, right: 52 }, info: { Title: invoice.title } });
  const chunks = [];
  const output = new Promise((resolve, reject) => {
    document.on('data', chunk => chunks.push(chunk));
    document.on('end', () => resolve(Buffer.concat(chunks)));
    document.on('error', reject);
  });
  document.font(font).fillColor('#145341').fontSize(14).text('serveQ');
  document.fontSize(24).text(invoice.title).moveDown(0.5);
  document.fillColor('#253731').fontSize(10).text(`Reference: ${invoice.reference}`).moveDown();
  for (const line of invoice.lines) document.text(line, { lineGap: 4 }).moveDown(0.35);
  document.moveDown().fontSize(9).text('This document records the booking or subscription details available to ServeQ.');
  document.end();
  return output;
}
