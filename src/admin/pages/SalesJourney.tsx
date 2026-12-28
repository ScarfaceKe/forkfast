import { useMemo, useState } from 'react'
import { Search, TriangleAlert } from 'lucide-react'

import { Card, Notice, PageHeader, Skeleton, Stat } from '../components/ui'
import { useAdminQuery } from '../lib/use-api'

interface ProgressItem {
  leadId: string
  businessName: string
  category: string | null
  source: string | null
  contact: string | null
  submittedAt: string
  currentStage: number
  currentStageLabel: string
  percentage: number
  status: string
  blocker: string | null
  nextAction: string
  stalledClass: string | null
  lastActivityAt: string | null
  channels: { whatsapp: string; email: string }
  previewStatus: string | null
  purchaseStatus: string | null
  websiteStatus: string | null
}

export function SalesJourneyPage() {
  const { data, error, loading } = useAdminQuery<{ items: ProgressItem[] }>('/api/admin/leads/progress?limit=200')
  const [q, setQ] = useState('')
  const [stageFilter, setStageFilter] = useState('')

  const items = data?.items ?? []
  const filtered = useMemo(() => items.filter((it) => {
    if (q && !it.businessName.toLowerCase().includes(q.toLowerCase())) return false
    if (stageFilter && String(it.currentStage) !== stageFilter) return false
    return true
  }), [items, q, stageFilter])

  const summary = useMemo(() => ({
    total: items.length,
    processing: items.filter((i) => i.status === 'in_progress').length,
    previews: items.filter((i) => (i.previewStatus ?? '') !== '').length,
    opened: items.filter((i) => i.currentStage >= 8).length,
    responded: items.filter((i) => i.currentStage >= 10).length,
    interested: items.filter((i) => i.currentStage >= 11).length,
    checkout: items.filter((i) => i.currentStage >= 13).length,
    paid: items.filter((i) => i.currentStage >= 15).length,
    launched: items.filter((i) => i.currentStage >= 20).length,
    attention: items.filter((i) => i.stalledClass !== null || i.status === 'failed').length,
  }), [items])

  if (loading) return <div className="space-y-6"><PageHeader title="Sales journey" /><Skeleton rows={6} /></div>
  if (error || !data) return <div className="space-y-6"><PageHeader title="Sales journey" /><Notice tone="error" title="Could not load progress">{error?.message ?? 'Unknown error.'}</Notice></div>

  return (
    <div className="space-y-6">
      <PageHeader title="Sales journey tracker" description="Real progress derived from backend events. Each bar reflects verified milestones only." />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Total leads" value={summary.total} icon={Search} />
        <Stat label="Processing" value={summary.processing} icon={Search} />
        <Stat label="Previews generated" value={summary.previews} icon={Search} />
        <Stat label="Previews opened" value={summary.opened} icon={Search} />
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Responded" value={summary.responded} icon={Search} />
        <Stat label="Interested" value={summary.interested} icon={Search} />
        <Stat label="Checkout started" value={summary.checkout} icon={Search} />
        <Stat label="Verified payments" value={summary.paid} icon={Search} />
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Websites launched" value={summary.launched} icon={Search} />
        <Stat label="Needs attention" value={summary.attention} tone={summary.attention ? 'warn' : 'neutral'} icon={TriangleAlert} />
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search business name" className="rounded border border-zinc-300 px-3 py-1.5 text-[13px]" />
        <select value={stageFilter} onChange={(e) => setStageFilter(e.target.value)} className="rounded border border-zinc-300 px-3 py-1.5 text-[13px]">
          <option value="">All stages</option>
          {Array.from({ length: 20 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>Stage {n}</option>)}
        </select>
      </div>

      <div className="space-y-4">
        {filtered.map((it) => (
          <Card key={it.leadId} title={it.businessName} description={`${it.category ?? 'unknown'} · ${it.source ?? 'no source'} · submitted ${new Date(it.submittedAt).toLocaleDateString()}`}>
            <div className="space-y-3">
              <div className="flex items-center justify-between text-[12px]">
                <span className="font-medium text-zinc-700">{it.currentStage}. {it.currentStageLabel}</span>
                <span className="tabular-nums text-zinc-500">{it.percentage}%</span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-200">
                <div className="h-full rounded-full bg-blue-500 transition-all" style={{ width: `${it.percentage}%` }} />
              </div>
              <div className="grid gap-2 sm:grid-cols-2 text-[12px] text-zinc-600">
                <div><span className="font-medium">Status:</span> {it.status}</div>
                <div><span className="font-medium">Next action:</span> {it.nextAction}</div>
                <div><span className="font-medium">WhatsApp:</span> {it.channels.whatsapp}</div>
                <div><span className="font-medium">Email:</span> {it.channels.email}</div>
                <div><span className="font-medium">Preview:</span> {it.previewStatus ?? 'none'}</div>
                <div><span className="font-medium">Purchase:</span> {it.purchaseStatus ?? 'none'}</div>
                <div><span className="font-medium">Website:</span> {it.websiteStatus ?? 'none'}</div>
                <div><span className="font-medium">Last activity:</span> {it.lastActivityAt ? new Date(it.lastActivityAt).toLocaleString() : '—'}</div>
              </div>
              {it.blocker && <div className="rounded bg-amber-50 px-3 py-2 text-[12px] text-amber-800">{it.blocker}</div>}
              {it.stalledClass && <div className="rounded bg-red-50 px-3 py-2 text-[12px] text-red-800">Stalled: {it.stalledClass}</div>}
            </div>
          </Card>
        ))}
        {filtered.length === 0 && <p className="text-[13px] text-zinc-500">No leads match.</p>}
      </div>
    </div>
  )
}
