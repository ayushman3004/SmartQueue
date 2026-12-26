export const recordingSupported = () => Boolean(globalThis.isSecureContext &&
  globalThis.navigator?.mediaDevices?.getUserMedia && globalThis.AudioContext && globalThis.AudioWorkletNode)

// A closed or paused stream must never reconnect or replay queued audio.
function openStream(socket, sessionId, onResult, onFailure) {
  let closed = false, timer, outstanding = 0, resolveReady, resolveFinish
  const connected = new Promise(resolve => { resolveReady = resolve })
  function discard() {
    closed = true
    clearTimeout(timer)
    resolveReady(false)
    resolveFinish?.(false)
    socket.disconnect()
  }
  function fail() {
    if (closed) return
    discard()
    onFailure('The live speech connection stopped. Check your connection or use notes.')
  }
  function watch() {
    clearTimeout(timer)
    timer = setTimeout(fail, 15000)
  }
  watch()
  socket.once('connect', () => { if (!closed) socket.emit('scribe:open', sessionId) })
  for (const event of ['connect_error', 'disconnect', 'scribe:failed']) socket.once(event, fail)
  socket.once('scribe:ready', ({ remainingMs } = {}) => {
    if (!Number.isFinite(remainingMs) || remainingMs <= 0) return fail()
    clearTimeout(timer)
    resolveReady(remainingMs)
  })
  socket.on('scribe:result', result => {
    if (closed) return
    try {
      onResult(result)
      if (result.done && resolveFinish) {
        resolveFinish(true)
        discard()
      } else {
        outstanding--
        if (outstanding || resolveFinish) watch()
        else clearTimeout(timer)
      }
    } catch { fail() }
  })
  return {
    connected, discard,
    send(pcm) {
      if (!socket.connected || ++outstanding > 25) return fail()
      if (outstanding === 1) watch()
      socket.emit('scribe:frame', pcm)
    },
    finish() {
      if (closed) return false
      watch()
      return new Promise(resolve => {
        resolveFinish = resolve
        socket.emit('scribe:finish')
      })
    },
  }
}

export function captureSpeech(sessionId, connect, { onState, onTurns, onFailure, onProgress }) {
  let phase = 'idle'
  let context, stream, node, started, limit, drain, offset, live
  const turns = []
  const controller = new AbortController()
  const { signal } = controller

  function release() {
    clearTimeout(drain)
    stream?.getTracks().forEach(track => track.stop())
    if (node) { node.port.onmessage = null; node.port.close(); node.disconnect() }
    if (context) void context.close().catch(() => {})
    context = stream = node = null
  }
  function discard() {
    phase = 'closed'
    controller.abort()
    clearTimeout(limit)
    live?.discard()
    release()
    turns.length = 0
  }
  function fail(message) {
    if (signal.aborted || phase === 'done') return
    discard()
    onFailure(message)
  }

  function append(lines, start) {
    if (!Array.isArray(lines)) throw new Error('Invalid transcript')
    for (const line of lines) {
      for (const text of line.trim().split(/(?<=[.!?।])\s+|\n+/u).filter(Boolean)) {
        if (text.length > 10000 || turns.length >= 250) return fail('Transcript limit reached. Continue with notes.')
        turns.push({ text, start, role: '' })
      }
    }
    onProgress(turns, '')
  }

  function liveResult({ partial, text, start }) {
    if (signal.aborted) return
    if (typeof partial === 'string') return onProgress(turns, partial)
    if (!Number.isFinite(start) || typeof text !== 'string') throw new Error('Invalid transcript')
    append([text], offset + start)
  }

  function finish() {
    clearTimeout(limit)
    if (signal.aborted) return
    if (!turns.length) return fail('No speech was recognized. Check the microphone and selected language or use notes.')
    phase = 'done'
    onTurns(turns.splice(0))
  }

  async function handleClip({ data }) {
    if (signal.aborted) return
    if (!data.done) return live.send(data.pcm)
    release()
    if (!await live.finish() || signal.aborted) return
    live = null
    if (phase === 'pausing') {
      phase = 'paused'
      onState('paused')
    } else finish()
  }

  function flush(pause) {
    if (phase !== 'recording') return
    phase = pause ? 'pausing' : 'stopping'
    onState(pause ? 'pausing' : 'transcribing')
    drain = setTimeout(() => fail('The microphone did not stop cleanly. Please use notes.'), 5000)
    node.port.postMessage('flush')
    stream.getTracks().forEach(track => track.stop())
  }

  function stop() {
    if (phase === 'recording') return flush(false)
    if (phase === 'pausing') { phase = 'stopping'; onState('transcribing'); return }
    if (phase === 'paused' || phase === 'starting') { live?.discard(); release(); finish() }
  }

  async function listen() {
    if (!['idle', 'paused'].includes(phase)) return
    phase = 'starting'
    onState('connecting')
    try {
      const mic = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } })
      if (phase !== 'starting') { mic.getTracks().forEach(track => track.stop()); return }
      stream = mic
      const ctx = context = new AudioContext({ sampleRate: 16000 })
      if (ctx.sampleRate !== 16000) throw new Error('Unsupported audio rate')
      await ctx.audioWorklet.addModule('/scribe-pcm.js?v=5')
      if (phase !== 'starting') return
      await ctx.resume()
      if (phase !== 'starting') return
      live = openStream(connect(), sessionId, liveResult, fail)
      const remainingMs = await live.connected
      if (!remainingMs || phase !== 'starting') return
      node = new AudioWorkletNode(ctx, 'serveq-speech-clips', {
        channelCount: 1, channelCountMode: 'explicit',
      })
      node.port.onmessage = handleClip
      node.onprocessorerror = () => fail('Microphone processing stopped. Continue with notes.')
      mic.getAudioTracks()[0].onended = () => fail('The microphone was disconnected. Continue with notes.')
      ctx.createMediaStreamSource(mic).connect(node).connect(ctx.destination)
      started ??= Date.now()
      clearTimeout(limit)
      // Include setup latency and pauses in the server's capture budget.
      limit = setTimeout(stop, Math.min(remainingMs, 5 * 60000 - (Date.now() - started)))
      offset = (Date.now() - started) / 1000
      phase = 'recording'
      onState('recording', started)
    } catch { fail('Could not start the microphone. Check browser support and permissions or use notes.') }
  }

  return { start: listen, resume: listen, pause: () => flush(true), stop, discard }
}
