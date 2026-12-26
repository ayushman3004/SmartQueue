import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, ArrowRight, AudioLines, Check, FilePenLine, LockKeyhole, Mic, NotebookText, Pause, Play, ShieldCheck, Square, X } from 'lucide-react'
import { useDialog } from '../../hooks/useDialog'
import { prescriptionFields } from '../../hooks/usePrescriptions'
import { getScribeStatus, savePrescription, startScribe } from '../../api/doctor.api'
import { reviewDigest, speechLanguages } from '../../shared/prescriptionReview'
import { buildAssistedDraft, buildDraft, fromNotes, isFutureDate, maskIdentifiers } from './draft'
import { createRecorder } from './recorder'
import { recordingSupported } from './speech'
import PreviousPrescriptions from './PreviousPrescriptions'
import './scribe.css'

const duration = seconds => [Math.floor(seconds / 60), Math.floor(seconds % 60)].map(n => String(n).padStart(2, '0')).join(':')

function RecordingStatus({ state, recorder, progress, started }) {
  const [seconds, setSeconds] = useState(() => (Date.now() - started) / 1000)
  const transcript = useRef(null)
  const { lines, partial, count } = progress
  useEffect(() => {
    transcript.current.scrollTop = transcript.current.scrollHeight
  }, [progress])
  useEffect(() => {
    const timer = setInterval(() => setSeconds((Date.now() - started) / 1000), 1000)
    return () => clearInterval(timer)
  }, [started])
  const paused = state === 'paused'
  return <div className="sq-capture">
    <h3 role="status"><Mic size={20} /> {paused ? 'Paused' : 'Recording'} · {duration(seconds)}</h3>
    <div className="sq-live-text" ref={transcript} role="region" aria-label="Live transcript" tabIndex={0}>
      {!lines.length && !partial && <p>{paused ? 'No speech yet.' : 'Listening… Your words will appear here.'}</p>}
      {lines.map(({ text, start }, index) => <p key={count - lines.length + index}><time>{duration(start)}</time>{text}</p>)}
      {partial && <p className="sq-interim"><time>Live</time>{partial}</p>}
    </div>
    <p>{count ? count + (count === 1 ? ' segment ready for review.' : ' segments ready for review.') : 'Live words may change as you speak.'} Capture stops after five minutes, including pauses.</p>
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

function Transcript({ turns, onChange, verified, setVerified, roleStatus, onManual }) {
  const pending = roleStatus === 'pending'
  function update(index, patch) {
    onChange(current => current.map((turn, i) => i === index ? { ...turn, ...patch } : turn))
    setVerified(false)
  }
  function split(index) {
    const turn = turns[index]
    const parts = turn.text.split(/\r?\n/).filter(line => line.trim()).map(text => ({ start: turn.start, text, role: '' }))
    onChange(current => [...current.slice(0, index), ...parts, ...current.slice(index + 1)])
    setVerified(false)
  }
  return <>
    <div><h3>Check speakers and privacy</h3>
      <p>Check each speaker and correct the text. Split mixed speakers by line, remove identifiers and omit unclear speech. Only symptoms can come from the patient.</p>
      <div role="status">
        {pending && <div className="sq-identifying"><p>AI is identifying speakers from the transcript…</p>
          <button onClick={onManual}>Assign manually</button></div>}
        {roleStatus === 'unavailable' && <p className="sq-warning">AI couldn’t finish identifying speakers. Your transcript is intact. Choose the remaining roles below.</p>}
        {roleStatus === 'ready' && <p>AI suggestions can be wrong. Check any segments marked for omission.</p>}
        {!pending && !turns.some(turn => turn.role === 'doctor' && turn.text.trim()) &&
          <p className="sq-warning">A draft needs at least one statement from the doctor. Check the speaker labels and omit unclear speech.</p>}
      </div>
    </div>
    {turns.map(({ role, start, text, field, suggested }, index) => <div className="sq-turn" key={index}>
      <div><label>Segment {index + 1} · {duration(start)}
        {suggested && <span className="sq-ai-label" title="Suggested by AI">AI</span>}
        <select aria-label={'Speaker for segment ' + (index + 1)} value={role}
          onChange={event => update(index, { role: event.target.value, field: '', suggested: false })}>
          <option value="">{pending ? 'Identifying…' : 'Choose role'}</option>
          <option value="doctor">Doctor</option><option value="patient">Patient</option>
          <option value="omit">{suggested && role === 'omit' ? 'Unclear / omit' : 'Other / omit'}</option>
        </select>
      </label>
      {['doctor', 'patient'].includes(role) && <select aria-label={'Prescription field for segment ' + (index + 1)}
        value={field || ''} onChange={event => update(index, { field: event.target.value })}>
        <option value="">Detect field</option>
        {prescriptionFields.filter(([key]) => role === 'doctor' || key === 'symptoms').map(([key, label]) =>
          <option key={key} value={key}>{label}</option>)}
      </select>}</div>
      <div><textarea autoComplete="off" maxLength={10000} rows={3} aria-label={'Turn ' + (index + 1)} value={text} onChange={event => update(index, { text: event.target.value })} />
        {text.split('\n').filter(line => line.trim()).length > 1 && <button onClick={() => split(index)}>Split by line</button>}</div>
    </div>)}
    {!pending && <CheckRow value={verified} onChange={setVerified}>I verified the speakers, corrected the text and removed personal identifiers.</CheckRow>}
  </>
}

function Review({ fields, onChange, turns, draft, manual, admin, onAccept }) {
  return <>
    <div><h3>{manual ? 'Manual prescription' : 'Review the draft'}</h3>
      <p>{manual ? 'Enter the clinical details for this visit.' : 'Check every entry against its source. Correct or remove unsupported details. Empty fields stay blank.'}</p></div>
    {draft.fallback && <p role="status" className="sq-warning">AI suggestions are unavailable. This draft uses the browser’s field rules. Check all entries and add missing details manually.</p>}
    {draft.suggestions && <p className="sq-pack">Clear instructions and your field choices are filled in. Check any AI suggestions before adding them.</p>}
    {draft.skipped.length > 0 && <details className="sq-warning" open>
      <summary>{draft.skipped.length} {draft.skipped.length === 1 ? 'line needs' : 'lines need'} manual review</summary>
      {draft.skipped.map(i => <div key={i}>
        <p>{turns[i].role === 'patient' ? 'Patient' : 'Doctor'} · {turns[i].text}</p>
        {draft.suggestions?.[i] && <button onClick={() => onAccept(i)}>
          Add to {prescriptionFields.find(([field]) => field === draft.suggestions[i].field)[1].toLowerCase()}
        </button>}
      </div>)}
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
  const canRecord = (admin || (active && assigned && clinic.recordingEnabled)) && recordingSupported()
  const [mode, setMode] = useState(canRecord ? 'recording' : 'notes')
  const [languages, setLanguages] = useState(null)
  const [localPreview, setLocalPreview] = useState(false)
  const [retry, setRetry] = useState(0)
  const [step, setStep] = useState('capture')
  const [identity, setIdentity] = useState(false)
  const [consent, setConsent] = useState(false)
  const [language, setLanguage] = useState('en')
  const [locale, setLocale] = useState('en-US')
  const [progress, setProgress] = useState(null)
  const [started, setStarted] = useState(null)
  const [notes, setNotes] = useState('')
  const [state, setState] = useState('')
  const [turns, setTurns] = useState([])
  const [roleStatus, setRoleStatus] = useState('')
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
  const ready = languages?.includes(locale)
  const recording = mode === 'recording'
  const practice = admin && recording
  const testOnly = practice || (admin && accountId !== patient._id)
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
    const controller = new AbortController()
    getScribeStatus(controller.signal).then(({ data }) => {
      if (controller.signal.aborted) return
      const available = Object.keys(speechLanguages).filter(code => data.data.languages.includes(code))
      setLocalPreview(admin && data.data.localPreview === true)
      setLanguages(available)
      if (available.length) setLocale(current => available.includes(current) ? current : available[0])
    }).catch(() => { if (!controller.signal.aborted) setLanguages([]) })
    return () => controller.abort()
  }, [canRecord, recording, live, retry, admin])

  function requestClose() {
    if (saving) return
    if (!live && (notes.trim() || step !== 'capture') && !window.confirm('Discard the unsaved consultation?')) return
    void recorder.current?.dispose()
    onClose()
  }
  function changeMode(next, message = '') {
    setMode(next); setError(message); setConsent(false); setVerified(false); setNotes(''); setLanguages(null); setIdentity(false)
    setState(''); setTurns([]); setProgress(null); setChecks({}); setStep('capture')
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
    if (recorder.current || !ready || !identity || !consent) return
    setProgress({ count: 0, lines: [], partial: '' })
    const masked = turn => ({ ...turn, text: maskIdentifiers(turn.text, patient) })
    recorder.current = createRecorder({ ...scope, previewOnly: practice, localPreview }, {
      onState(next, startTime) {
        if (startTime) setStarted(startTime)
        setState(next)
      },
      onProgress(items, partial) {
        setProgress({ count: items.length, lines: items.slice(-8).map(masked), partial: maskIdentifiers(partial, patient) })
      },
      async onTurns(items) {
        const session = recorder.current
        const segments = items.map(masked)
        setProgress(null); setTurns(segments); setRoleStatus('pending')
        setState(''); setStep('speakers')
        const result = await session.suggestRoles(segments, setTurns)
        if (session === recorder.current && result) setRoleStatus(result)
      },
      onFailure(message) {
        recorder.current = null; changeMode('notes', message)
      },
    })
    void recorder.current.start(language, locale)
  }
  function review(items, analysis) {
    const reference = recording ? started : !active && visit.startTime ? visit.startTime : Date.now()
    const result = buildAssistedDraft(items, analysis, reference)
    setState(''); setError(''); setDraft(result); setFields(result.fields); setTurns(items); setStep('edit')
  }
  async function generate() {
    setState('extracting')
    const clean = turns.filter(turn => turn.role !== 'omit').flatMap(turn =>
      turn.text.split(/\r?\n/).filter(text => text.trim()).map(text => ({ ...turn, text: maskIdentifiers(text.trim(), patient) })))
    if (clean.length > 250 || new TextEncoder().encode(JSON.stringify(clean.map(({ role, text }) => ({ role, text })))).length > 64000) {
      setState(''); setError('Keep the reviewed transcript to 250 lines and 64 KB. Omit unrelated statements.')
      return
    }
    const session = recorder.current
    const analysis = await session.confirmReview(clean)
    if (analysis && session === recorder.current) review(clean, analysis)
  }
  function acceptSuggestion(index) {
    const { field, value } = draft.suggestions[index]
    setFields({ ...fields, [field]: [fields[field], value].filter(Boolean).join('\n') })
    setDraft({ ...draft, skipped: draft.skipped.filter(i => i !== index),
      evidence: { ...draft.evidence, [field]: [...(draft.evidence[field] || []), index] } })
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
        <ol>{['Capture', 'Review', testOnly ? 'Preview' : 'Approve'].map((label, index) => <li key={label} aria-current={index === stage ? 'step' : undefined}
          className={index <= stage ? 'sq-current' : ''}><span>{index < stage ? <Check size={13} /> : index + 1}</span>{label}</li>)}</ol>
      </header>
      <div ref={body} className="sq-body" tabIndex={-1}>
        {!state && active && ['capture', 'edit'].includes(step) && <PreviousPrescriptions visit={visit} records={records} />}
        {step === 'capture' && !state && <>
          <div className="sq-switch">
            <button aria-pressed={recording} onClick={() => {
              if (!recording && (!notes.trim() || window.confirm('Discard these notes and change capture mode?'))) changeMode('recording')
            }}><Mic />{admin ? 'Live recording' : 'Record consultation'}</button>
            <button aria-pressed={mode === 'notes'} onClick={() => { if (mode !== 'notes') changeMode('notes') }}><NotebookText />Use notes</button>
          </div>
          {mode === 'notes' && <div>
            <label>{admin ? 'Test notes' : 'Doctor’s notes'}
              <textarea rows={5} maxLength={16000} autoComplete="off" value={notes} onChange={event => setNotes(event.target.value)}
                placeholder={'Symptoms: …\nDiagnosis: …\nMedicines: …\nInvestigations: …\nAdvice: …\nFollow-up: …'} /></label>
            <p>Use one heading per line. This form copies labelled entries without sending notes to AI. Leave out personal details. For reminders, use “Follow-up date” with YYYY-MM-DD.</p>
          </div>}
          {recording && (!canRecord ? <div className="sq-warning">
            <h3>Recording unavailable</h3><p>{!admin && !active ? 'Recording ends when a visit is completed.' : !admin && !assigned ? 'Recording needs a verified staff assignment.' :
              !admin && !clinic.recordingEnabled ? 'Recording is unavailable at this clinic.' : 'Use HTTPS and a browser with microphone support.'} Use notes or manual entry.</p>
          </div> : <>
            <div><h3>{practice ? 'Test your microphone' : 'Before recording'}</h3>
              <p>{practice ? 'Use fictional details only. This test ends at preview.' :
                'Confirm identity and explain recording. Anyone can decline or withdraw before approval.'}</p>
              {ready && <p>{localPreview
                ? 'The local development server transcribes audio. AI suggests speakers from the transcript, then prescription fields after your review. ServeQ saves consent and discards audio and transcripts.'
                : 'ServeQ transcribes audio on Render. AI on Render suggests speakers from the transcript, then prescription fields after your review. ServeQ saves consent and discards audio and transcripts.'}</p>}
            </div>
            {ready ? <div className={practice ? undefined : "sq-fields"}>
              <label>Speech language<select value={locale} onChange={event => { setConsent(false); setLocale(event.target.value) }}>
                {languages.map(code => <option key={code} value={code}>{speechLanguages[code]}</option>)}
              </select></label>
              {!practice && <label>Consent conversation language<select value={language} onChange={event => { setConsent(false); setLanguage(event.target.value) }}>
                <option value="en">English</option><option value="hi">Hindi</option><option value="bn">Bengali</option><option value="other">Other</option>
              </select></label>}
            </div> : <div className={languages ? 'sq-warning' : 'sq-pack'} role="status">
              {languages ? <><p>Live transcription is unavailable. Try again or continue with notes.</p>
                <button onClick={() => { setLanguages(null); setRetry(value => value + 1) }}>Try again</button></> :
                <p>Checking transcription availability…</p>}
            </div>}
          </>)}
          <CheckRow value={identity} onChange={setIdentity}>{practice ? 'I’m testing with fictional details only.' : admin ? 'I confirmed the test patient and visit.' : 'I verified the patient’s name and a second identifier.'}</CheckRow>
          {recording && canRecord && ready && <CheckRow value={consent} onChange={setConsent}>Everyone is an adult and agreed to recording, transcription and AI processing {localPreview ? 'on the local development server' : 'on Render'}.</CheckRow>}
        </>}
        {['recording', 'paused'].includes(state) && <RecordingStatus state={state} recorder={recorder} progress={progress} started={started} />}
        {['connecting', 'pausing', 'transcribing', 'extracting'].includes(state) && <div className="sq-capture" role="status">
          <h3>{{ connecting: 'Starting a secure session…', pausing: 'Pausing the microphone…', transcribing: 'Finishing the transcript…', extracting: 'Preparing the prescription draft…' }[state]}</h3>
          <p>Keep this tab open and visible. Switching tabs discards this session.</p>
        </div>}
        {step === 'speakers' && !state && <Transcript turns={turns} onChange={setTurns} verified={verified} setVerified={setVerified}
          roleStatus={roleStatus} onManual={() => { recorder.current.cancelRoles(); setRoleStatus('manual') }} />}
        {step === 'edit' && <>
          {mode === 'manual' && <CheckRow value={identity} onChange={setIdentity}>{admin ? 'I confirmed the test patient and visit.' : 'I verified the patient’s name and a second identifier.'}</CheckRow>}
          <Review fields={fields} onChange={(key, value) => setFields({ ...fields, [key]: value })} turns={turns} draft={draft} manual={mode === 'manual'} admin={admin} onAccept={acceptSuggestion} />
        </>}
        {step === 'preview' && <>
          <div><h3>{admin ? 'Test prescription' : 'Final prescription'}</h3>
            <p>{clinic.name} · {doctor.name} · {doctor.doctorId}</p></div>
          <dl>{[...prescriptionFields, ['followUpDate', 'Follow-up date (IST)']].map(([key, title]) => fields[key] &&
            <div key={key}><dt>{title}</dt><dd>{fields[key]}</dd></div>)}</dl>
          {testOnly ? <p className="sq-warning">{practice ? 'Microphone test only. Finishing clears this draft without saving it.' : 'Preview only. Test drafts can only be approved on your own admin test visit.'}</p> :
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
            {recording && !admin && canRecord && ready && <button disabled={!identity} onClick={async () => {
              manual()
              try { await startScribe({ ...scope, previewOnly: false, consent: 'declined', language, locale }) }
              catch { setError('Microphone off. The declined decision could not be logged. Record it with the clinic.') }
            }}>Decline recording</button>}
            {recording ? canRecord && <button className="sq-primary" disabled={!identity || !consent || !ready} onClick={startRecording}><Mic />Start recording</button> :
              <button className="sq-primary" disabled={!identity || !notes.trim()} onClick={() => review(fromNotes(notes, patient))}>
                Create draft <ArrowRight /></button>}
          </>}
          {step === 'speakers' && !busy && <>
            <button className="sq-primary" disabled={roleStatus === 'pending' || !verified || turns.some(turn => !turn.role) || !turns.some(turn => turn.role === 'doctor' && turn.text.trim())}
              onClick={generate}>Generate draft <ArrowRight /></button></>}
          {step === 'edit' && <>
            {!live && <button onClick={() => {
              if (Object.values(fields).some(Boolean) && !window.confirm('Discard this draft and start again?')) return
              changeMode('notes')
            }}><ArrowLeft /> Start over</button>}
            <button className="sq-primary" disabled={!identity} onClick={preview}>Preview prescription <ArrowRight /></button>
          </>}
          {step === 'preview' && <>
            <button disabled={saving} onClick={() => { setError(''); setStep('edit') }}><ArrowLeft /> Edit</button>
            {testOnly ? <button className="sq-primary" onClick={practice ? requestClose : onClose}>Finish preview</button> :
              <button className="sq-primary" disabled={saving || !checks.approved || (!!fields.medications && !checks.medicationsConfirmed) || (!!fields.followUpDate && !checks.dateConfirmed)} onClick={approve}>
                <ShieldCheck />{saving ? 'Saving…' : admin ? 'Approve test prescription' : 'Approve and save'}</button>}
          </>}
        </div>
        <small><LockKeyhole size={13} />{live ? 'Switching tabs discards this session' : practice ? 'Microphone test · Audio and drafts aren’t saved.' : 'Only approved prescriptions enter the patient’s record.'}</small>
      </footer>
    </section>
  </div>, document.body)
}
