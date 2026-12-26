import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildAssistedDraft } from '../src/components/scribe/draft.js'
import { captureSpeech } from '../src/components/scribe/speech.js'
import { fillSpeakerRoles, speakerSuggestions } from '../src/components/scribe/roles.js'
import { randomBytes } from 'node:crypto'
import { classifyStatements, developmentPreview, identifySpeakers, reviewedStatements, scribeConfigured, scribeLanguages } from '../src/modules/doctor/scribe-service.js'

const signal = new AbortController().signal

test('the admin preview requires explicit development settings and cannot replace a hosted service', () => {
  const env = { NODE_ENV: 'development', SCRIBE_DEV_PREVIEW_TOKEN: randomBytes(32).toString('hex') }
  assert.equal(developmentPreview(env), true)
  assert.equal(scribeConfigured(env), false)
  for (const override of [
    { NODE_ENV: 'production' }, { NODE_ENV: undefined }, { RENDER: 'true' },
    { SCRIBE_DEV_PREVIEW_TOKEN: '' }, { SCRIBE_DEV_PREVIEW_TOKEN: 'invalid' },
    { SCRIBE_INTERNAL_ADDRESS: 'serveq-scribe:10000' }, { SCRIBE_SERVICE_TOKEN: 'configured' },
    { SCRIBE_CLINIC_ID: '1'.repeat(24) },
  ]) assert.equal(developmentPreview({ ...env, ...override }), false)
})

test('clinical recording requires the Render private service and secrets stay on the server', async t => {
  const token = randomBytes(32).toString('hex')
  const env = { SCRIBE_INTERNAL_ADDRESS: 'serveq-scribe-abc1:10000', SCRIBE_SERVICE_TOKEN: token }
  assert.equal(scribeConfigured(env), true)
  for (const address of ['localhost:10000', '127.0.0.1:10000', 'serveq-scribe.example.org:10000', 'serveq-scribe:10000/other']) {
    assert.equal(scribeConfigured({ ...env, SCRIBE_INTERNAL_ADDRESS: address }), false)
  }
  assert.equal(scribeConfigured({ ...env, SCRIBE_SERVICE_TOKEN: '' }), false)
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key]
    process.env[key] = value
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old })
  }
  const turns = [{ role: 'patient', text: 'Synthetic' }, { role: 'doctor', text: 'Reviewed' }]
  const fetch = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.redirect, 'error')
    assert.equal(init.cache, 'no-store')
    assert.equal(init.headers.Authorization, 'Bearer ' + token)
    if (url === 'http://serveq-scribe-abc1:10000/ready') {
      return Response.json({ languages: ['en-IN', 'invalid'] })
    }
    assert.equal(url, 'http://serveq-scribe-abc1:10000/classify')
    assert.deepEqual(JSON.parse(init.body), turns)
    return Response.json({ selections: ['medications', 'diagnosis'] })
  })
  assert.deepEqual(await scribeLanguages(), ['en-IN'])
  assert.deepEqual(await classifyStatements(turns, signal), { selections: ['omit', 'diagnosis'] })
  for (const labels of [[], ['diagnosis', 'invented']]) {
    fetch.mock.mockImplementationOnce(async () => Response.json({ selections: labels }))
    await assert.rejects(classifyStatements(turns, signal), { statusCode: 503 })
  }
  fetch.mock.mockImplementationOnce(async () => Response.json({ languages: ['en-IN'], unexpected: 'x'.repeat(8500) }))
  await assert.rejects(scribeLanguages(), { statusCode: 503 })
  fetch.mock.mockImplementationOnce(async () => new Response('Private details', { status: 500 }))
  await assert.rejects(scribeLanguages(), { statusCode: 503, message: /^The scribe is unavailable/ })
  for (const roles of [[], ['diagnosis'], ['doctor', 'patient'], ['unverified']]) {
    fetch.mock.mockImplementationOnce(async () => Response.json({ roles }))
    await assert.rejects(identifySpeakers(['Example'], {}, signal), { statusCode: 503 })
  }
  for (const malformed of [[], [' '], [{ text: 'Extra', patientId: 'private' }], ['x'.repeat(10001)], Array(13).fill('test')]) {
    await assert.rejects(identifySpeakers(malformed, {}, signal), { statusCode: 400 })
  }
})

