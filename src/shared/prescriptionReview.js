// Earlier consent covered field selection only after speaker verification.
export const scribeWorkflow = { noticeVersion: 7, speechModel: 'render-vosk-v1', extractionModel: 'render-qwen-labels-v2' }
export const developmentPreviewNoticeVersion = 8
export const speakerBatchSize = 12
export const speechLanguages = { 'en-US': 'English (US)', 'en-IN': 'English (India)', 'hi-IN': 'Hindi' }

// Both ends hash the same immutable preview, including who and which visit it belongs to.
export const prescriptionKeys = ['symptoms', 'diagnosis', 'medications', 'investigations', 'advice', 'followUp']

export async function reviewDigest({ bookingId, patientId, clinicId, doctorId, source, sessionId, ...fields }) {
  const preview = JSON.stringify([
    'serveq-review-v1', bookingId, patientId, clinicId, doctorId, source, sessionId || '',
    ...prescriptionKeys.map(key => (fields[key] || '').trim()), fields.followUpDate || '',
  ])
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(preview))
  return Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, '0')).join('')
}
