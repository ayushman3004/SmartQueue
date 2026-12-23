import { closeScribe, confirmScribeReview, renewScribe, startScribe } from '../../api/doctor.api.js'
import { captureSpeech, languageStatus } from './localSpeech.js'

export function createRecorder(scope, onState, onTurns, onFailure, onCount) {
  let speech, sessionId, heartbeat, deadline, pendingRenewal, closeReason
  const controller = new AbortController()
  const { signal } = controller
  function dispose(reason = 'closed') {
    if (signal.aborted) return
    closeReason = reason
    controller.abort()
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
      if (await languageStatus(locale) !== 'available') return fail('The on-device speech pack is unavailable. Use notes or try another language.')
      if (signal.aborted) return
      const { data } = await startScribe({ ...scope, consent: 'granted', language })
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
      speech = captureSpeech(locale, { onState, onTurns, onFailure: fail, onCount })
      speech.start()
    } catch (error) { fail(error) }
  }
  return {
    start, dispose,
    get sessionId() { return sessionId },
    pause() { speech.pause() },
    resume() { speech.resume() },
    stop() { speech.stop() },
    async confirmReview() {
      try {
        await confirmScribeReview(sessionId, signal)
        return !signal.aborted
      } catch (error) { fail(error); return false }
    },
  }
}
