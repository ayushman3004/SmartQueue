import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, ArrowRight, AudioLines, Check, FilePenLine, LockKeyhole, Mic, NotebookText, Pause, Play, ShieldCheck, Square, X } from 'lucide-react'
import { useDialog } from '../../hooks/useDialog'
import { prescriptionFields } from '../../hooks/usePrescriptions'
import { savePrescription, startScribe } from '../../api/doctor.api'
import { reviewDigest } from '../../shared/prescriptionReview'
import { buildDraft, fromNotes, isFutureDate, maskIdentifiers, sample } from './draft'
import { createRecorder } from './recorder'
import { languageStatus, recordingSupported } from './localSpeech'
import PreviousPrescriptions from './PreviousPrescriptions'
import './scribe.css'

const duration = seconds => [Math.floor(seconds / 60), Math.floor(seconds % 60)].map(n => String(n).padStart(2, '0')).join(':')
const levels = [6, 10, 16, 10, 22, 31, 14, 8, 19, 32, 42, 23, 13, 26, 16, 9, 14, 6]

function RecordingStatus({ state, recorder, count, started }) {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setSeconds((Date.now() - started) / 1000), 1000)
    return () => clearInterval(timer)
  }, [started])
  const paused = state === 'paused'
  return <div className="sq-capture">
    <h3 role="status"><Mic size={20} /> {paused ? 'Paused' : 'Recording'} · {duration(seconds)}</h3>
    <p>{count} {count === 1 ? 'segment' : 'segments'} transcribed on this device. Capture stops after five minutes, including pauses.</p>
    {paused && <p>The microphone is off. Resume when everyone is ready.</p>}
    <div className="sq-actions">
      <button onClick={() => paused ? recorder.current.resume() : recorder.current.pause()}>
        {paused ? <Play /> : <Pause />} {paused ? 'Resume' : 'Pause'}
      </button>
      <button className="sq-primary" onClick={() => recorder.current.stop()}><Square /> Stop and review</button>
    </div>
  </div>
}

function CheckRow({ value, onChange, children }) {
  return <label className="sq-check"><input type="checkbox" checked={value} onChange={event => onChange(event.target.checked)} /><span>{children}</span></label>
}

function Transcript({ turns, onChange, verified, setVerified }) {
  function update(index, patch) {
    onChange(turns.map((turn, i) => i === index ? { ...turn, ...patch } : turn))
    setVerified(false)
  }
  return <>
    <div><h3>Check speakers and privacy</h3>
      <p>Assign each segment to the person who spoke. Correct any errors and remove identifiers. Omit unclear speech. Choose a field for wording the scribe may miss. Only symptoms can come from the patient.</p></div>
    {turns.map(({ speaker, role, start, text, field }, index) => <div className="sq-turn" key={index}>
      <div><label>{speaker ? 'Speaker ' + speaker : 'Segment ' + (index + 1)} · {duration(start)}
        <select value={role} onChange={event => update(index, { role: event.target.value, field: '' })}>
          <option value="">Choose role</option><option value="doctor">Doctor</option><option value="patient">Patient</option>
          <option value="omit">Other / omit</option>
        </select>
      </label>
      {['doctor', 'patient'].includes(role) && <select aria-label={'Prescription field for segment ' + (index + 1)}
        value={field || ''} onChange={event => update(index, { field: event.target.value })}>
        <option value="">Detect field</option>
        {prescriptionFields.filter(([key]) => role === 'doctor' || key === 'symptoms').map(([key, label]) =>
          <option key={key} value={key}>{label}</option>)}
      </select>}</div>
      <textarea autoComplete="off" maxLength={10000} rows={3} aria-label={'Turn ' + (index + 1)} value={text} onChange={event => update(index, { text: event.target.value })} />
    </div>)}
    <CheckRow value={verified} onChange={setVerified}>I verified the speakers, corrected the text and removed personal identifiers.</CheckRow>
  </>
}