test('AI fills roles, flags unclear lines for omission and preserves manual corrections, edits and splits', () => {
  const original = ['Question', 'Answer', 'Unclear', 'Another question'].map((text, start) => ({ text, start, role: '' }))
  const apply = speakerSuggestions(original, ['doctor', 'patient', 'unknown', 'doctor'])
  const inferred = apply(original)
  assert.deepEqual(inferred.map(turn => turn.role), ['doctor', 'patient', 'omit', 'doctor'])
  assert.ok(inferred.every(turn => turn.suggested))
  assert.deepEqual(inferred.map(turn => turn.text), original.map(turn => turn.text))
  const corrected = { ...original[0], role: 'patient', field: 'symptoms' }
  const edited = { ...original[1], text: 'New text' }
  const updated = apply([corrected, edited, { text: 'Split one', role: '' }, { text: 'Split two', role: '' }, original[3]])
  assert.deepEqual(updated.map(turn => turn.role), ['patient', '', '', '', 'doctor'])
  assert.equal(updated[0], corrected)
  assert.equal(updated[1], edited)
  assert.throws(() => speakerSuggestions(original, ['doctor']))
  assert.throws(() => speakerSuggestions(original, ['patient', 'doctor', 'symptoms', 'unknown']))
})

test('speaker detection fills each batch in order and stops applying results on withdrawal', async () => {
  const turns = Array.from({ length: 27 }, (_, i) => ({ text: 'Line ' + i, role: '', start: i }))
  const controller = new AbortController()
  let current = turns
  const sizes = []
  await fillSpeakerRoles(turns, async segments => {
    sizes.push(segments.length)
    if (sizes.length === 2) {
      assert.equal(current[0].role, 'doctor')
      assert.equal(current[12].role, '')
      controller.abort()
    }
    return segments.map(() => 'doctor')
  }, update => { current = update(current) }, controller.signal)
  assert.deepEqual(sizes, [12, 12])
  assert.equal(current.filter(turn => turn.role === 'doctor').length, 12)
  assert.equal(current[12].role, '')
})

test('speaker detection covers the full recording limit without shifting the final partial batch', async () => {
  const turns = Array.from({ length: 250 }, (_, i) => ({ text: String(i), role: '' }))
  let current = turns
  const sizes = []
  await fillSpeakerRoles(turns, async segments => {
    sizes.push(segments.length)
    return segments.map(text => Number(text) % 5 ? 'patient' : 'doctor')
  }, update => { current = update(current) }, signal)
  assert.deepEqual(sizes, [...Array(20).fill(12), 10])
  assert.deepEqual(current.map(turn => turn.role), turns.map((_, i) => i % 5 ? 'patient' : 'doctor'))
})

test('only verified text and roles are allowed for classification', () => {
  const valid = { role: 'doctor', text: 'Reviewed' }
  for (const bad of [{ ...valid, patientId: 'secret' }, { ...valid, role: 'omit' }, { ...valid, text: 'Patient name' },
    { ...valid, text: 'example@test.org' }, { ...valid, text: 'Call [phone]' }, { ...valid, text: 'x'.repeat(10001) }]) {
    assert.throws(() => reviewedStatements([bad], { name: 'Patient name' }), { statusCode: 400 })
  }
  assert.deepEqual(reviewedStatements([valid]), [valid])
})

test('AI labels honor clinician selections, preserve evidence, and require acceptance for uncued wording', () => {
  const turns = [
    { role: 'patient', text: 'Example complaint.' },
    { role: 'patient', text: 'I prescribe Sample.' },
    { role: 'doctor', text: 'My diagnosis is synthetic.' },
    { role: 'doctor', text: 'Example instruction.', field: 'advice' },
    { role: 'doctor', text: 'I prescribe Sample 0.25 mg for three days.' },
    { role: 'doctor', text: 'Maybe start a medication.' },
    { role: 'doctor', text: 'Diagnosis: conflicting field.' },
    { role: 'doctor', text: 'Follow up in two weeks.' },
  ]
  const selections = ['symptoms', 'medications', 'diagnosis', 'omit', 'diagnosis', 'medications', 'advice', 'followUpDate']
  const draft = buildAssistedDraft(turns, { selections }, '2097-01-01')
  assert.equal(draft.fields.symptoms, '')
  assert.equal(draft.fields.advice, turns[3].text)
  assert.equal(draft.fields.medications, turns[4].text)
  assert.deepEqual(draft.evidence.medications, [4])
  assert.equal(draft.fields.diagnosis, 'My diagnosis is synthetic.\nconflicting field.')
  assert.deepEqual(draft.skipped, [0, 1, 5])
  assert.deepEqual(draft.suggestions, { 0: { field: 'symptoms', value: turns[0].text } })
  assert.equal(draft.fields.followUpDate, '2097-01-15')
  const fallback = buildAssistedDraft(turns, { fallback: true })
  assert.equal(fallback.fallback, true)
  assert.equal(fallback.fields.medications, turns[4].text)
})

