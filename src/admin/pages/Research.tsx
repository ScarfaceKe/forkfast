import { ArrowRight, FlaskConical, Inbox, RefreshCw, TriangleAlert } from 'lucide-react'
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router'

import { RESEARCH_JOB_STATUSES, progressLabel, type ResearchQueueResponse } from '../../shared/research'
import { BatchResearchCard } from '../components/BatchResearchCard'
import { Badge, Card, EmptyState, Notice, PageHeader, Skeleton, Stat, Table, Td, Th } from '../components/ui'
import { adminPost, formatDateTime, relativeTime } from '../lib/api'
import { useAdminQuery } from '../lib/use-api'

const jobTone = (status: string) =>
  status === 'failed' || status === 'rejected'
    ? 'red'
    : status === 'approved'
      ? 'green'
      : status === 'running' || status === 'queued'
        ? 'amber'
        : 'blue'

export function ResearchPage({ canWrite }: { canWrite: boolean }) {
  const [params, setParams] = useSearchParams()
  const [busyLead, setBusyLead] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const queue = useAdminQuery<ResearchQueueResponse>('/api/admin/research')
  const status = params.get('status') ?? ''

  const start = async (leadId: string) => {
    setBusyLead(leadId)
    setMessage(null)
    const result = await adminPost(`/api/admin/research/leads/${leadId}`, {})
    setBusyLead(null)
    if (!result.ok) {
      setMessage(result.message)
      return
    }
    queue.reload()
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="AI research"
        description="Research one lead at a time, review the evidence, and approve what the sales team may rely on. Nothing is researched automatically and nothing is sent."
        badge={<Badge tone="green">Stage 4</Badge>}
      />

      {queue.data && (
        <Notice tone={queue.data.ai.configured ? 'info' : 'warn'} title={queue.data.ai.configured ? 'Research engine ready' : 'AI provider not configured'}>
          {queue.data.ai.note}{' '}
          {queue.data.ai.engine === 'rules'
            ? 'No external AI is called and no AI cost is incurred.'
            : `Engine: ${queue.data.ai.engine}${queue.data.ai.model ? ` · ${queue.data.ai.model}` : ''}.`}
        </Notice>
      )}

      {message && (
        <Notice tone="warn" title="Research was not started">
          {message}
        </Notice>
      )}

      {queue.loading ? (
        <Skeleton rows={4} />
      ) : queue.error ? (
        <Notice tone="error" title="Could not load the research queue">
          {queue.error.message}
        </Notice>
      ) : queue.data ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Stat label="Awaiting research" value={queue.data.stats.awaiting} hint="Leads with no research request yet" icon={Inbox} />
            <Stat label="In progress" value={queue.data.stats.inProgress} hint="Queued or working" icon={RefreshCw} />
            <Stat label="Awaiting review" value={queue.data.stats.awaitingReview} hint="Completed reports needing a person" icon={FlaskConical} tone={queue.data.stats.awaitingReview ? 'warn' : 'neutral'} />
            <Stat label="High opportunity" value={queue.data.stats.highOpportunity} hint="Current reports classified high" icon={ArrowRight} />
            <Stat label="Insufficient evidence" value={queue.data.stats.insufficientEvidence} hint="Status kept as unknown rather than guessed" icon={TriangleAlert} />
            <Stat label="Failed research" value={queue.data.stats.failed} hint="Retry from the report page" tone={queue.data.stats.failed ? 'warn' : 'neutral'} />
            <Stat label="Drafts to review" value={queue.data.stats.draftsToReview} hint="No message is sent by this system" />
            <Stat label="Approved reports" value={queue.data.stats.approved} hint="Human-approved versions" tone="ok" />
          </div>

          {queue.data.candidates.length > 0 && (
            <Card
              title="Leads awaiting research"
              description="Research starts only when you ask for it. Choose a lead below or open its record."
            >
              <ul className="divide-y divide-zinc-100">
                {queue.data.candidates.map((candidate) => (
                  <li key={candidate.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 first:pt-0 last:pb-0">
                    <div>
                      <Link to={`/admin/leads/${candidate.id}`} className="text-[13.5px] font-medium text-zinc-900 hover:text-forest hover:underline">
                        {candidate.businessName || 'Untitled draft'}
                      </Link>
                      <p className="text-[12px] text-zinc-500">
                        {candidate.category?.replace(/_/g, ' ') ?? 'Uncategorised'} · website: {candidate.websiteStatus.replace(/_/g, ' ')}
                      </p>
                    </div>
                    {canWrite ? (
                      <button
                        type="button"
                        onClick={() => void start(candidate.id)}
                        disabled={busyLead === candidate.id}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-forest px-3 text-[12.5px] font-semibold text-white hover:bg-forest-2 disabled:opacity-50"
                      >
                        {busyLead === candidate.id && <span className="size-3.5 animate-spin rounded-full border-2 border-white border-t-transparent" aria-hidden />}
                        <FlaskConical className="size-3.5" aria-hidden />
                        {busyLead === candidate.id ? 'Starting…' : 'Start research'}
                      </button>
                    ) : (
                      <span className="text-[12px] text-zinc-500">Read-only account</span>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card
            padded={false}
            title="Research queue"
            description="Every deliberate research request and its current stage."
            action={
              <select
                value={status}
                onChange={(event) => {
                  const next = new URLSearchParams(params)
                  if (event.target.value) next.set('status', event.target.value)
                  else next.delete('status')
                  setParams(next, { replace: true })
                }}
                aria-label="Filter research status"
                className="h-8 rounded-lg border border-zinc-300 bg-white px-2 text-[12.5px]"
              >
                <option value="">All statuses</option>
                {RESEARCH_JOB_STATUSES.map((entry) => (
                  <option key={entry.value} value={entry.value}>
                    {entry.label}
                  </option>
                ))}
              </select>
            }
          >
            {!queue.data.jobs.length ? (
              <EmptyState
                icon={FlaskConical}
                title="No research requests yet"
                body="Open a lead and select Start research, or pick one of the leads above. Research never starts on its own."
              />
            ) : (
              <Table
                head={
                  <tr>
                    <Th>Business</Th>
                    <Th>Status</Th>
                    <Th>Stage</Th>
                    <Th>Engine</Th>
                    <Th>Requested</Th>
                    <Th className="text-right">Report</Th>
                  </tr>
                }
              >
                {queue.data.jobs.map((job) => (
                  <tr key={job.id} className="hover:bg-zinc-50/80">
                    <Td>
                      <Link to={`/admin/research/${job.id}`} className="font-medium text-zinc-900 hover:text-forest hover:underline">
                        {job.leadName || 'Untitled lead'}
                      </Link>
                      <p className="text-[11.5px] text-zinc-500">{job.requestKind === 'refresh' ? 'Updated research' : job.requestKind === 'retry' ? 'Retry' : 'First research'}</p>
                    </Td>
                    <Td>
                      <Badge tone={jobTone(job.status) as 'green' | 'red' | 'amber' | 'blue'}>{RESEARCH_JOB_STATUSES.find((entry) => entry.value === job.status)?.label ?? job.status}</Badge>
                      {job.error && <p className="mt-1 max-w-xs text-[11.5px] text-red-600">{job.error}</p>}
                    </Td>
                    <Td className="text-zinc-600">
                      {job.status === 'queued' || job.status === 'running' ? progressLabel(job.progressStage) : job.progressNote ?? '—'}
                    </Td>
                    <Td className="text-[12px] text-zinc-500">{queue.data?.ai.engine === 'openai' ? 'Free AI router (Gemini/Groq)' : 'Rules engine'}</Td>
                    <Td className="whitespace-nowrap text-zinc-500">{relativeTime(job.createdAt)}</Td>
                    <Td className="text-right">
                      <Link to={`/admin/research/${job.id}`} className="text-[12.5px] font-semibold text-forest hover:underline">
                        {job.reportId ? 'Open report' : 'View'}
                      </Link>
                    </Td>
                  </tr>
                ))}
              </Table>
            )}
            <p className="border-t border-zinc-100 px-5 py-3 text-[12px] text-zinc-500">
              {queue.data.jobs.length} request{queue.data.jobs.length === 1 ? '' : 's'} shown
              {queue.data.ai.engine === 'rules' ? ' · rules engine only, no external AI' : ''}
            </p>
          </Card>

          <p className="text-[12px] text-zinc-500">
            Queue times are shown in the business timezone. A report is never approved automatically; every approval is recorded in the audit log.
          </p>
          <p className="text-[12px] text-zinc-500">
            Latest approved report: {queue.data.jobs.find((job) => job.status === 'approved') ? formatDateTime(queue.data.jobs.find((job) => job.status === 'approved')?.finishedAt, 'Africa/Nairobi') : 'none yet'}.
          </p>

          <BatchResearchCard canWrite={canWrite} />
        </>
      ) : null}
    </div>
  )
}
