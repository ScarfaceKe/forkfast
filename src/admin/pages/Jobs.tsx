import { Play, RotateCw, TriangleAlert, Workflow } from 'lucide-react'
import { useState } from 'react'

import type { JobDto, JobListResponse } from '../../shared/sales-api'
import { Badge, Button, Card, EmptyState, Notice, PageHeader, Skeleton, Stat, Table, Td, Th } from '../components/ui'
import { adminPost, relativeTime, type ApiResult } from '../lib/api'
import { useAdminQuery } from '../lib/use-api'

type Tab = 'failed' | 'queued' | 'running' | 'all'

const statusTone: Record<JobDto['status'], 'green' | 'amber' | 'red' | 'neutral' | 'blue'> = {
  queued: 'blue',
  running: 'amber',
  succeeded: 'green',
  failed: 'red',
  canceled: 'neutral',
}

export function JobMonitor({ canWrite }: { canWrite: boolean }) {
  const [tab, setTab] = useState<Tab>('failed')
  const path = `/api/admin/jobs${tab === 'all' ? '' : `?status=${tab}`}`
  const { data, error, loading, reload } = useAdminQuery<JobListResponse>(path)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [processing, setProcessing] = useState(false)
  const [processNotice, setProcessNotice] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const processNext = async () => {
    setProcessing(true)
    setActionError(null)
    setProcessNotice(null)
    const result = await adminPost<{ claimed: number; succeeded: number; failed: number }>('/api/admin/jobs/process', { limit: 1 })
    setProcessing(false)
    if (!result.ok) {
      setActionError(result.message)
      return
    }
    setProcessNotice(
      result.data.claimed
        ? `Ran ${result.data.claimed} due job: ${result.data.succeeded} succeeded, ${result.data.failed} failed. Run again for the next job.`
        : 'No due jobs are waiting.',
    )
    reload()
  }

  const retry = async (id: string) => {
    setBusyId(id)
    setActionError(null)
    const result: ApiResult<unknown> = await adminPost(`/api/admin/jobs/${id}/retry`)
    if (!result.ok) setActionError(result.message)
    setBusyId(null)
    reload()
  }

  const counts = data?.counts

  return (
    <div className="space-y-6">
      <PageHeader
        title="Jobs & Failures"
        description="Background work runs from durable database rows. On the live Worker a cron tick runs every minute. On the preview site, run the next due job here."
        badge={<Badge tone="green">Live infrastructure</Badge>}
        actions={
          <Button variant="secondary" onClick={() => void processNext()} loading={processing} disabled={!canWrite}>
            <Play className="size-3.5" aria-hidden /> Process next due job
          </Button>
        }
      />

      {processNotice && <Notice tone="info" title="Queue processed">{processNotice}</Notice>}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Queued" value={counts?.queued ?? 0} icon={Workflow} hint="Waiting for the next tick" />
        <Stat label="Running" value={counts?.running ?? 0} hint="Claimed with an expiring lease" />
        <Stat label="Failed" value={counts?.failed ?? 0} tone={counts?.failed ? 'warn' : 'neutral'} icon={TriangleAlert} hint="Retry after review" />
        <Stat label="Succeeded" value={counts?.succeeded ?? 0} hint="Completed jobs" />
      </div>

      {actionError && <Notice tone="error" title="Action failed">{actionError}</Notice>}

      <Card padded={false} title="Job history" description="Every attempt is stored with its error, so duplicates and failures can be investigated.">
        <div className="flex flex-wrap gap-2 border-b border-zinc-100 px-5 py-3">
          {(['failed', 'queued', 'running', 'all'] as Tab[]).map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => setTab(value)}
              className={`h-8 rounded-lg px-2.5 text-[12px] font-semibold capitalize ${
                tab === value ? 'bg-forest text-white' : 'border border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-50'
              }`}
            >
              {value}
            </button>
          ))}
        </div>

        {loading ? (
          <div className="p-5">
            <Skeleton rows={5} />
          </div>
        ) : error ? (
          <p className="px-5 py-8 text-center text-[13px] text-red-600">{error.message}</p>
        ) : !data?.jobs.length ? (
          <EmptyState
            icon={Workflow}
            title={tab === 'failed' ? 'No failed jobs' : 'Nothing in this view'}
            body={
              tab === 'failed'
                ? 'When a background job fails permanently it appears here with its error, attempt count and timestamps.'
                : 'Jobs appear here as soon as something is queued.'
            }
          />
        ) : (
          <Table
            head={
              <tr>
                <Th>Job</Th>
                <Th>Status</Th>
                <Th>Attempts</Th>
                <Th>Run at</Th>
                <Th>Error</Th>
                <Th />
              </tr>
            }
          >
            {data.jobs.map((job) => (
              <tr key={job.id}>
                <Td>
                  <p className="font-medium text-zinc-900">{job.type}</p>
                  <p className="font-mono text-[11px] text-zinc-400">{job.id}</p>
                </Td>
                <Td>
                  <Badge tone={statusTone[job.status]}>{job.status}</Badge>
                </Td>
                <Td className="tabular-nums">
                  {job.attempts}/{job.maxAttempts}
                </Td>
                <Td className="whitespace-nowrap text-zinc-500">{relativeTime(job.runAt)}</Td>
                <Td>
                  <p className="line-clamp-2 max-w-[280px] text-[12px] text-red-600" title={job.lastError ?? ''}>
                    {job.lastError ?? '—'}
                  </p>
                </Td>
                <Td className="text-right">
                  {(job.status === 'failed' || job.status === 'canceled') && (
                    <Button variant="secondary" loading={busyId === job.id} disabled={!canWrite} onClick={() => void retry(job.id)}>
                      <RotateCw className="size-3.5" aria-hidden /> Retry
                    </Button>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <Card title="How execution is triggered" description="This hosting surface has no Cloudflare Cron Triggers or Queues.">
        <ol className="list-decimal space-y-2 pl-5 text-[13px] leading-relaxed text-zinc-600">
          <li>
            A scheduler (or a person) sends <code className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[12px]">POST /api/internal/tick</code>{' '}
            with the shared <code className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[12px]">JOBS_TICK_SECRET</code>.
          </li>
          <li>Due jobs are claimed atomically with an expiring lease, so overlapping ticks never run the same job twice.</li>
          <li>A failed attempt is retried with exponential backoff until the attempt limit, then it stays visible here for review.</li>
        </ol>
        <p className="mt-3 text-[12px] text-zinc-500">
          The endpoint is disabled until the secret is configured, and every tick is recorded in the activity log.
        </p>
      </Card>
    </div>
  )
}
