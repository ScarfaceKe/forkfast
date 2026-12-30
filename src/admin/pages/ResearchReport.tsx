import { AlertTriangle, ArrowLeft, CheckCircle2, ExternalLink, FileSearch, FlaskConical, RefreshCw, ShieldCheck, XCircle } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router'

import {
  DRAFT_STATUSES,
  FINDING_KINDS,
  OPPORTUNITY_LEVELS,
  REPORT_STATUSES,
  RESEARCH_JOB_STATUSES,
  SOURCE_TYPES,
  draftLabel,
  opportunityLabel,
  progressLabel,
  type OpportunityLevel,
  type ResearchDraftDto,
  type ResearchFindingDto,
  type ResearchJobDetailResponse,
  type ResearchReportDto,
  type ResearchSourceDto,
} from '../../shared/research'
import { Badge, Button, Card, Notice, PageHeader, Skeleton, Table, Td, Th } from '../components/ui'
import { adminPost, formatDateTime, relativeTime } from '../lib/api'
import { useAdminQuery } from '../lib/use-api'

const confidenceTone = (value: string) => (value === 'high' ? 'green' : value === 'medium' ? 'amber' : 'neutral') as 'green' | 'amber' | 'neutral'
const opportunityTone = (value: string) => (value === 'high' ? 'green' : value === 'medium' ? 'amber' : 'neutral') as 'green' | 'amber' | 'neutral'
const draftTone = (status: string) => (status === 'approved' ? 'green' : status === 'not_authorized' || status === 'rejected' ? 'red' : 'blue') as 'green' | 'red' | 'blue'
const engineName = (engine: string) => (engine === 'openai' ? 'Free AI router (Gemini/Groq, evidence only)' : 'Rules engine (no external AI)')

