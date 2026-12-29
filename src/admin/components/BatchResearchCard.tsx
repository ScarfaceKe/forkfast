import { Ban, Layers, Pause, Play, Save, ShieldAlert } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import {
  BATCH_STATUSES,
  type BatchResearchPreview,
  type BatchResearchSettings,
} from '../../shared/research'
import { Badge, Button, Notice, Table, Td, Th } from './ui'
import { adminPost, adminPut, relativeTime } from '../lib/api'
import { useAdminQuery } from '../lib/use-api'

type Form = Pick<BatchResearchSettings, 'enabled' | 'maxLeadsPerBatch' | 'maxRunsPerDay' | 'maxCostMicrosPerDay' | 'allowPaidRuns'>

const toForm = (settings: BatchResearchSettings): Form => ({
  enabled: settings.enabled,
  maxLeadsPerBatch: settings.maxLeadsPerBatch,
  maxRunsPerDay: settings.maxRunsPerDay,
  maxCostMicrosPerDay: settings.maxCostMicrosPerDay,
  allowPaidRuns: settings.allowPaidRuns,
})

const batchTone = (status: string) => (BATCH_STATUSES.find((entry) => entry.value === status)?.tone ?? 'neutral') as
  | 'green'
  | 'amber'
  | 'red'
  | 'neutral'

/**
 * Optional batch research. Off by default, bounded, pausable and never a send
 * path. The card shows the expected number of leads before anything starts.
 */
