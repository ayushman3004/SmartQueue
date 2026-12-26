import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDraft, fromNotes } from '../src/components/scribe/draft.js';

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
