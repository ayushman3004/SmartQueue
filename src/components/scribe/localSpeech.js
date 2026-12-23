// Never accept a recognizer that can silently use remote speech services.
// In particular, setting a new JS property on an older recognizer isn't sufficient.
function localEngine() {
  if (!globalThis.isSecureContext) return null
  return [globalThis.SpeechRecognition, globalThis.webkitSpeechRecognition].find(Engine =>
    Engine?.prototype && 'processLocally' in Engine.prototype && typeof Engine.available === 'function')
}

export const recordingSupported = () => Boolean(localEngine())
const pack = lang => ({ langs: [lang], processLocally: true })

export async function languageStatus(lang, install = false) {
  const Engine = localEngine()
  if (!Engine) return 'unavailable'
  try {
    if (install && !await Engine.install(pack(lang))) return 'failed'
    const status = await Engine.available(pack(lang))
    if (status === 'available') return status
    if (['downloadable', 'downloading'].includes(status) && typeof Engine.install === 'function') return status
  } catch { return 'failed' }
  return 'unavailable'
}

// Receive final speech segments directly, without a MediaRecorder, audio file or upload.
export function captureSpeech(lang, { onState, onTurns, onFailure, onCount }) {
  const Engine = localEngine()
  let listening, started, limit, drain
  let turns = []
  let phase = 'idle'
  const discard = () => {
    phase = 'closed'
    clearTimeout(limit)
    clearTimeout(drain)
    turns = []
    const engine = listening
    listening = null
    engine?.abort()
  }
  function fail(message) {
    discard()
    onFailure(message)
  }
  function finish() {
    clearTimeout(limit)
    phase = 'done'
    if (!turns.length) return fail('No speech was captured. Check the microphone or use notes.')
    const result = turns
    turns = []
    onTurns(result)
  }
  function stop() {
    if (['closed', 'done', 'stopping'].includes(phase)) return
    if (!listening) return finish()
    phase = 'stopping'
    onState('transcribing')
    if (!drain) flush()
  }
  function flush() {
    drain = setTimeout(() => fail('The microphone did not stop cleanly. Please use notes.'), 8000)
    try { listening.stop() }
    catch { fail('The microphone was interrupted. Please use notes.') }
  }
  function listen() {
    if (!['idle', 'paused'].includes(phase)) return
    phase = 'starting'
    onState('connecting')
    try {
      const engine = new Engine()
      engine.processLocally = true
      if (engine.processLocally !== true) throw new Error('Local speech required')
      engine.lang = lang
      engine.continuous = true
      engine.interimResults = false
      listening = engine
      engine.onstart = () => {
        if (engine !== listening || phase !== 'starting') return
        if (!started) {
          started = Date.now()
          limit = setTimeout(stop, 5 * 60000)
        }
        phase = 'recording'
        onState('recording', started)
      }
      engine.onresult = event => {
        if (engine !== listening) return
        const start = Math.max(0, (Date.now() - started) / 1000)
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i]
          if (!result.isFinal) continue
          const text = result[0].transcript.trim()
          // A single recognition result can include several speakers or sentences.
          for (const line of text.split(/(?<=[.!?।])\s+|\n+/u).filter(Boolean)) {
            if (line.length > 10000 || turns.length >= 250) return fail('Transcript limit reached. Continue with notes.')
            turns.push({ text: line, start, role: '' })
          }
        }
        onCount(turns.length)
      }
      engine.onerror = event => {
        if (engine !== listening || event.error === 'no-speech') return
        fail('On-device recording failed. Check microphone permission and the local speech pack, or use notes.')
      }
      engine.onend = () => {
        if (engine !== listening) return
        listening = null
        clearTimeout(drain)
        drain = null
        if (phase === 'stopping') return finish()
        // Browsers may stop on a long silence. Never reopen the microphone automatically.
        phase = 'paused'
        onState('paused')
      }
      engine.start()
    } catch { fail('Local speech recognition could not start. Check browser support or use notes.') }
  }
  return {
    start: listen, resume: listen, stop, discard,
    pause() {
      if (phase !== 'recording') return
      phase = 'pausing'
      onState('pausing')
      flush()
    },
  }
}
