import { FlaskConical, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'

import type { LeadDetail } from '../../shared/leads'
import {
  RESEARCH_JOB_STATUSES,
  progressLabel,
  type ResearchQueueResponse,
} from '../../shared/research'
import { Badge, Button, Card, Notice } from './ui'
import { adminPost, relativeTime } from '../lib/api'
import { useAdminQuery } from '../lib/use-api'

const jobTone = (status: string) =>
  status === 'failed' || status === 'rejected' ? 'red' : status === 'approved' ? 'green' : status === 'running' || status === 'queued' ? 'amber' : 'blue'

/** One lead's research state and the deliberate "start research" action. */
export function ResearchPanel({ lead, canWrite }: { lead: LeadDetail; canWrite: boolean }) {
  const query = useAdminQuery<ResearchQueueResponse>(`/api/admin/research?leadId=${lead.id}`)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const latest = query.data?.jobs[0]
  const active = latest && (latest.status === 'queued' || latest.status === 'running')

  const start = async () => {
    setBusy(true)
    setMessage(null)
    const result = await adminPost(`/api/admin/research/leads/${lead.id}`, {})
    setBusy(false)
    if (!result.ok) {
      setMessage(result.message)
      return
    }
    query.reload()
  }

  return (
    <Card
      title="AI research"
      description="Research runs as a background job, uses the recorded facts and the supplied public website, and produces a report that a person must review."
      action={
        canWrite ? (
          <Button onClick={() => void start()} loading={busy} disabled={Boolean(active)}>
            <FlaskConical className="size-3.5" aria-hidden /> {latest ? 'Request updated research' : 'Start research'}
          </Button>
        ) : undefined
      }
    >
      {message && (
        <Notice tone="warn" title="Research was not started">
          {message}
        </Notice>
      )}
      {query.loading ? (
        <p className="text-[13px] text-zinc-500">Loading research state…</p>
      ) : query.error ? (
        <p className="text-[13px] text-red-600">{query.error.message}</p>
      ) : !latest ? (
        <p className="text-[13px] leading-relaxed text-zinc-600">
          This lead has not been researched. Research is never started automatically; select Start research when you are ready.
        </p>
      ) : (
        <div className="space-y-2 text-[13px]">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={jobTone(latest.status) as 'green' | 'red' | 'amber' | 'blue'}>
              {RESEARCH_JOB_STATUSES.find((entry) => entry.value === latest.status)?.label ?? latest.status}
            </Badge>
            <span className="text-zinc-500">{relativeTime(latest.createdAt)}</span>
            {active && <span className="text-zinc-600">{progressLabel(latest.progressStage)}</span>}
          </div>
          {latest.error && <p className="text-[12.5px] text-red-600">{latest.error}</p>}
          <div className="flex flex-wrap items-center gap-3">
            <Link to={`/admin/research/${latest.id}`} className="inline-flex items-center gap-1 font-semibold text-forest hover:underline">
              {latest.reportId ? 'Open report' : 'View request'} <RefreshCw className="size-3" aria-hidden />
            </Link>
            <Link to="/admin/research" className="text-zinc-600 hover:underline">
              Research queue
            </Link>
          </div>
          {query.data && query.data.jobs.length > 1 && (
            <p className="text-[12px] text-zinc-500">{query.data.jobs.length} research requests on record; earlier reports stay in the history.</p>
          )}
          {query.data && <p className="text-[12px] text-zinc-500">{query.data.ai.note}</p>}
        </div>
      )}
    </Card>
  )
}
