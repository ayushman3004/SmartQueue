import { useEffect, useState } from 'react'
import { getPrescriptions } from '../api/doctor.api'
import { useSocket } from '../context/SocketContext'

export const prescriptionFields = [
  ['symptoms', 'Symptoms and findings'], ['diagnosis', 'Diagnosis'],
  ['medications', 'Medications and instructions'], ['investigations', 'Investigations'],
  ['advice', 'Advice'], ['followUp', 'Follow-up'],
]

export function usePrescriptions(accountId, revision = 0) {
  const { socket } = useSocket()
  const [result, setResult] = useState(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!accountId || !socket) return
    const refresh = () => setAttempt(value => value + 1)
    socket.on('prescriptions:updated', refresh)
    socket.on('connect', refresh)
    return () => {
      socket.off('prescriptions:updated', refresh)
      socket.off('connect', refresh)
    }
  }, [accountId, socket])
  useEffect(() => {
    if (!accountId) return
    let active = true
    getPrescriptions().then(({ data }) => {
      if (active) setResult({ accountId, records: data.data.prescriptions })
    }).catch(() => {
      if (active) setResult({ accountId, records: [], error: 'Could not load prescriptions.' })
    })
    return () => { active = false }
  }, [accountId, revision, attempt])
  return accountId && result?.accountId === accountId ? { ...result, retry: () => { setResult(null); setAttempt(value => value + 1) } } : null
}

