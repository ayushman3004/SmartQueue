import { History } from 'lucide-react'
import { prescriptionFields } from '../../hooks/usePrescriptions'

const issued = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' })
const due = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'UTC' })

// Reuse the doctor's authorized records. Never use name, phone or queue position for matching.
export default function PreviousPrescriptions({ visit, records }) {
  const history = records?.filter(record =>
    record.patient === visit.patient._id && record.doctor === visit.accountId &&
    record.business === visit.clinic._id && record.booking !== visit.booking)
  if (!history?.length) return null
  return <details className="sq-history">
    <summary><History size={16} aria-hidden="true" /> Previous prescriptions ({history.length})</summary>
    <p>Your prescriptions for {visit.patient.name} at this clinic. These entries are read-only.</p>
    {history.map(record => <details key={record._id}>
      <summary>{issued.format(new Date(record.createdAt))} · Visit #{record.booking.slice(-8)}
        {record.followUpDate && <span>Follow-up {due.format(new Date(record.followUpDate))}</span>}
      </summary>
      <dl>{prescriptionFields.map(([key, title]) => record[key] &&
        <div key={key}><dt>{title}</dt><dd>{record[key]}</dd></div>)}</dl>
    </details>)}
  </details>
}
