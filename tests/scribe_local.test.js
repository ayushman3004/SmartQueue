import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDraft, fromNotes } from '../src/components/scribe/draft.js';
import { captureSpeech, languageStatus, recordingSupported } from '../src/components/scribe/localSpeech.js';

test('explicit spoken orders preserve exact units and dates use the visit day in IST', () => {
  const reference = '2097-12-31T19:00:00Z'; // Already January 1 in India.
  const draft = buildDraft([
    { role: 'patient', text: 'I prescribe this.' },
    { role: 'patient', text: 'My symptoms include test symptoms.' },
    { role: 'doctor', text: 'My diagnosis is synthetic.' },
    { role: 'doctor', text: 'I prescribe Sample 0.25 mg for 3 days.' },
    { role: 'doctor', text: 'Follow up in two weeks.' },
    { role: 'omit', text: 'I prescribe omitted words.' },
  ], null, reference);
  assert.equal(draft.fields.symptoms, 'My symptoms include test symptoms.');
  assert.equal(draft.fields.diagnosis, 'My diagnosis is synthetic.');
  assert.equal(draft.fields.medications, 'I prescribe Sample 0.25 mg for 3 days.');
  assert.equal(draft.fields.followUpDate, '2098-01-15');
  assert.equal(draft.fields.followUp, 'Follow up in two weeks.');
  assert.deepEqual(draft.evidence.followUpDate, [4]);
  assert.deepEqual(draft.skipped, [0]);
  const tagged = buildDraft([
    { role: 'patient', field: 'symptoms', text: 'A synthetic complaint.' },
    { role: 'patient', field: 'medications', text: 'A request.' },
    { role: 'doctor', field: 'advice', text: 'An explicit instruction.' },
    { role: 'doctor', field: 'medications', text: 'Diagnosis: Incorrect field.' },
    { role: 'doctor', text: 'Take a deep breath.' },
  ]);
  assert.equal(tagged.fields.symptoms, 'A synthetic complaint.');
  assert.equal(tagged.fields.advice, 'An explicit instruction.');
  assert.equal(tagged.fields.medications, '');
  assert.deepEqual(tagged.skipped, [1, 3, 4]);
  const date = phrase => buildDraft(fromNotes(phrase), null, reference).fields.followUpDate;
  assert.equal(date('Follow-up: in 7 days'), '2098-01-08');
  assert.equal(date('Come back tomorrow.'), '2098-01-02');
  assert.equal(date('Follow up on April 21st, 2099.'), '2099-04-21');
  assert.equal(date('Follow up on 21 April 2099.'), '2099-04-21');
  for (const phrase of ['Follow up if needed', 'Follow up on 01/02/2099', 'Follow up in two weeks if needed',
    'Follow up on 31 February 2099', 'Follow up in 0 days', 'Follow up in one week\nFollow-up date: 2098-01-20']) {
    assert.equal(date(phrase), '', phrase);
  }
});

function useBrowser(t, Engine) {
  for (const [key, value] of Object.entries({ SpeechRecognition: Engine, isSecureContext: true })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => { if (previous) Object.defineProperty(globalThis, key, previous); else delete globalThis[key]; });
  }
}

test('older browsers cannot opt in by adding a property to a cloud recognizer', async t => {
  class RemoteOnly {
    static available() { assert.fail('Must not contact a remote service'); }
    start() { assert.fail('Must never start'); }
  }
  useBrowser(t, RemoteOnly);
  assert.equal(recordingSupported(), false);
  assert.equal(await languageStatus('en-US'), 'unavailable');
});

test('speech pack setup, pause, resume, final segment, and withdrawal stay on the device', async t => {
  let installed = false;
  const instances = [];
  const options = { langs: ['en-US'], processLocally: true };
  class Local {
    static available(input) { assert.deepEqual(input, options); return installed ? 'available' : 'downloadable'; }
    static install(input) { assert.deepEqual(input, options); installed = true; return true; }
    set processLocally(value) { this.local = value; }
    get processLocally() { return this.local; }
    start() {
      assert.equal(this.local, true);
      assert.equal(this.lang, 'en-US');
      instances.push(this);
      this.onstart();
    }
    say(text) { this.onresult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: text } }] }); }
    stop() { this.say('Follow up in seven days.'); this.onend(); }
    abort() { this.aborted = true; this.onend(); }
  }
  useBrowser(t, Local);
  t.mock.method(globalThis, 'fetch', () => assert.fail('Speech must stay local'));
  assert.equal(await languageStatus('en-US'), 'downloadable');
  assert.equal(await languageStatus('en-US', true), 'available');
  const states = [];
  const results = [];
  const optionsForCapture = { onState: s => states.push(s), onCount: () => {}, onFailure: assert.fail, onTurns: turns => results.push(turns) };
  const capture = captureSpeech('en-US', optionsForCapture);
  t.after(capture.discard);
  capture.start();
  instances[0].say('Diagnosis: Synthetic. Medicine: Sample 0.25 mg.');
  capture.pause();
  assert.equal(states.at(-1), 'paused');
  capture.resume();
  capture.stop();
  assert.equal(results.length, 1);
  assert.deepEqual(results[0].map(t => t.text), ['Diagnosis: Synthetic.', 'Medicine: Sample 0.25 mg.', 'Follow up in seven days.', 'Follow up in seven days.']);
  assert.ok(results[0].every(turn => turn.role === ''));
  const withdrawn = captureSpeech('en-US', optionsForCapture);
  withdrawn.start();
  instances.at(-1).say('Private details.');
  withdrawn.discard();
  assert.equal(instances.at(-1).aborted, true);
  instances.at(-1).say('Late event.');
  withdrawn.stop();
  assert.equal(results.length, 1);
});
