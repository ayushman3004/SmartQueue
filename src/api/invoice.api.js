import api from './axios.js';

export const getSubscriptionInvoices = () => api.get('/subscriptions/invoices');

export async function downloadInvoice(kind, id) {
  const path = kind === 'booking' ? `/bookings/${id}/invoice` : kind === 'coupon' ? `/subscriptions/invoices/coupon/${id}` : `/subscriptions/invoices/${id}`;
  const { data } = await api.get(path, { responseType: 'blob' });
  const url = URL.createObjectURL(data);
  const link = document.createElement('a');
  link.href = url;
  link.download = `invoice-${id}.pdf`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