test('discarding while microphone permission is pending stops the stream and never sends audio', async t => {
  const mic = Promise.withResolvers()
  let stopped = false
  t.mock.method(globalThis, 'fetch', () => assert.fail('No requests after discard'))
  const original = Object.getOwnPropertyDescriptor(globalThis.navigator, 'mediaDevices')
  Object.defineProperty(globalThis.navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: () => mic.promise } })
  t.after(() => {
    if (original) Object.defineProperty(globalThis.navigator, 'mediaDevices', original)
    else delete globalThis.navigator.mediaDevices
  })
  const capture = captureSpeech('session', assert.fail, { onState() {}, onFailure: assert.fail, onTurns: assert.fail })
  const waiting = capture.start()
  capture.discard()
  mic.resolve({ getTracks: () => [{ stop() { stopped = true } }] })
  await waiting
  assert.equal(stopped, true)
})

test('live audio sends 200 ms frames without waiting for silence and flushes a short tail', () => {
  const messages = []
  let processor
  runInNewContext(readFileSync(new URL('../public/scribe-pcm.js', import.meta.url), 'utf8'), {
    sampleRate: 16000,
    AudioWorkletProcessor: class { port = { postMessage: data => messages.push(data) } },
    registerProcessor: (_, Worklet) => { processor = new Worklet() },
  })
  for (let i = 0; i < 51; i++) processor.process([[new Float32Array(128).fill(i < 25 ? 0.5 : 0)]])
  assert.deepEqual(messages.map(m => m.pcm.byteLength), [6400, 6400])
  processor.port.onmessage()
  assert.equal(messages[2].pcm.byteLength, 256)
  assert.equal(messages[3].done, true)
})

test('the hosted recorder pauses, drains final words and discards late speech on disconnect', async t => {
  const states = [], progress = [], transcripts = [], failures = [], sockets = []
  let port, stopped = 0
  const track = { stop() { stopped++ } }
  const mediaDevices = { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) }
  const AudioContext = class {
    sampleRate = 16000
    audioWorklet = { addModule: async () => {} }
    async resume() {}
    async close() {}
    createMediaStreamSource() { return { connect: node => node } }
  }
  const AudioWorkletNode = class {
    port = port = { close() {}, postMessage() { queueMicrotask(() => this.onmessage?.({ data: { done: true } })) } }
    connect() {}
    disconnect() {}
  }
  for (const [target, key, value] of [[navigator, 'mediaDevices', mediaDevices], [globalThis, 'AudioContext', AudioContext],
    [globalThis, 'AudioWorkletNode', AudioWorkletNode]]) {
    const old = Object.getOwnPropertyDescriptor(target, key)
    Object.defineProperty(target, key, { configurable: true, value })
    t.after(() => { if (old) Object.defineProperty(target, key, old); else delete target[key] })
  }

  function connect() {
    const socket = new EventEmitter()
    sockets.push(socket)
    socket.connected = true
    socket.disconnect = () => { socket.connected = false; socket.emit('disconnect') }
    socket.once('scribe:open', id => {
      assert.equal(id, 'session')
      socket.emit('scribe:ready', { remainingMs: 20000 })
    })
    socket.on('scribe:frame', () => socket.emit('scribe:result', { partial: 'Draft words' }))
    socket.once('scribe:finish', () => socket.emit('scribe:result', { done: true, text: 'Final words.', start: 1 }))
    queueMicrotask(() => socket.emit('connect'))
    return socket
  }
  const create = () => captureSpeech('session', connect, {
    onState: state => states.push(state), onFailure: message => failures.push(message),
    onTurns: items => transcripts.push(items), onProgress: (items, partial) => progress.push([items.length, partial]),
  })
  const capture = create()
  t.after(capture.discard)
  await capture.start()
  port.onmessage({ data: { pcm: new ArrayBuffer(6400) } })
  assert.deepEqual(progress.at(-1), [0, 'Draft words'])
  capture.pause()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(states.at(-1), 'paused')
  assert.equal(sockets[0].connected, false)
  await capture.resume()
  port.onmessage({ data: { pcm: new ArrayBuffer(6400) } })
  capture.stop()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(transcripts[0].map(line => line.text), ['Final words.', 'Final words.'])
  assert.equal(failures.length, 0)
  const interrupted = create()
  t.after(interrupted.discard)
  await interrupted.start()
  const before = stopped
  sockets.at(-1).disconnect()
  sockets.at(-1).emit('scribe:result', { done: true, text: 'Late', start: 1 })
  assert.ok(stopped > before)
  assert.equal(failures.length, 1)
  assert.equal(transcripts.length, 1)
})