function ClaimList({ title, items, empty = 'None recorded.' }: { title: string; items: string[]; empty?: string }) {
  return (
    <div>
      <p className="text-[11px] font-semibold tracking-wide text-zinc-500 uppercase">{title}</p>
      {items.length ? (
        <ul className="mt-1.5 list-disc space-y-1 pl-4 text-[13px] leading-relaxed text-zinc-700">
          {items.map((item, index) => (
            <li key={`${title}-${index}`}>{item}</li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-[13px] text-zinc-500">{empty}</p>
      )}
    </div>
  )
}

function Sources({ sources }: { sources: ResearchSourceDto[] }) {
  return (
    <Card title="Sources and evidence" description="Every claim points at a source. A source that was not fetched says so." padded={false}>
      <Table
        head={
          <tr>
            <Th>Source</Th>
            <Th>Type</Th>
            <Th>Accessed</Th>
            <Th>Confidence</Th>
            <Th>Official</Th>
          </tr>
        }
      >
        {sources.map((source) => (
          <tr key={source.id}>
            <Td>
              <p className="font-medium text-zinc-900">{source.name}</p>
              {source.url ? (
                <a href={source.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[12px] text-forest hover:underline">
                  {source.url.length > 60 ? `${source.url.slice(0, 60)}…` : source.url} <ExternalLink className="size-3" aria-hidden />
                </a>
              ) : null}
              <p className="mt-1 max-w-md text-[12px] leading-relaxed text-zinc-600">{source.evidence}</p>
            </Td>
            <Td className="text-zinc-600">{SOURCE_TYPES.find((entry) => entry.value === source.sourceType)?.label ?? source.sourceType}</Td>
            <Td className="whitespace-nowrap text-zinc-500">{formatDateTime(source.accessedAt, 'Africa/Nairobi')}</Td>
            <Td>
              <Badge tone={confidenceTone(source.confidence)}>{source.confidence}</Badge>
            </Td>
            <Td className="text-zinc-600">{source.official ? 'Business-official' : 'Third party'}</Td>
          </tr>
        ))}
      </Table>
    </Card>
  )
}

function Findings({
  report,
  canWrite,
  busy,
  onReview,
}: {
  report: ResearchReportDto
  canWrite: boolean
  busy: string | null
  onReview: (finding: ResearchFindingDto, status: 'accepted' | 'rejected', correctedValue?: string) => void
}) {
  const [corrections, setCorrections] = useState<Record<string, string>>({})
  const sourceName = (id: string | null) => report.sources.find((source) => source.id === id)?.name ?? 'No single source'
  const sections = [...new Set(report.findings.map((finding) => finding.section))]

  return (
    <Card title="Findings" description="Facts, inferences and missing information are listed separately. Accept, reject or correct each one.">
      <div className="space-y-5">
        {sections.map((section) => (
          <div key={section}>
            <h3 className="text-[12px] font-semibold tracking-wide text-zinc-500 uppercase">{section.replace(/([A-Z])/g, ' $1')}</h3>
            <ul className="mt-2 space-y-3">
              {report.findings
                .filter((finding) => finding.section === section)
                .map((finding) => (
                  <li key={finding.id} className="rounded-xl border border-zinc-200 p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={finding.kind === 'fact' ? 'green' : finding.kind === 'inference' ? 'amber' : 'neutral'}>
                        {FINDING_KINDS.find((entry) => entry.value === finding.kind)?.label ?? finding.kind}
                      </Badge>
                      <Badge tone={confidenceTone(finding.confidence)}>{finding.confidence} confidence</Badge>
                      {finding.reviewStatus !== 'pending' && (
                        <Badge tone={finding.reviewStatus === 'accepted' ? 'green' : 'red'}>{finding.reviewStatus}</Badge>
                      )}
                      {finding.verified && <Badge tone="green">Verified</Badge>}
                      <span className="text-[11.5px] text-zinc-500">{sourceName(finding.sourceId)}</span>
                    </div>
                    <p className="mt-2 text-[13.5px] leading-relaxed text-zinc-800">{finding.correctedValue || finding.statement}</p>
                    {finding.reviewedAt && (
                      <p className="mt-1 text-[11.5px] text-zinc-500">
                        Reviewed {relativeTime(finding.reviewedAt)}
                        {finding.correctedValue ? ' · corrected by an administrator' : ''}
                      </p>
                    )}
                    {canWrite && (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <input
                          value={corrections[finding.id] ?? ''}
                          onChange={(event) => setCorrections((current) => ({ ...current, [finding.id]: event.target.value }))}
                          placeholder="Correction (optional)"
                          aria-label={`Correction for finding ${finding.key}`}
                          className="h-8 min-w-52 flex-1 rounded-lg border border-zinc-300 px-2 text-[12.5px]"
                        />
                        <button
                          type="button"
                          disabled={busy === finding.id}
                          onClick={() => onReview(finding, 'accepted', corrections[finding.id]?.trim() || undefined)}
                          className="inline-flex h-8 items-center gap-1 rounded-lg border border-emerald-300 px-2.5 text-[12px] font-semibold text-emerald-800 hover:bg-emerald-50 disabled:opacity-50"
                        >
                          {busy === finding.id && <span className="size-3.5 animate-spin rounded-full border-2 border-emerald-400 border-t-transparent" aria-hidden />}
                          <CheckCircle2 className="size-3.5" aria-hidden /> Accept
                        </button>
                        <button
                          type="button"
                          disabled={busy === finding.id}
                          onClick={() => onReview(finding, 'rejected', corrections[finding.id]?.trim() || undefined)}
                          className="inline-flex h-8 items-center gap-1 rounded-lg border border-red-300 px-2.5 text-[12px] font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50"
                        >
                          {busy === finding.id && <span className="size-3.5 animate-spin rounded-full border-2 border-red-400 border-t-transparent" aria-hidden />}
                          <XCircle className="size-3.5" aria-hidden /> Reject
                        </button>
                      </div>
                    )}
                  </li>
                ))}
            </ul>
          </div>
        ))}
      </div>
    </Card>
  )
}

function Drafts({
  report,
  canWrite,
  busy,
  onSave,
}: {
  report: ResearchReportDto
  canWrite: boolean
  busy: string | null
  onSave: (draft: ResearchDraftDto, body: string, status: 'draft' | 'approved' | 'rejected') => void
}) {
  const [bodies, setBodies] = useState<Record<string, string>>({})
  useEffect(() => {
    setBodies(Object.fromEntries(report.drafts.map((draft) => [draft.id, draft.body])))
  }, [report.id, report.drafts])

  return (
    <Card
      title="Message drafts"
      description="Drafts are never sent. A person copies an approved draft into their own channel, and only when permission is recorded."
    >
      <div className="space-y-4">
        {report.drafts.map((draft) => {
          const body = bodies[draft.id] ?? draft.body
          return (
            <div key={draft.id} className="rounded-xl border border-zinc-200 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-[13px] font-semibold text-zinc-900">{draftLabel(draft.channel)}</p>
                  <Badge tone={draftTone(draft.status)}>{DRAFT_STATUSES.find((entry) => entry.value === draft.status)?.label ?? draft.status}</Badge>
                  <span className="text-[11.5px] text-zinc-500">{draft.language.toUpperCase()}</span>
                </div>
                <span className="text-[11.5px] font-medium text-zinc-500">{draft.permissionRequired ? 'Permission required' : 'Permission recorded'}</span>
              </div>
              <p className={`mt-2 rounded-lg px-2.5 py-2 text-[12px] leading-relaxed ${draft.permissionRequired ? 'bg-red-50 text-red-800' : 'bg-emerald-50 text-emerald-900'}`}>
                {draft.permissionNote}
              </p>
              {canWrite ? (
                <>
                  <textarea
                    value={body}
                    onChange={(event) => setBodies((current) => ({ ...current, [draft.id]: event.target.value }))}
                    aria-label={`${draftLabel(draft.channel)} draft`}
                    rows={draft.channel === 'talking_points' ? 7 : 8}
                    className="mt-2 w-full rounded-lg border border-zinc-300 px-2.5 py-2 text-[13px] leading-relaxed"
                  />
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button variant="secondary" loading={busy === draft.id} onClick={() => onSave(draft, body, 'draft')}>
                      Save draft
                    </Button>
                    <Button
                      loading={busy === `${draft.id}:approve`}
                      disabled={draft.permissionRequired}
                      onClick={() => onSave(draft, body, 'approved')}
                    >
                      Approve draft
                    </Button>
                    <Button variant="ghost" loading={busy === `${draft.id}:reject`} onClick={() => onSave(draft, body, 'rejected')}>
                      Reject
                    </Button>
                  </div>
                  {draft.permissionRequired && (
                    <p className="mt-1 text-[11.5px] text-zinc-500">Approval stays disabled until permission for this channel is recorded on the lead.</p>
                  )}
                </>
              ) : (
                <pre className="mt-2 whitespace-pre-wrap rounded-lg bg-zinc-50 px-2.5 py-2 font-sans text-[13px] leading-relaxed text-zinc-800">{draft.body}</pre>
              )}
            </div>
          )
        })}
      </div>
    </Card>
  )
}

export function ResearchReportPage({ canWrite }: { canWrite: boolean }) {
  const { jobId } = useParams()
  const detail = useAdminQuery<ResearchJobDetailResponse>(`/api/admin/research/${jobId}`)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const [overrideValue, setOverrideValue] = useState<OpportunityLevel>('high')
  const [overrideReason, setOverrideReason] = useState('')
  const [refreshUrls, setRefreshUrls] = useState('')
  const [showRefresh, setShowRefresh] = useState(false)

  const post = async (path: string, body: unknown, label: string) => {
    setBusy(label)
    setError(null)
    const result = await adminPost(path, body)
    setBusy(null)
    if (!result.ok) {
      setError(result.message)
      return false
    }
    detail.reload()
    return true
  }

  if (detail.loading) {
    return (
      <div className="space-y-4">
        <Skeleton rows={6} />
      </div>
    )
  }

  if (detail.error || !detail.data) {
    return (
      <div className="space-y-4">
        <PageHeader title="Research not found" description={detail.error?.message ?? 'That research request does not exist.'} />
        <Link to="/admin/research" className="inline-flex items-center gap-2 text-[13px] font-semibold text-forest hover:underline">
          <ArrowLeft className="size-3.5" aria-hidden /> Research queue
        </Link>
      </div>
    )
  }

  const { job, report, history } = detail.data
  const effectiveOpportunity = report?.assessment.humanOverride?.opportunity ?? report?.assessment.opportunity
  const busyJob = job.status === 'queued' || job.status === 'running'

  const refresh = async () => {
    const urls = refreshUrls
      .split(/[\n,]/)
      .map((entry) => entry.trim())
      .filter(Boolean)
    const done = await post(`/api/admin/research/leads/${job.leadId}`, { additionalUrls: urls }, 'refresh')
    if (done) {
      setShowRefresh(false)
      setRefreshUrls('')
      detail.reload()
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title={job.leadName || 'Research request'}
        description={`${engineName(job.status === 'failed' ? 'rules' : report?.engine ?? 'rules')} · requested ${formatDateTime(job.createdAt, 'Africa/Nairobi')}`}
        badge={
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={job.status === 'failed' || job.status === 'rejected' ? 'red' : job.status === 'approved' ? 'green' : 'blue'}>
              {RESEARCH_JOB_STATUSES.find((entry) => entry.value === job.status)?.label ?? job.status}
            </Badge>
            {report && <Badge tone="neutral">Version {report.version}</Badge>}
          </div>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link to="/admin/research" className="inline-flex h-9 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-3 text-[13px] font-semibold text-zinc-700 hover:bg-zinc-50">
              <ArrowLeft className="size-3.5" aria-hidden /> Queue
            </Link>
            <Link to={`/admin/leads/${job.leadId}`} className="inline-flex h-9 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-3 text-[13px] font-semibold text-zinc-700 hover:bg-zinc-50">
              <ExternalLink className="size-3.5" aria-hidden /> Lead
            </Link>
            {canWrite && job.status === 'failed' && (
              <Button onClick={() => void post(`/api/admin/research/${job.id}/retry`, {}, 'retry')} loading={busy === 'retry'}>
                <RefreshCw className="size-3.5" aria-hidden /> Retry research
              </Button>
            )}
            {canWrite && !busyJob && (
              <Button variant="secondary" onClick={() => setShowRefresh((open) => !open)}>
                <FileSearch className="size-3.5" aria-hidden /> Request updated research
              </Button>
            )}
          </div>
        }
      />

      {error && (
        <Notice tone="warn" title="That action was not applied">
          {error}
        </Notice>
      )}

      {showRefresh && (
        <Card title="Request updated research" description="A new report version is created; the earlier report stays in the history.">
          <label className="block text-[12.5px] font-medium text-zinc-700">
            Additional public URLs (optional, one per line, maximum three)
            <textarea
              value={refreshUrls}
              onChange={(event) => setRefreshUrls(event.target.value)}
              rows={3}
              aria-label="Additional URLs"
              className="mt-1 w-full rounded-lg border border-zinc-300 px-2.5 py-2 text-[13px]"
              placeholder="https://example.com/menu"
            />
          </label>
          <div className="mt-2 flex gap-2">
            <Button loading={busy === 'refresh'} onClick={() => void refresh()}>
              Start updated research
            </Button>
            <Button variant="secondary" onClick={() => setShowRefresh(false)}>
              Cancel
            </Button>
          </div>
        </Card>
      )}

      {busyJob && (
        <Notice tone="info" title="Research in progress">
          {progressLabel(job.progressStage)}
          {job.progressNote ? ` — ${job.progressNote}` : ''}. This page shows the last saved state; reload to see the next stage. Research runs as a background job.
        </Notice>
      )}

      {job.status === 'failed' && (
        <Notice tone="error" title="Research failed">
          {job.error ?? 'No error detail was recorded.'} A retry reuses this request, so no duplicate report is created.
        </Notice>
      )}

      {!report ? (
        <Card title="No report yet">
          <p className="text-[13px] leading-relaxed text-zinc-600">
            {busyJob
              ? 'The worker has not saved a report yet. Research jobs are executed by the scheduler; if JOBS_TICK_SECRET is not configured, nothing will run until it is.'
              : 'This request has no report. Retry it or open the lead to check the recorded website information.'}
          </p>
          <p className="mt-2 text-[12px] text-zinc-500">Job {job.id}</p>
        </Card>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
            <div className="rounded-xl border border-zinc-200 bg-white p-4 shadow-sm">
              <p className="text-[11px] font-medium tracking-wide text-zinc-500 uppercase">Readiness</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums text-zinc-900">
                {report.assessment.readinessScore === null ? 'Not scored' : `${report.assessment.readinessScore}/100`}
              </p>
              <p className="mt-1 text-[11.5px] text-zinc-500">{report.assessment.methodology}</p>
            </div>
            <div className="rounded-xl border border-zinc-200 bg-white p-4 shadow-sm">
              <p className="text-[11px] font-medium tracking-wide text-zinc-500 uppercase">Opportunity</p>
              <p className="mt-2">
                <Badge tone={opportunityTone(effectiveOpportunity ?? 'insufficient')}>{opportunityLabel(effectiveOpportunity ?? 'insufficient')}</Badge>
              </p>
              <p className="mt-1 text-[11.5px] text-zinc-500">{report.assessment.humanOverride ? 'Human override recorded' : 'AI-assisted classification'}</p>
            </div>
            <div className="rounded-xl border border-zinc-200 bg-white p-4 shadow-sm">
              <p className="text-[11px] font-medium tracking-wide text-zinc-500 uppercase">Confidence</p>
              <p className="mt-2">
                <Badge tone={confidenceTone(report.assessment.confidence)}>{report.assessment.confidence}</Badge>
              </p>
              <p className="mt-1 text-[11.5px] text-zinc-500">{report.sources.length} source{report.sources.length === 1 ? '' : 's'}</p>
            </div>
            <div className="rounded-xl border border-zinc-200 bg-white p-4 shadow-sm">
              <p className="text-[11px] font-medium tracking-wide text-zinc-500 uppercase">Report status</p>
              <p className="mt-2">
                <Badge tone={report.status === 'approved' ? 'green' : report.status === 'rejected' ? 'red' : 'blue'}>
                  {REPORT_STATUSES.find((entry) => entry.value === report.status)?.label ?? report.status}
                </Badge>
              </p>
              <p className="mt-1 text-[11.5px] text-zinc-500">{report.approvedAt ? `Approved ${relativeTime(report.approvedAt)}` : 'Not approved yet'}</p>
            </div>
            <div className="rounded-xl border border-zinc-200 bg-white p-4 shadow-sm">
              <p className="text-[11px] font-medium tracking-wide text-zinc-500 uppercase">Apply opportunity?</p>
              <p className="mt-1 text-[12.5px] leading-relaxed text-zinc-600">
                Opportunity is separate from qualification and permission. It never approves outreach by itself.
              </p>
            </div>
          </div>

          <Notice tone="info" title="How to read this report">
            {engineName(report.engine)}. Only the lead record, the supplied website's public HTML and uploaded-file metadata were used. Facts,
            inferences and missing information are labelled separately, and every claim links to a source. Nothing here was sent to the business.
          </Notice>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Business overview">
              <dl className="space-y-1 text-[13px]">
                <div className="flex justify-between gap-3"><dt className="text-zinc-500">Name</dt><dd className="font-medium text-zinc-900">{report.sections.businessOverview.name}</dd></div>
                <div className="flex justify-between gap-3"><dt className="text-zinc-500">Category</dt><dd className="font-medium text-zinc-900">{report.sections.businessOverview.category}</dd></div>
                <div className="flex justify-between gap-3"><dt className="text-zinc-500">Location</dt><dd className="font-medium text-zinc-900">{report.sections.businessOverview.location || '—'}</dd></div>
                <div className="flex justify-between gap-3"><dt className="text-zinc-500">Business model</dt><dd className="font-medium text-zinc-900">{report.sections.businessOverview.businessModel}</dd></div>
              </dl>
              <p className="mt-3 text-[13px] leading-relaxed text-zinc-700">{report.sections.businessOverview.summary}</p>
              <div className="mt-3">
                <ClaimList title="Products" items={report.sections.businessOverview.products} />
              </div>
            </Card>

            <Card title="Online presence">
              <dl className="space-y-1 text-[13px]">
                <div className="flex justify-between gap-3"><dt className="text-zinc-500">Website status</dt><dd className="font-medium text-zinc-900">{report.sections.onlinePresence.websiteStatus.replace(/_/g, ' ')}</dd></div>
                <div className="flex justify-between gap-3"><dt className="text-zinc-500">Website</dt><dd className="font-medium text-zinc-900">{report.sections.onlinePresence.websiteUrl ?? '—'}</dd></div>
                <div className="flex justify-between gap-3"><dt className="text-zinc-500">Reachable</dt><dd className="font-medium text-zinc-900">{report.sections.onlinePresence.websiteReachable === null ? 'Not checked' : report.sections.onlinePresence.websiteReachable ? 'Yes' : 'No'}</dd></div>
                <div className="flex justify-between gap-3"><dt className="text-zinc-500">Recommended status</dt><dd className="font-medium text-zinc-900">{report.sections.onlinePresence.recommendedWebsiteStatus?.replace(/_/g, ' ') ?? '—'}</dd></div>
              </dl>
              <p className="mt-2 text-[12px] leading-relaxed text-zinc-500">{report.sections.onlinePresence.recommendationReason}</p>
              <div className="mt-3 space-y-3">
                <ClaimList title="Public information" items={report.sections.onlinePresence.publicInformation} />
                <ClaimList
                  title="Social profiles (recorded, not fetched)"
                  items={report.sections.onlinePresence.socialProfiles.map((profile) => `${profile.kind}: ${profile.value}`)}
                />
              </div>
            </Card>
          </div>

          <Card title="Website assessment" description="Observed in public HTML. No speed, device or checkout test is claimed.">
            <div className="grid gap-4 md:grid-cols-2">
              <ClaimList title="Strengths" items={report.sections.websiteAssessment.strengths} />
              <ClaimList title="Weaknesses" items={report.sections.websiteAssessment.weaknesses} />
              <ClaimList title="Missing ordering" items={report.sections.websiteAssessment.missingOrdering} />
              <ClaimList title="Limitations" items={report.sections.websiteAssessment.limitations} />
            </div>
            <div className="mt-4 grid gap-2 text-[13px] text-zinc-700 md:grid-cols-2">
              <p><span className="font-semibold text-zinc-900">Mobile:</span> {report.sections.websiteAssessment.mobileExperience}</p>
              <p><span className="font-semibold text-zinc-900">Product presentation:</span> {report.sections.websiteAssessment.productPresentation}</p>
            </div>
          </Card>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Business opportunities">
              <div className="space-y-3">
                <ClaimList title="Problems" items={report.sections.opportunities.problems} />
                <ClaimList title="Improvements" items={report.sections.opportunities.improvements} />
                <ClaimList title="Recommended website features" items={report.sections.opportunities.recommendedFeatures} />
                <ClaimList title="Ordering requirements" items={report.sections.opportunities.orderingRequirements} />
              </div>
            </Card>

            <Card title="Sales intelligence" description="Opportunity is not purchase intent.">
              <div className="space-y-3">
                <p className="text-[13px] leading-relaxed text-zinc-700">{report.sections.salesIntelligence.explanation}</p>
                <ClaimList title="Objections and uncertainties" items={report.sections.salesIntelligence.objections} />
                <p className="rounded-lg bg-zinc-50 px-3 py-2 text-[13px] text-zinc-800">
                  <span className="font-semibold">Recommended next human action: </span>
                  {report.sections.salesIntelligence.nextAction}
                </p>
              </div>
            </Card>
          </div>

          <Card title="Demo preparation" description="Recommendations only. No website or hero image is changed in this stage.">
            <div className="grid gap-4 md:grid-cols-2">
              <ClaimList title="Recommended product categories" items={report.sections.demoPreparation.categories} />
              <div>
                <p className="text-[11px] font-semibold tracking-wide text-zinc-500 uppercase">Suggested hero image</p>
                <p className="mt-1 text-[13px] text-zinc-700">
                  {report.sections.demoPreparation.heroImage
                    ? `${report.sections.demoPreparation.heroImage.description} (awaiting owner approval)`
                    : 'No suitable uploaded photograph is available. Do not invent one.'}
                </p>
              </div>
              <ClaimList title="Important product features" items={report.sections.demoPreparation.features} />
              <ClaimList title="Suggested ordering workflow" items={report.sections.demoPreparation.orderingWorkflow} />
              <ClaimList title="Special requirements" items={report.sections.demoPreparation.specialRequirements} />
            </div>
          </Card>

          <Card
            title="Readiness assessment"
            description={`Documented checklist (${report.assessment.methodology}). Each row shows its maximum and the evidence that awarded points.`}
          >
            <div className="flex flex-wrap items-center gap-3">
              <p className="text-3xl font-semibold tabular-nums text-zinc-900">
                {report.assessment.readinessScore === null ? 'Not scored' : report.assessment.readinessScore}
              </p>
              <p className="max-w-xl text-[13px] leading-relaxed text-zinc-600">{report.assessment.opportunityReason}</p>
            </div>
            <div className="mt-3">
              <Table
                head={
                  <tr>
                    <Th>Criterion</Th>
                    <Th>Points</Th>
                    <Th>Evidence</Th>
                  </tr>
                }
              >
                {report.assessment.criteria.map((criterion) => (
                  <tr key={criterion.key}>
                    <Td className="font-medium text-zinc-900">{criterion.label}</Td>
                    <Td className="whitespace-nowrap tabular-nums">{criterion.points} / {criterion.weight}</Td>
                    <Td className="text-[12.5px] text-zinc-600">{criterion.evidence}</Td>
                  </tr>
                ))}
              </Table>
            </div>
            {report.assessment.humanOverride && (
              <Notice tone="warn" title="Human override on record">
                {opportunityLabel(report.assessment.humanOverride.opportunity)} — {report.assessment.humanOverride.reason} (
                {relativeTime(report.assessment.humanOverride.at)}). The original AI assessment is preserved above.
              </Notice>
            )}
            {canWrite && (
              <div className="mt-4 rounded-xl border border-zinc-200 p-3">
                <p className="text-[12.5px] font-semibold text-zinc-800">Override the opportunity classification</p>
                <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                  <select
                    value={overrideValue}
                    onChange={(event) => setOverrideValue(event.target.value as OpportunityLevel)}
                    aria-label="Override opportunity"
                    className="h-9 rounded-lg border border-zinc-300 bg-white px-2 text-[13px]"
                  >
                    {OPPORTUNITY_LEVELS.map((entry) => (
                      <option key={entry.value} value={entry.value}>
                        {entry.label}
                      </option>
                    ))}
                  </select>
                  <input
                    value={overrideReason}
                    onChange={(event) => setOverrideReason(event.target.value)}
                    placeholder="Why is the AI classification wrong?"
                    aria-label="Override reason"
                    className="h-9 flex-1 rounded-lg border border-zinc-300 px-2 text-[13px]"
                  />
                  <Button
                    variant="secondary"
                    loading={busy === 'override'}
                    onClick={() => void post(`/api/admin/research/reports/${report.id}/override`, { opportunity: overrideValue, reason: overrideReason }, 'override')}
                  >
                    Save override
                  </Button>
                </div>
              </div>
            )}
          </Card>

          <Sources sources={report.sources} />

          <Findings
            report={report}
            canWrite={canWrite}
            busy={busy}
            onReview={(finding, status, correctedValue) =>
              void post(`/api/admin/research/reports/${report.id}/findings/${finding.id}/review`, { status, correctedValue }, finding.id)
            }
          />

          <Drafts
            report={report}
            canWrite={canWrite}
            busy={busy}
            onSave={(draft, body, status) =>
              void post(`/api/admin/research/reports/${report.id}/drafts/${draft.id}`, { body, status }, status === 'approved' ? `${draft.id}:approve` : draft.id)
            }
          />

          <Card title="Review decision" description="Approval records who approved this version and preserves every earlier report.">
            {report.status === 'approved' ? (
              <p className="flex items-center gap-2 text-[13px] text-emerald-800">
                <ShieldCheck className="size-4" aria-hidden /> Approved {formatDateTime(report.approvedAt, 'Africa/Nairobi')}. This version is the one the team may rely on.
              </p>
            ) : report.status === 'rejected' ? (
              <p className="flex items-center gap-2 text-[13px] text-red-700">
                <AlertTriangle className="size-4" aria-hidden /> Rejected. Request updated research to produce a new version.
              </p>
            ) : canWrite ? (
              <>
                <label className="block text-[12.5px] font-medium text-zinc-700">
                  Reason (required when rejecting or requesting changes)
                  <textarea
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                    rows={2}
                    aria-label="Review reason"
                    className="mt-1 w-full rounded-lg border border-zinc-300 px-2.5 py-2 text-[13px]"
                  />
                </label>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button loading={busy === 'approve'} onClick={() => void post(`/api/admin/research/reports/${report.id}/review`, { decision: 'approved', reason }, 'approve')}>
                    <CheckCircle2 className="size-3.5" aria-hidden /> Approve report
                  </Button>
                  <Button variant="secondary" loading={busy === 'changes'} onClick={() => void post(`/api/admin/research/reports/${report.id}/review`, { decision: 'changes_requested', reason }, 'changes')}>
                    Request changes
                  </Button>
                  <Button variant="ghost" loading={busy === 'reject'} onClick={() => void post(`/api/admin/research/reports/${report.id}/review`, { decision: 'rejected', reason }, 'reject')}>
                    <XCircle className="size-3.5" aria-hidden /> Reject report
                  </Button>
                </div>
              </>
            ) : (
              <p className="text-[13px] text-zinc-600">Your account is read-only, so reports cannot be reviewed.</p>
            )}
          </Card>

          {history.length > 1 && (
            <Card title="Research history" description="Earlier versions are kept. Approving a newer report marks the older approved one as superseded.">
              <Table
                head={
                  <tr>
                    <Th>Version</Th>
                    <Th>Status</Th>
                    <Th>Created</Th>
                    <Th>Approved</Th>
                    <Th className="text-right">Open</Th>
                  </tr>
                }
              >
                {history.map((version) => (
                  <tr key={version.id}>
                    <Td className="font-medium text-zinc-900">v{version.version}</Td>
                    <Td>
                      <Badge tone={version.status === 'approved' ? 'green' : version.status === 'rejected' ? 'red' : version.status === 'superseded' ? 'neutral' : 'blue'}>
                        {REPORT_STATUSES.find((entry) => entry.value === version.status)?.label ?? version.status}
                      </Badge>
                    </Td>
                    <Td className="text-zinc-500">{formatDateTime(version.createdAt, 'Africa/Nairobi')}</Td>
                    <Td className="text-zinc-500">{version.approvedAt ? formatDateTime(version.approvedAt, 'Africa/Nairobi') : '—'}</Td>
                    <Td className="text-right">
                      <Link to={`/admin/research/${version.jobId}`} className="text-[12.5px] font-semibold text-forest hover:underline">
                        Open
                      </Link>
                    </Td>
                  </tr>
                ))}
              </Table>
            </Card>
          )}

          <p className="flex items-center gap-1.5 text-[12px] text-zinc-500">
            <FlaskConical className="size-3.5" aria-hidden /> Engine: {engineName(report.engine)}. Drafts stay inside the dashboard; no outbound integration exists in this stage.
          </p>
        </>
      )}
    </div>
  )
}
