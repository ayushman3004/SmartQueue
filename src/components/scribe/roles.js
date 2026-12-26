import { speakerBatchSize } from '../../shared/prescriptionReview.js'

// A user may correct, omit or split a line while the model is running.
// Only apply results to the same unchanged objects, never to a reused row index.
export function speakerSuggestions(submitted, roles) {
  if (!Array.isArray(roles) || roles.length !== submitted.length ||
      roles.some(role => !['doctor', 'patient', 'unknown'].includes(role))) {
    throw new Error('Invalid speaker labels')
  }
  const labels = new Map(submitted.map((turn, index) => [turn, roles[index]]))
  return current => current.map(turn => {
    const label = labels.get(turn)
    if (!label || turn.role) return turn
    return { ...turn, role: label === 'unknown' ? 'omit' : label, suggested: true }
  })
}

// Show early results during long consultations. Only one batch competes for
// the private model at a time. Cancellation also stops any subsequent batches.
export async function fillSpeakerRoles(turns, identify, apply, signal) {
  for (let start = 0; start < turns.length && !signal.aborted; start += speakerBatchSize) {
    const batch = turns.slice(start, start + speakerBatchSize)
    const roles = await identify(batch.map(turn => turn.text))
    if (signal.aborted) return
    apply(speakerSuggestions(batch, roles))
  }
}