function Review({ fields, onChange, turns, draft, manual, admin }) {
  return <>
    <div><h3>{manual ? 'Manual prescription' : 'Review the draft'}</h3>
      <p>{manual ? 'Enter the clinical details for this visit.' : 'Check every entry against its source. Correct or remove unsupported details. Empty fields stay blank.'}</p></div>
    {draft.skipped.length > 0 && <details className="sq-warning" open>
      <summary>{draft.skipped.length} {draft.skipped.length === 1 ? 'line needs' : 'lines need'} manual review</summary>
      {draft.skipped.map(i => <p key={i}>{turns[i].text}</p>)}
    </details>}
    <div className="sq-fields">
      {prescriptionFields.map(([key, label]) => <div key={key}>
        <label>{label}{key === 'diagnosis' && ' *'}
          <textarea autoComplete="off" name={key} value={fields[key]} onChange={event => onChange(key, event.target.value)}
            maxLength={key === 'followUp' ? 2000 : 10000} rows={key === 'medications' ? 3 : 2} required={key === 'diagnosis'} />
        </label>
        {key === 'medications' && <p>Verify name, strength, dose, route, frequency and duration for each medicine.</p>}
        {draft.evidence[key] && <details><summary>Check source · {draft.evidence[key].length}</summary>
          {draft.evidence[key].map(i => <p key={i}>{turns[i].role} {turns[i].start != null && duration(turns[i].start)} · {turns[i].text}</p>)}
        </details>}
      </div>)}
      <div><label>Follow-up date (optional)<input type="date" value={fields.followUpDate} onChange={event => onChange('followUpDate', event.target.value)} /></label>
        <p>{admin ? 'Test visits do not send reminders.' : 'A future date schedules a reminder in IST.'}</p>
        {draft.evidence.followUpDate && <p>Source · {turns[draft.evidence.followUpDate[0]].text}</p>}</div>
    </div>
  </>
}

