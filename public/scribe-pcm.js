/* global AudioWorkletProcessor, registerProcessor, sampleRate */
// Mono, 16 kHz PCM in 200 ms frames. Never play input to the speakers.
class SpeechClips extends AudioWorkletProcessor {
  constructor() {
    super()
    this.samples = new Int16Array(sampleRate / 5)
    this.length = 0
    this.port.onmessage = () => {
      this.flush()
      this.port.postMessage({ done: true })
      this.closed = true
    }
  }

  flush() {
    if (!this.length) return
    const pcm = this.samples.slice(0, this.length).buffer
    this.port.postMessage({ pcm }, [pcm])
    this.samples.fill(0)
    this.length = 0
  }

  process(inputs) {
    if (this.closed) return false
    for (const sample of inputs[0]?.[0] || []) {
      this.samples[this.length++] = Math.max(-32768, Math.min(32767, Math.round(sample * 32768)))
      if (this.length === this.samples.length) this.flush()
    }
    return true
  }
}
registerProcessor('serveq-speech-clips', SpeechClips)
