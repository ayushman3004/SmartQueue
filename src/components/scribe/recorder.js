import { closeScribe, confirmScribeReview, getScribeRoles, openScribeSocket, renewScribe, startScribe } from '../../api/doctor.api.js'
import { fillSpeakerRoles } from './roles.js'
import { captureSpeech } from './speech.js'

export function createRecorder(scope, { onState, onTurns, onFailure, onProgress }) {
  let speech, sessionId, heartbeat, deadline, pendingRenewal, closeReason
  const controller = new AbortController()
  const speakers = new AbortController()
  const { signal } = controller
  function dispose(reason = 'closed') {
    if (signal.aborted) return
    closeReason = reason
    controller.abort()
    speakers.abort()
    clearInterval(heartbeat)
    clearTimeout(deadline)
    speech?.discard()
    if (sessionId && reason !== 'approved') return closeScribe(sessionId, reason)
  }
  function fail(error) {
    if (signal.aborted) return
    dispose('failed')
    onFailure(typeof error === 'string' ? error : error?.response?.data?.message ||
      'Recording interrupted. Check your connection or continue manually.')
  }
  async function start(language, locale) {
    try {
      onState('connecting')
      const { data } = await startScribe({ ...scope, consent: 'granted', language, locale })
      sessionId = data.data.sessionId
      if (signal.aborted) { void closeScribe(sessionId, closeReason); return }
      const remaining = new Date(data.data.expiresAt).getTime() - Date.now()
      if (!sessionId || !(remaining > 0)) return fail('Could not open a recording session. Please reopen the visit.')
      deadline = setTimeout(() => {
        dispose('expired')
        onFailure('The session expired. The transcript and draft have been discarded.')
      }, remaining)
      heartbeat = setInterval(async () => {
        if (pendingRenewal) return
        pendingRenewal = true
        try { await renewScribe(sessionId) }
        catch (error) { fail(error) }
        finally { pendingRenewal = false }
      }, 15000)
      speech = captureSpeech(sessionId, openScribeSocket, { onState, onTurns, onFailure: fail, onProgress })
      await speech.start()
    } catch (error) { fail(error) }
  }
  return {
    start, dispose,
    get sessionId() { return sessionId },
    pause() { speech.pause() },
    resume() { speech.resume() },
    stop() { speech.stop() },
    cancelRoles() { speakers.abort() },
    async suggestRoles(turns, apply) {
      try {
        await fillSpeakerRoles(turns, async segments => {
          const { data } = await getScribeRoles(sessionId, segments, speakers.signal)
          return data.data.roles
        }, apply, speakers.signal)
        return speakers.signal.aborted ? null : 'ready'
      } catch (error) {
        if (speakers.signal.aborted) return null
        if ([401, 403, 409].includes(error.response?.status)) {
          fail(error)
          return null
        }
        // An unavailable model must never discard the captured transcript.
        return 'unavailable'
      }
    },
    async confirmReview(turns) {
      try {
        // Omitted, masked and explicitly classified statements need no AI input.
        const included = []
        const indexes = []
        turns.forEach(({ role, text, field }, index) => {
          if (field || !['doctor', 'patient'].includes(role) || !text.trim() || /\[(patient|email|phone|ID)\]/i.test(text)) return
          included.push({ role, text })
          indexes.push(index)
        })
        const { data } = await confirmScribeReview(sessionId, included, signal)
        if (signal.aborted) return null
        if (data.data.fallback) return { fallback: true }
        const selections = turns.map(() => 'omit')
        indexes.forEach((original, index) => { selections[original] = data.data.selections[index] })
        return { selections }
      } catch (error) { fail(error); return null }
    },
  }
}
