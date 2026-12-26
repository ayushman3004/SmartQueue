import { getBusinessDate } from '../../utils/bookingDates.js'
import { prescriptionKeys } from '../../shared/prescriptionReview.js'
import { maskIdentifiers } from '../../shared/scribePrivacy.js'

export { maskIdentifiers }

const headings = {
  symptoms: 'symptoms', symptom: 'symptoms', findings: 'symptoms', 'symptoms and findings': 'symptoms',
  diagnosis: 'diagnosis', medications: 'medications', medication: 'medications', medicines: 'medications',
  medicine: 'medications', 'medications and instructions': 'medications', investigations: 'investigations',
  tests: 'investigations', advice: 'advice', 'follow-up': 'followUp', 'follow up': 'followUp',
  'follow-up date': 'followUpDate', 'follow up date': 'followUpDate',
  'लक्षण': 'symptoms', 'निदान': 'diagnosis', 'दवाइयाँ': 'medications', 'जाँच': 'investigations', 'सलाह': 'advice',
  'উপসর্গ': 'symptoms', 'রোগ নির্ণয়': 'diagnosis', 'ওষুধ': 'medications', 'পরীক্ষা': 'investigations', 'পরামর্শ': 'advice',
}

// Preserve the full instruction, including qualifiers, dosage units and duration.
const followUpCue = /^(?:please )?(?:follow[ -]?up|come back|return for (?:a )?(?:review|follow[ -]?up)|see me again|review)(?= (?:in|on|after|if|tomorrow)\b)/i
function spokenField(text) {
  if (/^(?:my |your |the )?(?:final )?diagnosis is /i.test(text)) return 'diagnosis'
  if (/^(?:I (?:am prescribing|prescribe)|I['’]m prescribing|medications? (?:is|are)) /i.test(text)) return 'medications'
  if (/^(?:please )?(?:take|start taking) .*(?:\d\s*(?:mg|mcg|ml|g)\b|\b(?:tablets?|capsules?|drops?)\b)/i.test(text)) return 'medications'
  if (/^I (?:am ordering|order) /i.test(text)) return 'investigations'
  if (/^I advise /i.test(text)) return 'advice'
  if (/^(?:my |the )?symptoms? (?:are|include|is) /i.test(text)) return 'symptoms'
  if (followUpCue.test(text)) return 'followUp'
  return null
}

export function fromNotes(notes, patient) {
  return notes.split(/\r?\n/).map(line => maskIdentifiers(line.trim(), patient))
    .filter(Boolean).map(text => ({ text, role: 'doctor' }))
}

export function isFutureDate(value) {
  if (!/^\d{4}-\d\d-\d\d$/.test(value)) return false
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value) && value > getBusinessDate(Date.now())
}

const months = 'january february march april may june july august september october november december'.split(' ')
const numbers = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve']
const pad = value => String(value).padStart(2, '0')

// Only unambiguous whole instructions may populate the date picker. Keep the source visible.
function followUpDate(value, reference) {
  const when = value.toLowerCase().replace(followUpCue, '').trim().replace(/[.।]$/, '')
  const absolute = when.replace(/^on /, '')
  let candidate = absolute
  const dayFirst = /^(\d{1,2})(?:st|nd|rd|th)? (?:of )?([a-z]+),? (\d{4})$/.exec(absolute)
  const monthFirst = /^([a-z]+) (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})$/.exec(absolute)
  if (dayFirst || monthFirst) {
    const [, day, month, year] = dayFirst || [null, monthFirst[2], monthFirst[1], monthFirst[3]]
    candidate = year + '-' + pad(months.indexOf(month) + 1) + '-' + pad(day)
  }
  const interval = /^(?:in|after) ([a-z]+|\d{1,3}) (days?|weeks?)$/.exec(when)
  if (interval || when === 'tomorrow') {
    const count = interval ? Number(interval[1]) || numbers.indexOf(interval[1]) : 1
    const day = getBusinessDate(reference)
    if (count < 1 || !day) return ''
    const date = new Date(day + 'T00:00:00Z')
    date.setUTCDate(date.getUTCDate() + count * (interval?.[2].startsWith('week') ? 7 : 1))
    candidate = date.toISOString().slice(0, 10)
  }
  return isFutureDate(candidate) ? candidate : ''
}

export function buildDraft(turns, selections = null, reference = Date.now()) {
  const fields = Object.fromEntries([...prescriptionKeys, 'followUpDate'].map(key => [key, '']))
  const evidence = {}
  const skipped = []
  const dates = []
  turns.forEach((turn, index) => {
    const text = turn.text.trim()
    const { role } = turn
    if (!text || role === 'omit') return
    const match = /^([^:]{1,32}):\s*(.+)$/u.exec(text)
    const heading = match?.[1].toLowerCase().trim()
    const labelled = Object.hasOwn(headings, heading) ? headings[heading] : null
    // An explicit field selected during review can classify free speech, never override a conflicting cue.
    const detected = labelled || spokenField(text)
    const explicit = detected || (prescriptionKeys.includes(turn.field) ? turn.field : null)
    const key = selections ? selections[index] : explicit
    const value = labelled ? match[2].trim() : text
    if (!value || !explicit || key !== explicit || (turn.field && turn.field !== key) || (role !== 'doctor' && !(role === 'patient' && key === 'symptoms')) ||
        /\[(patient|email|phone|ID)\]/i.test(text) ||
        /\?|\b(maybe|possible|possibly|uncertain|unclear|consider|suspect(?:ed)?|rule out|differential|history of|previously|provisional|might|unsure|likely)\b/i.test(value) ||
        (['diagnosis', 'medications', 'investigations'].includes(key) && /\b(no|not|denies|negative for|ruled out|used to|was taking|don['’]t|never|discontinue|stopped|instead of)\b/i.test(value))) {
      skipped.push(index)
      return
    }
    if (key === 'followUpDate' || key === 'followUp') {
      const date = followUpDate(value, reference)
      if (date || key === 'followUpDate') dates.push({ date, index })
      if (key === 'followUpDate') return
    }
    fields[key] = [fields[key], value].filter(Boolean).join('\n')
    evidence[key] ??= []
    evidence[key].push(index)
  })
  if (dates.length === 1 && dates[0].date) {
    fields.followUpDate = dates[0].date
    evidence.followUpDate = [dates[0].index]
  } else {
    skipped.push(...dates.map(({ index }) => index))
  }
  return { fields, evidence, skipped: skipped.sort((a, b) => a - b) }
}

// Preserve reviewed field choices and unambiguous cues even when the AI disagrees.
// Only suggest uncued wording after the same role, uncertainty and identifier checks.
export function buildAssistedDraft(turns, { selections, fallback } = {}, reference = Date.now()) {
  const draft = buildDraft(turns, null, reference)
  if (!selections) return { ...draft, fallback }
  const suggestions = {}
  for (const index of draft.skipped) {
    const field = selections[index]
    if (!prescriptionKeys.includes(field) || turns[index].field || draft.evidence[field]?.includes(index)) continue
    const candidate = buildDraft([{ ...turns[index], field }], null, reference)
    if (candidate.fields[field]) suggestions[index] = { field, value: candidate.fields[field] }
  }
  return { ...draft, suggestions }
}
