import { useState } from 'react'
import { BarChart3, DollarSign, Inbox, Mail, MessageSquare, ShoppingBag, Users } from 'lucide-react'

import { Card, Notice, PageHeader, Skeleton, Stat, Table, Td, Th } from '../components/ui'
import { formatKes } from '../../shared/purchase'
import { useAdminQuery } from '../lib/use-api'

interface CommercialDashboard {
  filters: { from: string | null; to: string | null }
  customers: number
  packageCounts: Record<string, number>
  purchases: any[]
  subscriptions: any[]
  maintenanceSubscriptions: any[]
  quotations: any[]
  leads: { total: number; byCategory: { category: string; c: number }[]; byStatus: { status: string; c: number }[] }
  previews: { total: number; byStatus: { status: string; c: number }[]; opens: number }
  communication: {
    whatsapp: { messages: { direction: string; c: number }[]; conversations: number }
    email: { messages: { direction: string; c: number }[]; conversations: number }
  }
  orders: { total: number; byStatus: { status: string; c: number; total: number }[] }
  revenue: {
    gross: number; monthlySubscriptions: number; lifetimePurchases: number; maintenance: number
    pending: number; failed: number; estimatedOperatingCosts: number
  }
  retention: { activeSubscribers: number; upcomingRenewals: number }
}

export function CommercialPage() {
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const qs = new URLSearchParams()
  if (from) qs.set('from', from)
  if (to) qs.set('to', to)
  const path = `/api/admin/commercial/dashboard${qs.toString() ? `?${qs}` : ''}`
  const { data, error, loading } = useAdminQuery<CommercialDashboard>(path)

  if (loading) return <div className="space-y-6"><PageHeader title="Commercial" /><Skeleton rows={6} /></div>
  if (error || !data) return <div className="space-y-6"><PageHeader title="Commercial" /><Notice tone="error" title="Could not load commercial data">{error?.message ?? 'Unknown error.'}</Notice></div>

  const waIn = data.communication.whatsapp.messages.find((m) => m.direction === 'inbound')?.c ?? 0
  const waOut = data.communication.whatsapp.messages.find((m) => m.direction === 'outbound')?.c ?? 0
  const emIn = data.communication.email.messages.find((m) => m.direction === 'inbound')?.c ?? 0
  const emOut = data.communication.email.messages.find((m) => m.direction === 'outbound')?.c ?? 0

  return (
    <div className="space-y-6">
      <PageHeader title="Commercial performance" description="Real aggregates from platform records. Revenue is My Restaurant platform revenue only; restaurant order totals are shown separately." />
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-[12px] text-zinc-600">From<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="ml-2 rounded border border-zinc-300 px-2 py-1 text-[12px]" /></label>
        <label className="text-[12px] text-zinc-600">To<input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="ml-2 rounded border border-zinc-300 px-2 py-1 text-[12px]" /></label>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Leads" value={data.leads.total} hint={`${data.leads.byCategory.length} categories`} icon={Inbox} />
        <Stat label="Previews" value={data.previews.total} hint={`${data.previews.opens} opens`} icon={BarChart3} />
        <Stat label="Customers" value={data.customers} hint={`${data.packageCounts.monthly ?? 0} monthly · ${data.packageCounts.lifetime ?? 0} lifetime`} icon={Users} />
        <Stat label="Gross revenue" value={formatKes(data.revenue.gross)} hint="Verified platform revenue" icon={DollarSign} />
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Monthly subscriptions" value={formatKes(data.revenue.monthlySubscriptions)} hint={`${data.retention.activeSubscribers} active`} icon={DollarSign} />
        <Stat label="Lifetime purchases" value={formatKes(data.revenue.lifetimePurchases)} icon={DollarSign} />
        <Stat label="Maintenance revenue" value={formatKes(data.revenue.maintenance)} icon={DollarSign} />
        <Stat label="Pending revenue" value={formatKes(data.revenue.pending)} hint={`Failed: ${formatKes(data.revenue.failed)}`} icon={DollarSign} />
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="WhatsApp conversations" value={data.communication.whatsapp.conversations} hint={`${waOut} out · ${waIn} in`} icon={MessageSquare} />
        <Stat label="Email conversations" value={data.communication.email.conversations} hint={`${emOut} out · ${emIn} in`} icon={Mail} />
        <Stat label="Checkout starts" value={data.purchases.reduce((s: number, p: any) => s + (p.c ?? 0), 0)} hint="All purchase records" icon={ShoppingBag} />
        <Stat label="Restaurant orders" value={data.orders.total} hint="Restaurant activity, not platform revenue" icon={ShoppingBag} />
      </div>

      <Card title="Leads by category" description="Real counts from the leads table.">
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {data.leads.byCategory.map((c) => (
            <li key={c.category} className="flex items-center justify-between gap-2 rounded-lg border border-zinc-200 px-3 py-2 text-[13px]">
              <span className="truncate text-zinc-700">{c.category ?? 'unknown'}</span>
              <span className="font-semibold tabular-nums text-zinc-900">{c.c}</span>
            </li>
          ))}
        </ul>
      </Card>

      <Card title="Previews by status" description="Real counts from demo_previews.">
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {data.previews.byStatus.map((s) => (
            <li key={s.status} className="flex items-center justify-between gap-2 rounded-lg border border-zinc-200 px-3 py-2 text-[13px]">
              <span className="truncate text-zinc-700">{s.status}</span>
              <span className="font-semibold tabular-nums text-zinc-900">{s.c}</span>
            </li>
          ))}
        </ul>
      </Card>

      <Card title="Purchases by status and package" description="Verified payments only count as revenue.">
        <Table head={<tr><Th>Status</Th><Th>Package</Th><Th className="text-right">Count</Th><Th className="text-right">Total</Th></tr>}>
          {data.purchases.map((p: any, i: number) => (
            <tr key={i}>
              <Td>{p.status}</Td>
              <Td>{p.package_type}</Td>
              <Td className="text-right">{p.c}</Td>
              <Td className="text-right">{formatKes(p.total ?? 0)}</Td>
            </tr>
          ))}
        </Table>
      </Card>

      <Card title="Restaurant orders by status" description="Restaurant business activity — not My Restaurant revenue.">
        <Table head={<tr><Th>Status</Th><Th className="text-right">Count</Th><Th className="text-right">Total</Th></tr>}>
          {data.orders.byStatus.map((o: any, i: number) => (
            <tr key={i}>
              <Td>{o.status}</Td>
              <Td className="text-right">{o.c}</Td>
              <Td className="text-right">{formatKes(o.total ?? 0)}</Td>
            </tr>
          ))}
        </Table>
      </Card>

      <p className="text-[12px] text-zinc-500">Estimated operating costs are not tracked; reported as 0 rather than invented. Refunds are not separately tracked beyond failed/cancelled purchase statuses.</p>
    </div>
  )
}