export function BatchResearchCard({ canWrite }: { canWrite: boolean }) {
  const preview = useAdminQuery<BatchResearchPreview>('/api/admin/research/batch')
  const [form, setForm] = useState<Form | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const settings = preview.data?.settings
  // Re-sync whenever the server's saved settings change (first load, a save, or
  // another administrator's change). Keeping the old local form after a save
  // would leave the Start button disabled against the server's real state.
  const syncedAt = useRef<string | null | undefined>(undefined)
  useEffect(() => {
    if (!settings) return
    if (syncedAt.current === settings.updatedAt) return
    syncedAt.current = settings.updatedAt
    setForm(toForm(settings))
  }, [settings])

  const current = form ?? (settings ? toForm(settings) : null)

  const post = async (label: string, path: string, body?: unknown) => {
    setBusy(label)
    setMessage(null)
    const result = label === 'save' ? await adminPut(path, body) : await adminPost(path, body)
    setBusy(null)
    if (!result.ok) {
      setMessage(result.message)
      return false
    }
    preview.reload()
    return true
  }

  return (
    <div className="rounded-2xl border border-zinc-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-zinc-100 px-5 py-4">
        <div>
          <h2 className="flex items-center gap-2 text-[15px] font-semibold text-zinc-900">
            <Layers className="size-4 text-zinc-500" aria-hidden /> Batch research (optional)
          </h2>
          <p className="mt-1 max-w-2xl text-[12.5px] leading-relaxed text-zinc-500">
            Disabled by default. When enabled, a batch queues one research request per scheduler tick, only for leads that have never been
            researched. It never sends anything and never starts on its own.
          </p>
        </div>
        <Badge tone={settings?.enabled ? 'amber' : 'neutral'}>{settings?.enabled ? 'Enabled' : 'Disabled'}</Badge>
      </div>

      {message && (
        <div className="px-5 pt-4">
          <Notice tone="warn" title="Nothing was changed">
            {message}
          </Notice>
        </div>
      )}

      {preview.loading && !preview.data ? (
        <p className="px-5 py-4 text-[13px] text-zinc-500">Loading batch settings…</p>
      ) : preview.error ? (
        <p className="px-5 py-4 text-[13px] text-red-600">{preview.error.message}</p>
      ) : preview.data && current ? (
        <div className="space-y-4 px-5 py-4">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <div className="rounded-xl bg-zinc-50 p-3">
              <p className="text-[11px] font-medium tracking-wide text-zinc-500 uppercase">Expected leads now</p>
              <p className="mt-1 text-xl font-semibold tabular-nums text-zinc-900">{preview.data.expectedLeads}</p>
              <p className="text-[11.5px] text-zinc-500">
                of {preview.data.eligibleTotal} unresearched · cap {current.maxLeadsPerBatch} per batch
              </p>
            </div>
            <div className="rounded-xl bg-zinc-50 p-3">
              <p className="text-[11px] font-medium tracking-wide text-zinc-500 uppercase">Runs today</p>
              <p className="mt-1 text-xl font-semibold tabular-nums text-zinc-900">
                {preview.data.limits.runsToday}/{preview.data.limits.maxRunsPerDay}
              </p>
              <p className="text-[11.5px] text-zinc-500">Resets at 00:00 UTC</p>
            </div>
            <div className="rounded-xl bg-zinc-50 p-3">
              <p className="text-[11px] font-medium tracking-wide text-zinc-500 uppercase">Engine</p>
              <p className="mt-1 text-[13px] font-semibold text-zinc-900">
                {preview.data.engine.provider === 'openai' ? `Free AI router (${preview.data.engine.model ?? 'Gemini/Groq'})` : 'Rules engine'}
              </p>
              <p className="text-[11.5px] text-zinc-500">
                {preview.data.limits.estimatedCostMicrosPerRun === 0
                  ? 'No external AI · $0 per run'
                  : `≈ $${(preview.data.limits.estimatedCostMicrosPerRun / 1_000_000).toFixed(2)} per run before tokens`}
              </p>
            </div>
            <div className="rounded-xl bg-zinc-50 p-3">
              <p className="text-[11px] font-medium tracking-wide text-zinc-500 uppercase">AI cost today</p>
              <p className="mt-1 text-xl font-semibold tabular-nums text-zinc-900">
                ${(preview.data.limits.estimatedCostMicrosToday / 1_000_000).toFixed(4)}
              </p>
              <p className="text-[11.5px] text-zinc-500">
                {preview.data.limits.maxCostMicrosPerDay === 0
                  ? 'No daily cost cap set'
                  : `Cap $${(preview.data.limits.maxCostMicrosPerDay / 1_000_000).toFixed(4)}`}
              </p>
            </div>
          </div>

          {preview.data.blocked && (
            <Notice tone={preview.data.blocked.code === 'batch_active' ? 'info' : 'warn'} title="A batch cannot start yet">
              {preview.data.blocked.message}
            </Notice>
          )}

          {current.enabled && preview.data.eligibleLeads.length > 0 && (
            <div>
              <p className="text-[11px] font-semibold tracking-wide text-zinc-500 uppercase">Leads that would be included</p>
              <ul className="mt-1.5 flex flex-wrap gap-1.5">
                {preview.data.eligibleLeads.map((lead) => (
                  <li key={lead.id} className="rounded-full bg-zinc-100 px-2.5 py-1 text-[11.5px] text-zinc-700">
                    {lead.businessName || 'Untitled lead'}
                    {lead.category ? <span className="text-zinc-400"> · {lead.category.replace(/_/g, ' ')}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {canWrite ? (
            <div className="flex flex-wrap items-end gap-3 border-t border-zinc-100 pt-3">
              <label className="flex items-center gap-2 text-[12.5px] font-medium text-zinc-700">
                <input
                  type="checkbox"
                  checked={current.enabled}
                  onChange={(event) => setForm({ ...current, enabled: event.target.checked })}
                  aria-label="Enable batch research"
                  className="size-4 rounded border-zinc-300"
                />
                Enable batch research
              </label>
              <label className="text-[12px] text-zinc-600">
                Leads per batch
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={current.maxLeadsPerBatch}
                  onChange={(event) => setForm({ ...current, maxLeadsPerBatch: Number(event.target.value) })}
                  aria-label="Leads per batch"
                  className="ml-2 h-8 w-20 rounded-lg border border-zinc-300 px-2 text-[12.5px]"
                />
              </label>
              <label className="text-[12px] text-zinc-600">
                Runs per day
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={current.maxRunsPerDay}
                  onChange={(event) => setForm({ ...current, maxRunsPerDay: Number(event.target.value) })}
                  aria-label="Runs per day"
                  className="ml-2 h-8 w-20 rounded-lg border border-zinc-300 px-2 text-[12.5px]"
                />
              </label>
              <label className="text-[12px] text-zinc-600">
                Daily cost cap (USD)
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={current.maxCostMicrosPerDay / 1_000_000}
                  onChange={(event) => setForm({ ...current, maxCostMicrosPerDay: Math.round(Number(event.target.value) * 1_000_000) })}
                  aria-label="Daily AI cost cap in US dollars"
                  className="ml-2 h-8 w-24 rounded-lg border border-zinc-300 px-2 text-[12.5px]"
                />
              </label>
              <label className="flex items-center gap-2 text-[12.5px] font-medium text-zinc-700">
                <input
                  type="checkbox"
                  checked={current.allowPaidRuns}
                  onChange={(event) => setForm({ ...current, allowPaidRuns: event.target.checked })}
                  aria-label="Allow paid AI runs in batches"
                  className="size-4 rounded border-zinc-300"
                />
                Allow paid AI runs
              </label>
              <Button variant="secondary" loading={busy === 'save'} onClick={() => void post('save', '/api/admin/research/batch/settings', current)}>
                <Save className="size-3.5" aria-hidden /> Save settings
              </Button>
              <Button
                loading={busy === 'start'}
                disabled={!preview.data.canStart || !current.enabled || !settings?.enabled}
                onClick={() => void post('start', '/api/admin/research/batch/start', { maxLeads: current.maxLeadsPerBatch })}
              >
                <Play className="size-3.5" aria-hidden /> Start batch of {preview.data.expectedLeads}
              </Button>
            </div>
          ) : (
            <p className="border-t border-zinc-100 pt-3 text-[12px] text-zinc-500">
              Read-only account. An administrator with write access must enable batch research.
            </p>
          )}

          {preview.data.activeBatch && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={batchTone(preview.data.activeBatch.status)}>
                    {BATCH_STATUSES.find((entry) => entry.value === preview.data!.activeBatch!.status)?.label ?? preview.data.activeBatch.status}
                  </Badge>
                  <span className="text-[12.5px] text-zinc-700">
                    {preview.data.activeBatch.counts.started} queued · {preview.data.activeBatch.counts.pending} pending ·{' '}
                    {preview.data.activeBatch.counts.skipped} skipped
                  </span>
                  <span className="text-[11.5px] text-zinc-500">started {relativeTime(preview.data.activeBatch.createdAt)}</span>
                </div>
                {canWrite && (
                  <div className="flex flex-wrap gap-2">
                    {preview.data.activeBatch.status === 'running' && (
                      <Button
                        variant="secondary"
                        loading={busy === 'pause'}
                        onClick={() => void post('pause', `/api/admin/research/batch/${preview.data!.activeBatch!.id}/pause`)}
                      >
                        <Pause className="size-3.5" aria-hidden /> Pause
                      </Button>
                    )}
                    {preview.data.activeBatch.status === 'paused' && (
                      <Button
                        variant="secondary"
                        loading={busy === 'resume'}
                        onClick={() => void post('resume', `/api/admin/research/batch/${preview.data!.activeBatch!.id}/resume`)}
                      >
                        <Play className="size-3.5" aria-hidden /> Resume
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      loading={busy === 'cancel'}
                      onClick={() => void post('cancel', `/api/admin/research/batch/${preview.data!.activeBatch!.id}/cancel`)}
                    >
                      <Ban className="size-3.5" aria-hidden /> Cancel batch
                    </Button>
                  </div>
                )}
              </div>
              {preview.data.activeBatch.note && <p className="mt-1.5 text-[12px] text-zinc-600">{preview.data.activeBatch.note}</p>}
              <div className="mt-2 max-h-52 overflow-y-auto">
                <Table
                  head={
                    <tr>
                      <Th>Lead</Th>
                      <Th>State</Th>
                      <Th>Note</Th>
                    </tr>
                  }
                >
                  {preview.data.activeBatch.items.slice(0, 25).map((item) => (
                    <tr key={item.id}>
                      <Td className="text-zinc-800">{item.businessName || 'Untitled lead'}</Td>
                      <Td>
                        <Badge tone={item.status === 'started' ? 'green' : item.status === 'skipped' ? 'amber' : item.status === 'cancelled' ? 'red' : 'neutral'}>
                          {item.status}
                        </Badge>
                      </Td>
                      <Td className="text-[12px] text-zinc-500">{item.note ?? '—'}</Td>
                    </tr>
                  ))}
                </Table>
              </div>
            </div>
          )}

          <div className="flex items-start gap-2 text-[11.5px] leading-relaxed text-zinc-500">
            <ShieldAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <p>
              A batch only queues research requests; the scheduler still executes them, every report still needs human approval, and no message is
              ever sent. It skips any lead that already has a research request, and it pauses itself at the daily limit or cost cap.
            </p>
          </div>

          {preview.data.recentBatches.length > 0 && (
            <Table
              head={
                <tr>
                  <Th>Batch</Th>
                  <Th>Status</Th>
                  <Th>Leads</Th>
                  <Th>Started</Th>
                </tr>
              }
            >
              {preview.data.recentBatches.map((batch) => (
                <tr key={batch.id}>
                  <Td className="font-mono text-[11.5px] text-zinc-600">{batch.id.slice(0, 8)}</Td>
                  <Td>
                    <Badge tone={batchTone(batch.status)}>{BATCH_STATUSES.find((entry) => entry.value === batch.status)?.label ?? batch.status}</Badge>
                  </Td>
                  <Td className="text-zinc-600">
                    {batch.counts.started} queued · {batch.counts.pending} pending · {batch.counts.skipped} skipped
                  </Td>
                  <Td className="whitespace-nowrap text-zinc-500">{relativeTime(batch.createdAt)}</Td>
                </tr>
              ))}
            </Table>
          )}
        </div>
      ) : null}
    </div>
  )
}