export default function ConsultationScribe({ visit, records, admin, onClose, onSaved }) {
  const { patient, booking, accountId, clinic, active, assigned, doctor } = visit
  const canRecord = !admin && active && assigned && clinic.recordingEnabled && recordingSupported()
  const [mode, setMode] = useState(admin ? 'demo' : canRecord ? 'recording' : 'notes')
  const [step, setStep] = useState('capture')
  const [identity, setIdentity] = useState(false)
  const [consent, setConsent] = useState(false)
  const [language, setLanguage] = useState('en')
  const [locale, setLocale] = useState('en-US')
  const [pack, setPack] = useState('checking')
  const [count, setCount] = useState(0)
  const [started, setStarted] = useState(null)
  const [notes, setNotes] = useState('')
  const [state, setState] = useState('')
  const [turns, setTurns] = useState([])
  const [verified, setVerified] = useState(false)
  const [draft, setDraft] = useState(() => buildDraft([]))
  const [fields, setFields] = useState(draft.fields)
  const [checks, setChecks] = useState({})
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const recorder = useRef(null)
  const body = useRef(null)
  const dialog = useDialog(true, requestClose)
  const scope = { bookingId: booking, patientId: patient._id, doctorId: accountId, clinicId: clinic._id, identityConfirmed: identity }
  const testOnly = admin && accountId !== patient._id
  const recording = mode === 'recording'
  const busy = Boolean(state) || saving
  const live = recording && (Boolean(state) || step !== 'capture')
  const stage = step === 'preview' ? 2 : step === 'edit' ? 1 : 0
  const contact = patient.phone ? 'Phone ending ' + patient.phone.slice(-4) :
    patient.email && !patient.email.endsWith('@accounts.serveq.invalid') ? patient.email : 'Verify a second identifier privately'

  useEffect(() => {
    const dismiss = () => { void recorder.current?.dispose(); onClose() }
    const hidden = () => { if (document.hidden && recorder.current) dismiss() }
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pagehide', dismiss)
    return () => {
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pagehide', dismiss)
      void recorder.current?.dispose()
    }
  }, [onClose])
  useEffect(() => {
    body.current.scrollTop = 0
    body.current.focus({ preventScroll: true })
  }, [step])

  useEffect(() => {
    if (!canRecord || !recording || live) return
    let current = true
    languageStatus(locale).then(status => { if (current) setPack(status) })
    return () => { current = false }
  }, [canRecord, recording, locale, live])

  async function installPack() {
    setPack('installing')
    setPack(await languageStatus(locale, true))
  }
  function requestClose() {
    if (saving) return
    if (!live && (notes.trim() || step !== 'capture') && !window.confirm('Discard the unsaved consultation?')) return
    void recorder.current?.dispose()
    onClose()
  }
  function changeMode(next, message = '') {
    setMode(next); setError(message); setConsent(false); setVerified(false); setNotes('')
    setState(''); setTurns([]); setChecks({}); setStep('capture')
    const empty = buildDraft([])
    setDraft(empty); setFields(empty.fields)
  }
  function manual(message = '') {
    const closing = recorder.current?.dispose('withdrawn')
    recorder.current = null
    changeMode('manual', message)
    setStep('edit')
    closing?.then(ok => { if (!ok) setError('Draft cleared. Could not confirm withdrawal with the server. Contact the clinic before recording again.') })
  }
  function startRecording() {
    if (recorder.current || pack !== 'available' || !identity || !consent) return
    setCount(0)
    recorder.current = createRecorder(scope, (next, startTime) => {
      if (startTime) setStarted(startTime)
      setState(next)
    }, items => {
      setTurns(items.map(turn => ({ ...turn, text: maskIdentifiers(turn.text, patient) })))
      setState(''); setStep('speakers')
    }, message => { recorder.current = null; changeMode('notes', message) }, setCount)
    void recorder.current.start(language, locale)
  }
  function review(items) {
    const reference = recording ? started : !active && visit.startTime ? visit.startTime : Date.now()
    const result = buildDraft(items, null, reference)
    setState(''); setError(''); setDraft(result); setFields(result.fields); setTurns(items); setStep('edit')
  }
  async function generate() {
    if (!recording) return review(turns)
    setState('extracting')
    const clean = turns.filter(turn => turn.role !== 'omit').flatMap(turn =>
      turn.text.split(/\r?\n/).map(text => ({ ...turn, text: maskIdentifiers(text.trim(), patient) })))
    if (await recorder.current.confirmReview()) review(clean)
  }
  function preview() {
    if (!fields.diagnosis.trim()) return setError('Enter the doctor’s diagnosis before previewing.')
    if (fields.followUpDate && !isFutureDate(fields.followUpDate)) return setError('Choose a future date in IST or leave the date empty.')
    if (prescriptionFields.some(([key]) => fields[key].length > (key === 'followUp' ? 2000 : 10000))) return setError('Shorten the clinical text to the field limits before continuing.')
    setFields(Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, value.trim()])))
    setChecks({}); setError(''); setStep('preview')
  }
  async function approve() {
    if (saving || !checks.approved || testOnly) return
    setSaving(true); setError('')
    try {
      const payload = { ...scope, ...fields, ...checks, source: mode, sessionId: recorder.current?.sessionId }
      const digest = await reviewDigest(payload)
      const { data } = await savePrescription({ ...payload, digest })
      void recorder.current?.dispose('approved')
      onSaved(data.data)
    } catch (failure) {
      setError(failure.response?.data?.message || 'Could not confirm the save. Check your connection and prescription history before retrying.')
      setSaving(false)
    }
  }
  return createPortal(<div className="sq-overlay">
    <section className="sq-scribe" role="dialog" aria-modal="true" aria-labelledby="sq-title" ref={dialog} tabIndex={-1}
      autoComplete="off" spellCheck={false} translate="no">
      <header>
        <div className="sq-title"><span><AudioLines size={23} /></span><h2 id="sq-title">Consultation scribe</h2>
          <button aria-label="Close scribe" disabled={saving} onClick={requestClose}><X /></button></div>
        <div className="sq-patient"><strong>{patient.name}</strong><span>{contact}</span><span>Visit #{booking.slice(-8)}</span></div>
        <ol>{['Capture', 'Review', 'Approve'].map((label, index) => <li key={label} aria-current={index === stage ? 'step' : undefined}
          className={index <= stage ? 'sq-current' : ''}><span>{index < stage ? <Check size={13} /> : index + 1}</span>{label}</li>)}</ol>
      </header>
      <div ref={body} className="sq-body" tabIndex={-1}>
        {!state && active && ['capture', 'edit'].includes(step) && <PreviousPrescriptions visit={visit} records={records} />}
        {step === 'capture' && !state && <>
          <div className="sq-switch">
            <button aria-pressed={mode !== 'notes'} onClick={() => {
              if (mode === 'notes' && (!notes.trim() || window.confirm('Discard these notes and change capture mode?'))) changeMode(admin ? 'demo' : 'recording')
            }}>
              {admin ? <Play /> : <Mic />}{admin ? 'Sample consultation' : 'Record consultation'}</button>
            <button aria-pressed={mode === 'notes'} onClick={() => { if (mode !== 'notes') changeMode('notes') }}><NotebookText />Use notes</button>
          </div>
          {mode === 'demo' && <div className="sq-capture">
            <div aria-hidden="true" className="sq-wave">{levels.map((height, i) => <i key={i} style={{ height }} />)}</div>
            <h3>Try the scribe with a sample visit</h3>
            <p>Check the speakers, review the draft and approve a test prescription. This admin demo uses a synthetic transcript. The microphone stays off.</p>
          </div>}
          {mode === 'notes' && <div>
            <label>{admin ? 'Test notes' : 'Doctor’s notes'}
              <textarea rows={5} maxLength={16000} autoComplete="off" value={notes} onChange={event => setNotes(event.target.value)}
                placeholder={'Symptoms: …\nDiagnosis: …\nMedicines: …\nInvestigations: …\nAdvice: …\nFollow-up: …'} /></label>
            <p>Use one heading per line. This form copies labelled entries without sending notes to AI. Leave out personal details. For reminders, use “Follow-up date” with YYYY-MM-DD.</p>
          </div>}
          {recording && (!canRecord ? <div className="sq-warning">
            <h3>Recording unavailable</h3><p>{!active ? 'Recording ends when a visit is completed.' : !assigned ? 'Recording needs a verified staff assignment.' :
              !clinic.recordingEnabled ? 'Your clinic needs to enable on-device scribing.' : 'This browser needs HTTPS and on-device speech recognition. Cloud transcription is disabled.'} Use doctor’s notes or manual entry.</p>
          </div> : <>
            <div><h3>Before recording</h3>
              <p>Explain that this device transcribes the conversation. Audio and transcript stay on this device. ServeQ saves the consent decision and the approved prescription. Anyone can decline or withdraw before approval.</p>
              <p>Check identity before starting. Avoid saying names or contact details while recording.</p></div>
            <div className="sq-fields">
              <label>Speech language<select value={locale} disabled={pack === 'installing'} onChange={event => {
                setConsent(false); setPack('checking'); setLocale(event.target.value)
              }}>
                <option value="en-US">English (US)</option><option value="en-IN">English (India)</option>
                <option value="hi-IN">Hindi</option><option value="bn-IN">Bengali</option>
              </select></label>
              <label>Consent conversation language<select value={language} onChange={event => { setConsent(false); setLanguage(event.target.value) }}>
                <option value="en">English</option><option value="hi">Hindi</option><option value="bn">Bengali</option><option value="other">Other</option>
              </select></label>
            </div>
            <div className="sq-pack" role="status">
              {pack === 'available' ? <p>On-device speech is ready. Say each decision separately, for example “My diagnosis is …”, “I prescribe …” or “Follow up in two weeks”.</p> :
                pack === 'unavailable' ? <p>This language is unavailable on this device. Choose another language or use notes.</p> :
                ['checking', 'installing'].includes(pack) ? <p>{pack === 'checking' ? 'Checking local speech support…' : 'Preparing the on-device speech pack…'}</p> :
                <><p>{pack === 'failed' ? 'Could not prepare this language. Try again or use notes.' : 'Your browser needs a speech pack for local transcription. The microphone stays off during setup.'}</p>
                  <button onClick={installPack}>Set up on-device speech</button></>}
            </div>
          </>)}
          <CheckRow value={identity} onChange={setIdentity}>{admin ? 'I confirmed the test patient and visit.' : 'I checked the patient’s name and a second identifier against this visit.'}</CheckRow>
          {recording && canRecord && <CheckRow value={consent} onChange={setConsent}>All participants are adults and agreed to recording and on-device transcription.</CheckRow>}
        </>}
        {['recording', 'paused'].includes(state) && <RecordingStatus state={state} recorder={recorder} count={count} started={started} />}
        {['connecting', 'pausing', 'transcribing', 'extracting'].includes(state) && <div className="sq-capture" role="status">
          <h3>{{ connecting: 'Starting a secure session…', pausing: 'Pausing the microphone…', transcribing: 'Finishing the on-device transcript…', extracting: 'Preparing the prescription draft…' }[state]}</h3>
          <p>Keep this tab open and visible. Switching tabs discards this session.</p>
        </div>}
        {step === 'speakers' && !state && <Transcript turns={turns} onChange={setTurns} verified={verified} setVerified={setVerified} />}
        {step === 'edit' && <>
          {mode === 'manual' && <CheckRow value={identity} onChange={setIdentity}>{admin ? 'I confirmed the test patient and visit.' : 'I checked the patient’s name and a second identifier against this visit.'}</CheckRow>}
          <Review fields={fields} onChange={(key, value) => setFields({ ...fields, [key]: value })} turns={turns} draft={draft} manual={mode === 'manual'} admin={admin} />
        </>}
        {step === 'preview' && <>
          <div><h3>{admin ? 'Test prescription' : 'Final prescription'}</h3>
            <p>{clinic.name} · {doctor.name} · {doctor.doctorId}</p></div>
          <dl>{[...prescriptionFields, ['followUpDate', 'Follow-up date (IST)']].map(([key, title]) => fields[key] &&
            <div key={key}><dt>{title}</dt><dd>{fields[key]}</dd></div>)}</dl>
          {testOnly ? <p className="sq-warning">Preview only. Test drafts can only be approved on your own admin test visit.</p> :
            <fieldset disabled={saving}>
              {fields.medications && <CheckRow value={!!checks.medicationsConfirmed} onChange={value => setChecks({ ...checks, medicationsConfirmed: value })}>I verified each medicine and all its instructions.</CheckRow>}
              {fields.followUpDate && <CheckRow value={!!checks.dateConfirmed} onChange={value => setChecks({ ...checks, dateConfirmed: value })}>I confirmed the follow-up date{!admin && ' and reminder'}.</CheckRow>}
              <CheckRow value={!!checks.approved} onChange={value => setChecks({ ...checks, approved: value })}>
                I rechecked {patient.name} and visit #{booking.slice(-8)} and approve this exact prescription.
              </CheckRow>
            </fieldset>}
        </>}
      </div>
      {error && <p role="alert" className="sq-error">{error}</p>}
      <footer>
        <div className="sq-actions">
          {live && !saving && <button className="sq-withdraw" onClick={() => manual('Consent withdrawn. The microphone is off and the transcript and draft have been cleared.')}>Withdraw consent</button>}
          {step === 'capture' && !busy && <>
            <button className="sq-plain" onClick={() => { if (!notes.trim() || window.confirm('Discard these notes and start manual entry?')) manual() }}><FilePenLine />Manual entry</button>
            {recording && canRecord && <button disabled={!identity} onClick={async () => {
              manual()
              try { await startScribe({ ...scope, consent: 'declined', language }) }
              catch { setError('Microphone off. The declined decision could not be logged. Record it with the clinic.') }
            }}>Decline recording</button>}
            {recording ? canRecord && <button className="sq-primary" disabled={!identity || !consent || pack !== 'available'} onClick={startRecording}><Mic />Start recording</button> :
              <button className="sq-primary" disabled={!identity || (mode === 'notes' && !notes.trim())} onClick={() => {
                if (mode === 'notes') review(fromNotes(notes, patient))
                else { setTurns(sample); setStep('speakers') }
              }}>{mode === 'demo' ? 'Start demo' : 'Create draft'}<ArrowRight /></button>}
          </>}
          {step === 'speakers' && !busy && <>
            {!live && <button onClick={() => { setStep('capture'); setVerified(false) }}><ArrowLeft /> Back</button>}
            <button className="sq-primary" disabled={!verified || turns.some(turn => !turn.role) || !turns.some(turn => turn.role === 'doctor' && turn.text.trim())}
              onClick={generate}>Generate draft <ArrowRight /></button></>}
          {step === 'edit' && <>
            {!live && <button onClick={() => {
              if (Object.values(fields).some(Boolean) && !window.confirm('Discard this draft and start again?')) return
              changeMode(admin ? 'demo' : 'notes')
            }}><ArrowLeft /> Start over</button>}
            <button className="sq-primary" disabled={!identity} onClick={preview}>Preview prescription <ArrowRight /></button>
          </>}
          {step === 'preview' && <>
            <button disabled={saving} onClick={() => { setError(''); setStep('edit') }}><ArrowLeft /> Edit</button>
            {testOnly ? <button className="sq-primary" onClick={onClose}>Finish demo</button> :
              <button className="sq-primary" disabled={saving || !checks.approved || (!!fields.medications && !checks.medicationsConfirmed) || (!!fields.followUpDate && !checks.dateConfirmed)} onClick={approve}>
                <ShieldCheck />{saving ? 'Saving…' : admin ? 'Approve test prescription' : 'Approve and save'}</button>}
          </>}
        </div>
        <small><LockKeyhole size={13} />{live ? 'On-device scribe · Switching tabs discards this session' : 'Only an approved prescription is saved to the patient’s record.'}</small>
      </footer>
    </section>
  </div>, document.body)
}
