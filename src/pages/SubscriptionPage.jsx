import { useEffect, useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { useNavigate } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { useSessionFeedback } from '../modules/notification/useNotificationFeedback'
import { useSeo } from '../utils/useSeo'
import { getMyBusinesses } from '../api/business.api'
import BusinessSubscriptionPlans from '../components/BusinessSubscriptionPlans'
import BusinessSetupProgress from '../components/BusinessSetupProgress'
import { hasActiveSubscription } from '../utils/subscription'
import { getSubscriptionInvoices } from '../api/invoice.api'
import InvoiceDownload from '../components/InvoiceDownload'

export default function SubscriptionPage() {
  const feedback = useSessionFeedback()
  const navigate = useNavigate()
  const { user } = useAuth()
  const [invoices, setInvoices] = useState(null)
  const [invoiceError, setInvoiceError] = useState(false)
  useEffect(() => {
    if (!['owner', 'admin'].includes(user?.role)) return
    let active = true
    getSubscriptionInvoices().then(({ data }) => { if (active) setInvoices(data.data.invoices) }).catch(() => { if (active) setInvoiceError(true) })
    return () => { active = false }
  }, [user?.role])
  useEffect(() => {
    if (user?.role !== 'admin' && !user?.isEmailVerified && user?.authProvider !== 'google') navigate('/business/onboarding', { replace: true })
  }, [user, navigate])
  useSeo({ title: 'My Subscription', description: 'Manage your serveQ business plan and subscription.', robots: 'noindex, nofollow' })
  const continueToBusiness = async (result) => {
    try {
      const { data } = await getMyBusinesses()
      const businesses = data.data?.businesses || []
      const preferred = result?.businessId && businesses.find(business => business._id === result.businessId)
      if (preferred) {
        navigate(preferred.onboarding?.status === 'COMPLETED' ? `/business/${preferred._id}` : `/business/onboarding/${preferred._id}`)
        return
      }
      const completed = businesses.find((business) => business.onboarding?.status === 'COMPLETED')
      const draft = businesses.find((business) => business.onboarding?.status === 'IN_PROGRESS')
      navigate(completed ? `/business/${completed._id}` : draft ? `/business/onboarding/${draft._id}` : '/business/onboarding')
    } catch { navigate('/hub/dashboard') }
  }
  return <div className="business-page business-pricing min-h-screen app-background-glow">
    <header className="business-page-header"><button type="button" onClick={() => navigate('/hub/dashboard')} className="inline-flex items-center gap-2 text-sm"><ArrowLeft size={16} />Business home</button><img src="/serveq-logo.png" alt="serveQ" className="h-7 w-auto" /><button type="button" onClick={() => navigate('/support')} className="text-sm">Support</button></header>
    <main className="max-w-5xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-12 space-y-8">
      <BusinessSetupProgress current={2} />
      <div className="business-pricing-intro space-y-3"><p className="business-eyebrow">YOUR BUSINESS, AT ITS BEST</p><h1 className="text-3xl sm:text-4xl">A little less waiting.<br />More room to grow.</h1><p className="text-sm text-zinc-600">Choose your plan, complete payment, then continue setting up your venue.</p></div>
      <BusinessSubscriptionPlans onSuccess={async (result) => { feedback.success('Subscription activated.'); await continueToBusiness(result) }} />
      <section className="rounded-2xl border border-zinc-200 bg-white p-5" aria-labelledby="subscription-invoices-heading">
        <h2 id="subscription-invoices-heading" className="text-lg font-bold text-zinc-900">Subscription invoices</h2>
        {invoiceError ? <p className="mt-3 text-sm text-red-700">Could not load invoices. Refresh to try again.</p> : invoices === null ? <p className="mt-3 text-sm text-zinc-600">Loading invoices…</p> : invoices.length === 0 ? <p className="mt-3 text-sm text-zinc-600">New subscription invoices will appear here.</p> : <ul className="mt-3 divide-y divide-zinc-100">{invoices.map(invoice => <li key={invoice._id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"><span>{invoice.plan} · ₹{(invoice.amount / 100).toFixed(2)} · {new Date(invoice.activatedAt).toLocaleDateString('en-IN')}</span><InvoiceDownload kind={invoice.kind} id={invoice._id} /></li>)}</ul>}
      </section>
      {hasActiveSubscription(user?.subscription) && <button type="button" onClick={continueToBusiness} className="text-sm font-semibold underline">Continue to my business</button>}
    </main>
  </div>
}
