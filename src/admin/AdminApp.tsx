import { useEffect, useState } from 'react'
import { Route, Routes } from 'react-router'

import type { SessionResponse } from '../shared/sales-api'
import { AdminLayout } from './AdminLayout'
import { AdminSplash, SignInScreen, UnavailableScreen } from './Gate'
import { adminGet } from './lib/api'
import { ActivityLog } from './pages/Activity'
import { EmailPage } from './pages/Email'
import { WhatsAppPage } from './pages/WhatsApp'
import { DemoStudioPage } from './pages/DemoStudio'
import { PricingPage } from './pages/Pricing'
import { JobMonitor } from './pages/Jobs'
import { AdminOverview } from './pages/Overview'
import { AdminSettings } from './pages/Settings'
import { ComingSoon } from './pages/ComingSoon'
import { LeadDetailPage } from './pages/LeadDetail'
import { LeadFormPage } from './pages/LeadForm'
import { ScreenshotIntakePage } from './pages/LeadIntake'
import { LeadIntelligencePage } from './components/LeadIntelligence'
import { LeadsPage } from './pages/Leads'
import { AdminNotFound } from './pages/AdminNotFound'
import { ResearchPage } from './pages/Research'
import { ResearchReportPage } from './pages/ResearchReport'
import { IntelligencePage } from './pages/Intelligence'
import { AiProvidersPage } from './pages/AiProviders'
import { Customers } from './pages/Customers'
import { CommercialPage } from './pages/Commercial'
import { SalesJourneyPage } from './pages/SalesJourney'
import { SystemHealthPage } from './pages/SystemHealth'

type SessionState =
  | { status: 'loading' }
  | { status: 'ready'; session: SessionResponse }
  | { status: 'anonymous' }
  | { status: 'unavailable'; message: string }

export function AdminApp() {
  const [state, setState] = useState<SessionState>({ status: 'loading' })

  useEffect(() => {
    let active = true
    adminGet<SessionResponse>('/api/admin/me').then((result) => {
      if (!active) return
      if (result.ok) return setState({ status: 'ready', session: result.data })
      if (result.status === 401) return setState({ status: 'anonymous' })
      setState({ status: 'unavailable', message: result.message })
    })
    return () => {
      active = false
    }
  }, [])

  if (state.status === 'loading') return <AdminSplash />
  if (state.status === 'anonymous') return <SignInScreen />
  if (state.status === 'unavailable') return <UnavailableScreen message={state.message} />

  return (
    <AdminLayout session={state.session}>
      <Routes>
        <Route path="/admin" element={<AdminOverview />} />
        <Route path="/admin/leads" element={<LeadsPage />} />
        <Route path="/admin/leads/new" element={<LeadFormPage canWrite={state.session.canWrite} />} />
        <Route path="/admin/leads/:id" element={<LeadDetailPage canWrite={state.session.canWrite} />} />
        <Route path="/admin/leads/:id/edit" element={<LeadFormPage canWrite={state.session.canWrite} />} />
        <Route path="/admin/leads/:id/intelligence" element={<LeadIntelligencePage canWrite={state.session.canWrite} />} />
        <Route path="/admin/screenshot-intake" element={<ScreenshotIntakePage canWrite={state.session.canWrite} />} />
        <Route path="/admin/intelligence" element={<IntelligencePage canWrite={state.session.canWrite} />} />
        <Route path="/admin/ai" element={<AiProvidersPage canWrite={state.session.canWrite} />} />
        <Route path="/admin/research" element={<ResearchPage canWrite={state.session.canWrite} />} />
        <Route path="/admin/research/:jobId" element={<ResearchReportPage canWrite={state.session.canWrite} />} />
        <Route path="/admin/email" element={<EmailPage canWrite={state.session.canWrite} />} />
        <Route path="/admin/whatsapp" element={<WhatsAppPage canWrite={state.session.canWrite} />} />
        <Route path="/admin/demo" element={<DemoStudioPage canWrite={state.session.canWrite} />} />
        <Route path="/admin/pricing" element={<PricingPage canWrite={state.session.canWrite} />} />
        <Route path="/admin/customers" element={<Customers />} />
        <Route path="/admin/commercial" element={<CommercialPage />} />
        <Route path="/admin/sales-journey" element={<SalesJourneyPage />} />
        <Route path="/admin/conversations" element={<EmailPage canWrite={state.session.canWrite} />} />
        <Route path="/admin/follow-ups" element={<EmailPage canWrite={state.session.canWrite} />} />
        <Route
          path="/admin/demo-studio"
          element={
            <ComingSoon
              title="Demo Studio"
              stage={7}
              description="A restaurant-specific demo on its own link, isolated from real ordering."
              planned={['Demo at /demo/restaurant-name with no real orders or payments', 'Call to action: “I want this website for my restaurant”', 'The protected burger design is never modified by a demo']}
            />
          }
        />
        <Route
          path="/admin/restaurants"
          element={
            <ComingSoon
              title="Restaurants"
              stage={7}
              description="Restaurant tenants, their branding and domains."
              planned={['Tenant rows keyed by restaurant id resolved on the server', 'Branding, logo, photos and menu per tenant', 'Custom domains and demo hosts mapped explicitly']}
            />
          }
        />
        <Route
          path="/admin/quotations"
          element={
            <ComingSoon
              title="Quotations"
              stage={8}
              description="Packages and quotations, priced in Kenyan Shillings and stored in minor units."
              planned={['Package definitions', 'Quotation lines with integer minor units', 'Approval before anything is sent']}
            />
          }
        />
        <Route
          path="/admin/orders"
          element={
            <ComingSoon
              title="Orders"
              stage={8}
              description="Orders for restaurant tenants, separate from the public demo storefront."
              planned={['Order and order-line records per tenant', 'Server-side pricing remains authoritative', 'No payment is taken in this stage']}
            />
          }
        />
        <Route
          path="/admin/payments"
          element={
            <ComingSoon
              title="Payments"
              stage={8}
              description="Payments and subscriptions for the restaurant websites we sell."
              planned={['M-Pesa/Daraja callbacks with idempotent processing', 'Payment records in integer minor units', 'Reconciliation and failure monitoring']}
            />
          }
        />
        <Route path="/admin/activity" element={<ActivityLog session={state.session} />} />
        <Route path="/admin/jobs" element={<JobMonitor canWrite={state.session.canWrite} />} />
        <Route path="/admin/system" element={<SystemHealthPage canWrite={state.session.canWrite} />} />
        <Route path="/admin/settings" element={<AdminSettings session={state.session} />} />
        <Route path="*" element={<AdminNotFound />} />
      </Routes>
    </AdminLayout>
  )
}
