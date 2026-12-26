import { io } from 'socket.io-client';
import api from './axios.js';
import { developmentPreviewNoticeVersion, scribeWorkflow } from '../shared/prescriptionReview.js';

export const getDoctorDashboard = () => api.get('/doctors/dashboard');
export const getDoctorAccess = business => api.get(`/doctors/owner/${business}`);
export const changeDoctorAccess = (business, staff, action) => api.post(`/doctors/owner/${business}/${staff}/${action}`);
export const changeDoctorPassword = data => api.post('/doctors/password', data);
export const doctorVisitAction = (kind, id, action, data) => api.post(`/doctors/${kind}/${id}/${action}`, data);
export const getPrescriptions = () => api.get('/doctors/prescriptions');
export const getPrescriptionNotification = id => api.get(`/doctors/prescriptions/${id}/notification`);
// Use the same authenticated API origin for consent, live speech and review.
export const getScribeStatus = signal => api.get('/doctors/scribe/status', { signal, timeout: 8000 });
export const openScribeSocket = () => io(new URL(api.getUri(), window.location.origin).origin, {
  withCredentials: true, transports: ['websocket'], forceNew: true, reconnection: false, timeout: 10000,
});
export const startScribe = ({ localPreview, ...body }) => api.post('/doctors/scribe/start', {
  ...body, noticeVersion: localPreview ? developmentPreviewNoticeVersion : scribeWorkflow.noticeVersion,
}, { timeout: 10000 });
export const renewScribe = sessionId => api.post('/doctors/scribe/renew', { sessionId }, { timeout: 8000 });
export const getScribeRoles = (sessionId, segments, signal) => api.post('/doctors/scribe/roles',
  { sessionId, segments }, { timeout: 65000, signal });
export const confirmScribeReview = (sessionId, turns, signal) => api.post('/doctors/scribe/review', {
  sessionId, verified: true, turns,
}, { timeout: 70000, signal });
export const closeScribe = (sessionId, reason) => fetch(api.getUri({ url: '/doctors/scribe/close' }), {
  method: 'POST', keepalive: true, credentials: 'omit', redirect: 'error',
  headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId, reason }),
}).then(response => response.ok).catch(() => false);
export const savePrescription = data => api.post('/doctors/prescriptions', data);

export async function downloadPrescription(id) {
  const { data } = await api.get(`/doctors/prescriptions/${id}/pdf`, { responseType: 'blob' });
  const url = URL.createObjectURL(data);
  const link = document.createElement('a');
  link.href = url;
  link.download = `prescription-${id}.pdf`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const checkDoctorDelivery = (business, staff) => api.get(`/doctors/owner/${business}/${staff}/delivery`);
