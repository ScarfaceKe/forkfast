import { ArrowLeft, Brain, CheckCircle2, ChevronDown, ExternalLink, RefreshCw, RotateCw, Sparkles, TriangleAlert } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Link, useParams } from 'react-router'

import {
  classificationLabel,
  priorityLabel,
  scenarioLabel,
  screenshotStatusLabel,
  screenshotStatusTone,
  sourceLabel,
  type LeadIntelligenceResponse,
  type ScreenshotDto,
  type WebsiteAuditDto,
} from '../../shared/screenshot-intelligence'
import { statusLabel, statusTone } from '../../shared/leads'
import { messageStatusLabel } from '../../shared/whatsapp'
import { adminGet, adminPost, formatDateTime, relativeTime } from '../lib/api'
import { ScreenshotUploader } from './ScreenshotIntake'
import { Badge, Button, Card, Notice, PageHeader, Skeleton, Table, Td, Th } from './ui'

const inputClass =
  'h-9 w-full rounded-lg border border-zinc-300 bg-white px-2.5 text-[13px] text-zinc-900 outline-none focus:border-forest focus:ring-2 focus:ring-forest/15'
const formatBytes = (bytes: number): string =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`

const classificationTone = (value: string | null | undefined): 'green' | 'amber' | 'red' | 'blue' | 'neutral' => {
  if (!value) return 'neutral'
  if (value === 'strong_online_ordering' || value === 'reasonably_good') return 'green'
  if (value === 'could_not_be_inspected') return 'amber'
  return 'blue'
}

const priorityTone = (value: string | null | undefined): 'green' | 'amber' | 'red' | 'blue' | 'neutral' => {
  if (value === 'high') return 'green'
  if (value === 'medium') return 'amber'
  if (value === 'low') return 'blue'
  return 'neutral'
}

function KeyList({ label, items, empty = 'None recorded.' }: { label: string; items: string[]; empty?: string }) {
  return (
    <div>
      <p className="text-[12px] font-semibold tracking-wide text-zinc-500 uppercase">{label}</p>
      {items.length ? (
        <ul className="mt-1 list-disc space-y-1 pl-5 text-[13px] text-zinc-700">
          {items.map((item, index) => (
            <li key={`${index}-${item.slice(0, 40)}`}>{item}</li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-[13px] text-zinc-500">{empty}</p>
      )}
    </div>
  )
}

function BoolRow({ label, value }: { label: string; value: boolean | undefined | null }) {
  return (
    <div className="flex items-center justify-between gap-2 border-b border-zinc-100 py-1.5 text-[12.5px] last:border-0">
      <span className="text-zinc-500">{label}</span>
      <span className="font-medium text-zinc-900">{value === true ? 'Yes' : value === false ? 'No' : '—'}</span>
    </div>
  )
}

function ScreenshotCard({
  leadId,
  shot,
  canWrite,
  onChanged,
}: {
  leadId: string
  shot: ScreenshotDto
  canWrite: boolean
  onChanged: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const extraction = shot.extraction
  const verification = shot.verification as {
    provider?: string
    model?: string
    passes?: number
    changedFields?: string[]
    verificationCompleted?: boolean
    limitations?: string[]
  }

  const retry = async () => {
    setBusy(true)
    setError(null)
    const result = await adminPost(`/api/admin/leads/${leadId}/screenshots/${shot.id}/reprocess`, {})
    setBusy(false)
    if (!result.ok) {
      setError(result.message)
      return
    }
    onChanged()
  }

  return (
    <li className="rounded-xl border border-zinc-200 bg-white p-3">
      <div className="flex flex-col gap-3 sm:flex-row">
        <a href={shot.contentUrl} target="_blank" rel="noreferrer" className="block w-full shrink-0 sm:w-40">
          <img src={shot.contentUrl} alt={`Screenshot ${shot.originalFilename}`} className="h-36 w-full rounded-lg object-cover ring-1 ring-zinc-200 sm:h-28" loading="lazy" />
        </a>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="truncate text-[13px] font-semibold text-zinc-900">{shot.originalFilename}</p>
            <Badge tone={screenshotStatusTone(shot.status)}>{screenshotStatusLabel(shot.status)}</Badge>
            <span className="text-[11.5px] text-zinc-500">{sourceLabel(shot.source)}</span>
          </div>
          <p className="mt-1 text-[11.5px] text-zinc-500">
            {shot.contentType.replace('image/', '').toUpperCase()} · {formatBytes(shot.sizeBytes)} · uploaded {formatDateTime(shot.createdAt, 'Africa/Nairobi')}
            {shot.processedAt ? ` · processed ${formatDateTime(shot.processedAt, 'Africa/Nairobi')}` : ' · not processed yet'}
          </p>
          {shot.sourceUrl && (
            <p className="mt-1 truncate text-[11.5px]">
              <a href={shot.sourceUrl} target="_blank" rel="noreferrer" className="text-forest hover:underline">{shot.sourceUrl}</a>
            </p>
          )}
          {shot.error && (
            <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-red-50 px-2.5 py-1.5 text-[12px] text-red-700">
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden /> <span>{shot.error}</span>
            </p>
          )}
          {shot.unclear.length > 0 && (
            <div className="mt-2 rounded-lg bg-amber-50 px-2.5 py-1.5 text-[12px] text-amber-900">
              <p className="font-semibold">Unclear fields ({shot.unclear.length})</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {shot.unclear.map((entry, index) => (
                  <li key={index}><span className="font-medium">{entry.field}:</span> {entry.issue}</li>
                ))}
              </ul>
            </div>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[11.5px] text-zinc-500">
            {typeof verification.passes === 'number' && (
              <span>Verification passes: {verification.passes}{verification.verificationCompleted === false ? ' (incomplete)' : ''}</span>
            )}
            {verification.model && <span>Model: {verification.model}</span>}
            {shot.linkedLeadIds.length > 0 && (
              <span>
                Linked leads:{' '}
                {shot.linkedLeadIds.map((id, index) => (
                  <span key={id}>
                    {index > 0 ? ', ' : ''}
                    <Link to={`/admin/leads/${id}/intelligence`} className="text-forest hover:underline">{id.slice(0, 8)}</Link>
                  </span>
                ))}
              </span>
            )}
          </div>
          {Array.isArray(verification.changedFields) && verification.changedFields.length > 0 && (
            <p className="mt-1 text-[11.5px] text-zinc-500">Verification pass corrected: {verification.changedFields.join(', ')}</p>
          )}
          {extraction && (
            <button type="button" onClick={() => setOpen((value) => !value)} className="mt-2 inline-flex items-center gap-1 text-[12px] font-semibold text-forest hover:underline">
              <ChevronDown className={`size-3.5 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
              {open ? 'Hide source evidence and field confidence' : 'Show source evidence and field confidence'}
            </button>
          )}
          {open && extraction && (
            <div className="mt-2 space-y-2 rounded-lg bg-zinc-50 p-3 text-[12px] text-zinc-700">
              {extraction.ocrText && (
                <div>
                  <p className="font-semibold text-zinc-600">OCR / visible text</p>
                  <p className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[11.5px]">{extraction.ocrText}</p>
                </div>
              )}
              {shot.fieldSources.length > 0 && (
                <div>
                  <p className="font-semibold text-zinc-600">Field confidence (source: this screenshot)</p>
                  <ul className="mt-1 flex flex-wrap gap-1.5">
                    {shot.fieldSources.map((field, index) => (
                      <li key={`${field.field}-${index}`} className="rounded-full bg-white px-2 py-0.5 text-[11px] ring-1 ring-zinc-200">
                        {field.field} · {field.confidence}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {shot.evidence.length > 0 && (
                <div>
                  <p className="font-semibold text-zinc-600">Visible evidence</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4">
                    {shot.evidence.map((entry, index) => (
                      <li key={index}><span className="font-medium">{entry.field}:</span> “{entry.value}”</li>
                    ))}
                  </ul>
                </div>
              )}
              {Array.isArray(verification.limitations) && verification.limitations.length > 0 && (
                <div>
                  <p className="font-semibold text-zinc-600">Extraction limitations</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4">
                    {verification.limitations.map((entry, index) => <li key={index}>{entry}</li>)}
                  </ul>
                </div>
              )}
            </div>
          )}
          {error && <p className="mt-2 text-[12px] text-red-600">{error}</p>}
          {canWrite && (
            <div className="mt-2">
              <Button variant="secondary" onClick={() => void retry()} loading={busy}>
                <RotateCw className="size-3.5" aria-hidden /> {shot.status === 'failed' || shot.status === 'retry_required' ? 'Retry processing' : 'Process again'}
              </Button>
            </div>
          )}
        </div>
      </div>
    </li>
  )
}

function WebsiteAuditPanel({ audit }: { audit: WebsiteAuditDto }) {
  const ordering = audit.orderingAssessment as Record<string, unknown>
  const mobile = audit.mobileAssessment as Record<string, unknown>
  const design = audit.designAssessment as Record<string, unknown>
  const info = audit.businessInfoAssessment as Record<string, unknown>
  const technical = audit.technicalObservations as Record<string, unknown>
  const brokenLinks = Array.isArray(technical.brokenLinks) ? (technical.brokenLinks as { url: string; status: number | null }[]) : []
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={classificationTone(audit.classification)}>{classificationLabel(audit.classification)}</Badge>
        <span className="text-[12px] text-zinc-500">Inspected {formatDateTime(audit.inspectionDate, 'Africa/Nairobi')}</span>
        {audit.httpStatus !== null && <span className="text-[12px] text-zinc-500">HTTP {audit.httpStatus}</span>}
      </div>
      <dl className="grid gap-1 text-[12.5px]">
        <div className="flex flex-wrap justify-between gap-2 border-b border-zinc-100 py-1.5">
          <dt className="text-zinc-500">Requested URL</dt>
          <dd className="break-all font-medium text-zinc-900">{audit.requestedUrl ?? 'No website URL supplied'}</dd>
        </div>
        {audit.finalUrl && (
          <div className="flex flex-wrap justify-between gap-2 border-b border-zinc-100 py-1.5">
            <dt className="text-zinc-500">Final URL</dt>
            <dd className="break-all font-medium text-zinc-900">{audit.finalUrl}</dd>
          </div>
        )}
        <div className="flex flex-wrap justify-between gap-2 border-b border-zinc-100 py-1.5">
          <dt className="text-zinc-500">Pages inspected</dt>
          <dd className="font-medium text-zinc-900">{audit.pagesInspected.length}</dd>
        </div>
      </dl>

      {audit.pagesInspected.length > 0 && (
        <div>
          <p className="mb-1 text-[12px] font-semibold tracking-wide text-zinc-500 uppercase">Pages inspected</p>
          <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200">
            {audit.pagesInspected.map((page, index) => (
              <li key={`${page.url}-${index}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[12px]">
                <div className="min-w-0">
                  <p className="break-all font-medium text-zinc-800">{page.title || page.role}</p>
                  <a href={page.url} target="_blank" rel="noreferrer" className="break-all text-forest hover:underline">{page.url}</a>
                </div>
                <div className="flex items-center gap-2">
                  <Badge tone="neutral">{page.role}</Badge>
                  <Badge tone={page.httpStatus >= 200 && page.httpStatus < 400 ? 'green' : 'amber'}>HTTP {page.httpStatus}</Badge>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        <KeyList label="Strengths" items={audit.strengths} empty="No strengths recorded." />
        <KeyList label="Actual weaknesses" items={audit.weaknesses} empty="No weaknesses observed in the inspected public HTML." />
        <KeyList label="Missing features" items={audit.missingFeatures} empty="No missing features observed." />
        <KeyList label="Recommended improvements" items={audit.recommendedImprovements} empty="No improvements recommended from this audit." />
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="rounded-xl border border-zinc-200 bg-zinc-50/60 p-3">
          <p className="text-[12px] font-semibold tracking-wide text-zinc-500 uppercase">Ordering assessment</p>
          <div className="mt-1">
            <BoolRow label="Menu/product wording found" value={ordering.menuAvailable as boolean | undefined} />
            <BoolRow label="Prices visible" value={ordering.pricesVisible as boolean | undefined} />
            <BoolRow label="Add to cart wording" value={ordering.addToCart as boolean | undefined} />
            <BoolRow label="Checkout wording" value={ordering.checkout as boolean | undefined} />
            <BoolRow label="Online ordering wording" value={ordering.onlineOrdering as boolean | undefined} />
            <BoolRow label="Customisation wording" value={ordering.customisationWording as boolean | undefined} />
            <BoolRow label="Payment wording (not tested)" value={ordering.paymentWording as boolean | undefined} />
            <BoolRow label="Delivery mentioned" value={ordering.delivery as boolean | undefined} />
            <BoolRow label="Collection mentioned" value={ordering.collection as boolean | undefined} />
            <BoolRow label="Tested functionally" value={ordering.testedFunctionally as boolean | undefined} />
          </div>
          {typeof ordering.summary === 'string' && <p className="mt-2 text-[12.5px] text-zinc-600">{ordering.summary}</p>}
        </div>
        <div className="rounded-xl border border-zinc-200 bg-zinc-50/60 p-3">
          <p className="text-[12px] font-semibold tracking-wide text-zinc-500 uppercase">Mobile assessment</p>
          <div className="mt-1">
            <BoolRow label="Mobile viewport tag" value={mobile.viewportPresent as boolean | undefined} />
            <BoolRow label="Responsive markup" value={mobile.responsiveMarkup as boolean | undefined} />
            <BoolRow label="Legacy table layout" value={mobile.legacyTableLayout as boolean | undefined} />
            <BoolRow label="Rendered on a real device" value={mobile.renderedOnDevice as boolean | undefined} />
          </div>
          {typeof mobile.summary === 'string' && <p className="mt-2 text-[12.5px] text-zinc-600">{mobile.summary}</p>}
        </div>
        <div className="rounded-xl border border-zinc-200 bg-zinc-50/60 p-3">
          <p className="text-[12px] font-semibold tracking-wide text-zinc-500 uppercase">Design assessment</p>
          <div className="mt-1">
            <BoolRow label="Modern semantic markup" value={design.modernMarkup as boolean | undefined} />
            <BoolRow label="Visual review performed" value={design.visualReview as boolean | undefined} />
            <BoolRow label="Images found" value={typeof design.imagesCount === 'number' ? design.imagesCount > 0 : undefined} />
          </div>
          {Array.isArray(design.legacyMarkers) && design.legacyMarkers.length > 0 && (
            <p className="mt-2 text-[12.5px] text-zinc-600">Older markers: {(design.legacyMarkers as string[]).join(', ')}</p>
          )}
          {typeof design.summary === 'string' && <p className="mt-2 text-[12.5px] text-zinc-600">{design.summary}</p>}
        </div>
        <div className="rounded-xl border border-zinc-200 bg-zinc-50/60 p-3">
          <p className="text-[12px] font-semibold tracking-wide text-zinc-500 uppercase">Business information & technical notes</p>
          <div className="mt-1">
            <BoolRow label="Phone visible" value={info.phoneVisible as boolean | undefined} />
            <BoolRow label="Location/address visible" value={info.addressVisible as boolean | undefined} />
            <BoolRow label="Opening hours visible" value={info.hoursVisible as boolean | undefined} />
            <BoolRow label="HTTPS enabled" value={technical.https as boolean | undefined} />
            <BoolRow label="Reachable" value={technical.reachable as boolean | undefined} />
            <BoolRow label="Login/CAPTCHA wall observed" value={technical.loginWallObserved as boolean | undefined} />
          </div>
          {brokenLinks.length > 0 && (
            <p className="mt-2 text-[12.5px] text-zinc-600">Broken links: {brokenLinks.map((link) => `${link.url} (${link.status ?? 'no response'})`).join(', ')}</p>
          )}
          {typeof info.summary === 'string' && <p className="mt-2 text-[12.5px] text-zinc-600">{info.summary}</p>}
        </div>
      </div>

      <div>
        <p className="mb-1 text-[12px] font-semibold tracking-wide text-zinc-500 uppercase">Inspection limitations</p>
        <ul className="list-disc space-y-1 pl-5 text-[12.5px] text-zinc-600">
          {audit.limitations.map((entry, index) => <li key={index}>{entry}</li>)}
        </ul>
      </div>
      {audit.evidenceUrls.length > 0 && (
        <div>
          <p className="mb-1 text-[12px] font-semibold tracking-wide text-zinc-500 uppercase">Evidence URLs</p>
          <ul className="space-y-1 text-[12px]">
            {audit.evidenceUrls.map((url) => (
              <li key={url}><a href={url} target="_blank" rel="noreferrer" className="break-all text-forest hover:underline">{url}</a></li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

export function LeadIntelligenceView({ leadId, canWrite, compact = false }: { leadId: string; canWrite: boolean; compact?: boolean }) {
  const [data, setData] = useState<LeadIntelligenceResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<{ tone: 'info' | 'warn' | 'error'; text: string } | null>(null)
  const [correction, setCorrection] = useState({
    businessName: '',
    category: '',
    branch: '',
    town: '',
    county: '',
    shoppingMall: '',
    location: '',
    websiteUrl: '',
    confirmLocation: false,
  })
  const [categories, setCategories] = useState<{ slug: string; label: string }[]>([])

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true)
    const result = await adminGet<LeadIntelligenceResponse>(`/api/admin/leads/${leadId}/intelligence`)
    if (result.ok) {
      setData(result.data)
      setError(null)
    } else if (!quiet) {
      setError(result.message)
    }
    if (!quiet) setLoading(false)
  }, [leadId])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    let active = true
    adminGet<{ categories: { slug: string; label: string }[] }>('/api/admin/leads/meta').then((result) => {
      if (active && result.ok) setCategories(result.data.categories)
    })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    const pending = Boolean(data && (
      data.screenshots.some((shot) => ['uploaded', 'queued', 'processing'].includes(shot.status))
      || (data.screenshots.length > 0 && !data.sales)
    ))
    if (!pending) return
    // Each poll writes an API request metric row and index entry to D1, so
    // poll less often. The page also reloads after every admin action.
    const timer = window.setInterval(() => void load(true), 15000)
    return () => window.clearInterval(timer)
  }, [data, load])

  const refresh = async () => {
    await load(true)
  }

  const processNextJob = async () => {
    setBusy('jobs')
    setMessage(null)
    const result = await adminPost<{ claimed: number; succeeded: number; failed: number }>('/api/admin/jobs/process', { limit: 1 })
    setBusy(null)
    if (!result.ok) {
      setMessage({ tone: 'error', text: result.message })
      return
    }
    setMessage({
      tone: 'info',
      text: result.data.claimed
        ? `Processed ${result.data.claimed} queued job (${result.data.succeeded} succeeded, ${result.data.failed} failed). Press again to run the next job.`
        : 'No due jobs are waiting.',
    })
    await load(true)
  }

  const saveCorrection = async () => {
    setBusy('correction')
    setMessage(null)
    const payload: Record<string, unknown> = {}
    if (correction.businessName.trim()) payload.businessName = correction.businessName.trim()
    if (correction.category) payload.category = correction.category
    if (correction.branch.trim()) payload.branch = correction.branch.trim()
    if (correction.town.trim()) payload.town = correction.town.trim()
    if (correction.county.trim()) payload.county = correction.county.trim()
    if (correction.shoppingMall.trim()) payload.shoppingMall = correction.shoppingMall.trim()
    if (correction.location.trim()) payload.location = correction.location.trim()
    if (correction.websiteUrl.trim()) payload.websiteUrl = correction.websiteUrl.trim()
    if (correction.confirmLocation) payload.confirmLocation = true
    if (!Object.keys(payload).length) {
      setBusy(null)
      setMessage({ tone: 'warn', text: 'Enter at least one correction or tick “Confirm location”.' })
      return
    }
    const result = await adminPost<{ corrected: boolean; changes: Record<string, unknown> }>(`/api/admin/leads/${leadId}/intelligence/corrections`, payload)
    setBusy(null)
    if (!result.ok) {
      setMessage({ tone: 'error', text: result.message })
      return
    }
    setMessage({ tone: 'info', text: 'Correction saved and audited. Website audit and sales preparation will refresh from the corrected data.' })
    setCorrection({ businessName: '', category: '', branch: '', town: '', county: '', shoppingMall: '', location: '', websiteUrl: '', confirmLocation: false })
    await load(true)
  }

  if (loading && !data) return <Skeleton rows={8} />
  if (!data) {
    return (
      <Notice tone="error" title="Could not load lead intelligence">
        {error ?? 'The record could not be found.'}
      </Notice>
    )
  }

  const { lead, extracted, onlinePresence, sales, latestAudit } = data
  const currentSummary = data.siblingLeads.find((entry) => entry.id === leadId)

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={statusTone(lead.status)}>{statusLabel(lead.status)}</Badge>
          {lead.locationConfirmed ? <Badge tone="green">Location confirmed</Badge> : <Badge tone="amber">Location not confirmed</Badge>}
          {lead.primaryPhone && <Badge tone="blue">{lead.primaryPhone}</Badge>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canWrite && (
            <Button variant="secondary" onClick={() => void processNextJob()} loading={busy === 'jobs'}>
              <RotateCw className="size-3.5" aria-hidden /> Process next job
            </Button>
          )}
          <Button variant="secondary" onClick={() => void refresh()}>
            <RefreshCw className="size-3.5" aria-hidden /> Refresh
          </Button>
          {compact && (
            <Link to={`/admin/leads/${leadId}/intelligence`} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 text-[13px] font-semibold text-zinc-700 hover:bg-zinc-50">
              Open full intelligence <ExternalLink className="size-3.5" aria-hidden />
            </Link>
          )}
        </div>
      </div>

      {message && <Notice tone={message.tone} title={message.tone === 'error' ? 'Action failed' : message.tone === 'warn' ? 'Nothing to save' : 'Status updated'}>{message.text}</Notice>}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Business" description="Parent brand groups branches for organisation only. Each branch/contact stays independent.">
          <dl className="space-y-1.5 text-[13px]">
            <div className="flex flex-wrap justify-between gap-2 border-b border-zinc-100 py-1.5"><dt className="text-zinc-500">Business name</dt><dd className="font-medium text-zinc-900">{lead.businessName || '—'}</dd></div>
            <div className="flex flex-wrap justify-between gap-2 border-b border-zinc-100 py-1.5"><dt className="text-zinc-500">Category</dt><dd className="font-medium text-zinc-900">{lead.categoryLabel ?? lead.category ?? '—'}</dd></div>
            <div className="flex flex-wrap justify-between gap-2 border-b border-zinc-100 py-1.5"><dt className="text-zinc-500">Parent brand</dt><dd className="font-medium text-zinc-900">{lead.parentBrandName ?? '—'}</dd></div>
            <div className="flex flex-wrap justify-between gap-2 border-b border-zinc-100 py-1.5"><dt className="text-zinc-500">Branch location</dt><dd className="text-right font-medium text-zinc-900">{lead.branch ?? '—'}</dd></div>
            <div className="flex flex-wrap justify-between gap-2 border-b border-zinc-100 py-1.5"><dt className="text-zinc-500">Town / county</dt><dd className="text-right font-medium text-zinc-900">{[lead.town, lead.county].filter(Boolean).join(', ') || '—'}</dd></div>
            <div className="flex flex-wrap justify-between gap-2 border-b border-zinc-100 py-1.5"><dt className="text-zinc-500">Shopping centre</dt><dd className="text-right font-medium text-zinc-900">{lead.shoppingMall ?? '—'}</dd></div>
            <div className="flex flex-wrap justify-between gap-2 border-b border-zinc-100 py-1.5"><dt className="text-zinc-500">Address / area</dt><dd className="text-right font-medium text-zinc-900">{lead.location || '—'}</dd></div>
            <div className="flex flex-wrap justify-between gap-2 border-b border-zinc-100 py-1.5"><dt className="text-zinc-500">Website</dt><dd className="text-right font-medium text-zinc-900">{lead.websiteUrl ? <a href={lead.websiteUrl} target="_blank" rel="noreferrer" className="break-all text-forest hover:underline">{lead.websiteUrl}</a> : 'No website URL discovered'}</dd></div>
          </dl>
          {data.business.description && <p className="mt-3 rounded-lg bg-zinc-50 p-3 text-[13px] text-zinc-700">{data.business.description}</p>}
        </Card>

        <Card title="Correct information" description="Corrections are saved to this lead only and written to the audit trail. Changing a website re-runs the audit.">
          {!canWrite ? (
            <p className="text-[13px] text-zinc-500">Read-only account. You can view corrections but not save them.</p>
          ) : (
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-[12px] font-medium text-zinc-700">Business name</span>
                  <input value={correction.businessName} onChange={(event) => setCorrection({ ...correction, businessName: event.target.value })} placeholder={lead.businessName || 'Correct name'} className={inputClass} />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[12px] font-medium text-zinc-700">Category</span>
                  <select value={correction.category} onChange={(event) => setCorrection({ ...correction, category: event.target.value })} className={inputClass}>
                    <option value="">Keep current</option>
                    {categories.map((entry) => <option key={entry.slug} value={entry.slug}>{entry.label}</option>)}
                  </select>
                </label>
                <label className="block">
                  <span className="mb-1 block text-[12px] font-medium text-zinc-700">Branch name</span>
                  <input value={correction.branch} onChange={(event) => setCorrection({ ...correction, branch: event.target.value })} placeholder={lead.branch ?? 'e.g. Kitengela'} className={inputClass} />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[12px] font-medium text-zinc-700">Town</span>
                  <input value={correction.town} onChange={(event) => setCorrection({ ...correction, town: event.target.value })} placeholder={lead.town ?? 'e.g. Nairobi'} className={inputClass} />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[12px] font-medium text-zinc-700">County</span>
                  <input value={correction.county} onChange={(event) => setCorrection({ ...correction, county: event.target.value })} placeholder={lead.county ?? 'e.g. Nairobi'} className={inputClass} />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[12px] font-medium text-zinc-700">Shopping centre / estate</span>
                  <input value={correction.shoppingMall} onChange={(event) => setCorrection({ ...correction, shoppingMall: event.target.value })} placeholder={lead.shoppingMall ?? ''} className={inputClass} />
                </label>
                <label className="block sm:col-span-2">
                  <span className="mb-1 block text-[12px] font-medium text-zinc-700">Physical address / area</span>
                  <input value={correction.location} onChange={(event) => setCorrection({ ...correction, location: event.target.value })} placeholder={lead.location || ''} className={inputClass} />
                </label>
                <label className="block sm:col-span-2">
                  <span className="mb-1 block text-[12px] font-medium text-zinc-700">Website URL</span>
                  <input value={correction.websiteUrl} onChange={(event) => setCorrection({ ...correction, websiteUrl: event.target.value })} placeholder={lead.websiteUrl ?? 'https://…'} className={inputClass} />
                </label>
              </div>
              <label className="flex items-center gap-2 text-[12.5px] text-zinc-700">
                <input type="checkbox" checked={correction.confirmLocation} onChange={(event) => setCorrection({ ...correction, confirmLocation: event.target.checked })} className="size-3.5 rounded border-zinc-300" />
                I confirm this branch/location is correct
              </label>
              <Button onClick={() => void saveCorrection()} loading={busy === 'correction'}>
                <CheckCircle2 className="size-3.5" aria-hidden /> Save correction
              </Button>
            </div>
          )}
        </Card>
      </div>

      <Card title="Screenshots" description="Every original screenshot is kept privately. Add more at any time; previous extraction results stay intact.">
        <div className="space-y-4">
          {canWrite && (
            <div className="rounded-xl border border-dashed border-zinc-300 bg-zinc-50/70 p-4">
              <p className="mb-2 text-[13px] font-semibold text-zinc-800">Add screenshots to this lead</p>
              <ScreenshotUploader leadId={leadId} canWrite={canWrite} onUploaded={() => void load(true)} />
            </div>
          )}
          {data.screenshots.length === 0 ? (
            <p className="rounded-lg bg-zinc-50 px-3 py-4 text-[13px] text-zinc-500">No screenshots uploaded for this lead yet.</p>
          ) : (
            <ul className="space-y-3">
              {data.screenshots.map((shot) => (
                <ScreenshotCard key={shot.id} leadId={leadId} shot={shot} canWrite={canWrite} onChanged={() => void load(true)} />
              ))}
            </ul>
          )}
        </div>
      </Card>

      <Card title="Extracted information" description="Combined from processed screenshots. Unclear items are flagged, never invented.">
        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-2 text-[13px]">
            <p><span className="text-zinc-500">Business names:</span> {extracted.businessNames.join(', ') || '—'}</p>
            <p><span className="text-zinc-500">Brand names:</span> {extracted.brandNames.join(', ') || '—'}</p>
            <p><span className="text-zinc-500">Categories:</span> {extracted.categories.join(', ') || '—'}</p>
            <p><span className="text-zinc-500">Descriptions:</span> {extracted.descriptions.join(' · ') || '—'}</p>
            <p><span className="text-zinc-500">Emails:</span> {extracted.emails.join(', ') || '—'}</p>
            <p><span className="text-zinc-500">Websites:</span> {extracted.websites.join(', ') || '—'}</p>
            <p><span className="text-zinc-500">Opening hours:</span> {extracted.openingHours.join(' · ') || '—'}</p>
            <p><span className="text-zinc-500">Delivery:</span> {extracted.deliveryInfo.join(' · ') || '—'}</p>
            <p><span className="text-zinc-500">Collection:</span> {extracted.collectionInfo.join(' · ') || '—'}</p>
            <p><span className="text-zinc-500">Promotions:</span> {extracted.promotions.join(' · ') || '—'}</p>
          </div>
          <div className="space-y-3">
            <div>
              <p className="text-[12px] font-semibold tracking-wide text-zinc-500 uppercase">Phone numbers ({extracted.phones.length})</p>
              {extracted.phones.length === 0 ? <p className="text-[13px] text-zinc-500">No phone numbers extracted.</p> : (
                <ul className="mt-1 space-y-1.5">
                  {extracted.phones.map((phone, index) => (
                    <li key={`${phone.phone}-${index}`} className="rounded-lg border border-zinc-200 px-2.5 py-2 text-[12.5px]">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-zinc-900">{phone.phone}</span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {phone.whatsapp && <Badge tone="green">WhatsApp visible</Badge>}
                          <Badge tone="neutral">{sourceLabel(phone.source)}</Badge>
                        </div>
                      </div>
                      {phone.branch && <p className="text-[11.5px] text-zinc-500">Branch shown: {phone.branch}</p>}
                      {phone.evidence && <p className="text-[11.5px] text-zinc-500">Evidence: “{phone.evidence}”</p>}
                      {phone.leadId ? (
                        <Link to={`/admin/leads/${phone.leadId}/intelligence`} className="text-[11.5px] font-semibold text-forest hover:underline">Open independent contact lead →</Link>
                      ) : (
                        <p className="text-[11.5px] text-amber-700">Not linked to a contact lead. Reprocess the screenshot or check the number.</p>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <p className="text-[12px] font-semibold tracking-wide text-zinc-500 uppercase">Social media</p>
              {extracted.socialProfiles.length === 0 ? <p className="text-[13px] text-zinc-500">No social profiles extracted.</p> : (
                <ul className="mt-1 space-y-1 text-[12.5px] text-zinc-700">
                  {extracted.socialProfiles.map((profile, index) => <li key={index}><span className="font-medium uppercase">{profile.platform}:</span> {profile.value}</li>)}
                </ul>
              )}
            </div>
          </div>
        </div>
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <div>
            <p className="text-[12px] font-semibold tracking-wide text-zinc-500 uppercase">Products and menu ({extracted.products.length})</p>
            {extracted.products.length === 0 ? <p className="text-[13px] text-zinc-500">No menu items extracted. The preview uses no invented products.</p> : (
              <ul className="mt-1 divide-y divide-zinc-100 rounded-lg border border-zinc-200">
                {extracted.products.map((product, index) => (
                  <li key={`${product.name}-${index}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[12.5px]">
                    <div>
                      <p className="font-medium text-zinc-900">{product.name}</p>
                      <p className="text-[11.5px] text-zinc-500">{[product.category, product.variations.length ? `Options: ${product.variations.join(', ')}` : ''].filter(Boolean).join(' · ') || 'No category shown'}</p>
                    </div>
                    <span className="font-semibold text-zinc-800">{product.price || 'Price not shown'}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <p className="text-[12px] font-semibold tracking-wide text-zinc-500 uppercase">Locations and branches ({extracted.locations.length})</p>
            {extracted.locations.length === 0 ? <p className="text-[13px] text-zinc-500">No locations extracted.</p> : (
              <ul className="mt-1 divide-y divide-zinc-100 rounded-lg border border-zinc-200 text-[12.5px]">
                {extracted.locations.map((entry, index) => (
                  <li key={index} className="px-3 py-2">
                    <p className="font-medium text-zinc-900">{[entry.branchName, entry.shoppingCentre, entry.town, entry.county].filter(Boolean).join(' · ') || 'Location text'}</p>
                    <p className="text-[11.5px] text-zinc-500">{[entry.estate || entry.neighbourhood, entry.street, entry.address].filter(Boolean).join(', ')}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
        {extracted.unclear.length > 0 && (
          <div className="mt-4 rounded-lg bg-amber-50 p-3 text-[12.5px] text-amber-900">
            <p className="font-semibold">Flagged unclear fields across screenshots</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4">
              {extracted.unclear.map((entry, index) => <li key={index}><span className="font-medium">{entry.field}:</span> {entry.issue}</li>)}
            </ul>
          </div>
        )}
      </Card>

      <Card title="Independent contact leads" description="Every distinct phone number is its own sales lead with its own permission, conversation, preview, follow-ups and conversion status.">
        {data.siblingLeads.length <= 1 ? (
          <Notice tone="info" title="Only one independent contact lead so far">
            Upload a screenshot that shows another phone number, or use the lead form to add another contact. Similar business names are never merged automatically.
          </Notice>
        ) : null}
        <div className="mt-3">
          <Table
            head={
              <tr>
                <Th>Contact lead</Th>
                <Th>Phone / branch</Th>
                <Th>Permission</Th>
                <Th>Website</Th>
                <Th>Sales</Th>
                <Th>Conversation</Th>
                <Th>Preview</Th>
              </tr>
            }
          >
            {data.siblingLeads.map((entry) => (
              <tr key={entry.id} className={entry.id === leadId ? 'bg-emerald-50/40' : ''}>
                <Td>
                  <Link to={`/admin/leads/${entry.id}/intelligence`} className="font-medium text-forest hover:underline">{entry.businessName || 'Unnamed contact'}</Link>
                  {entry.id === leadId && <span className="ml-2"><Badge tone="green">This lead</Badge></span>}
                  <p className="mt-1 text-[11px] text-zinc-500">ID {entry.id.slice(0, 8)}</p>
                </Td>
                <Td>
                  <p className="font-medium text-zinc-900">{entry.primaryPhone ?? 'No phone'}</p>
                  <p className="text-[11.5px] text-zinc-500">{[entry.branch, entry.town, entry.county].filter(Boolean).join(', ') || 'Location not confirmed'}</p>
                </Td>
                <Td>
                  <Badge tone={entry.permissionStatus === 'not_obtained' || entry.permissionStatus === 'do_not_contact' ? 'neutral' : 'green'}>{entry.permissionStatus.replace(/_/g, ' ')}</Badge>
                  <p className="mt-1 text-[11.5px] text-zinc-500">{entry.permissionChannels.join(', ') || 'No channels'}{entry.optedOut ? ' · opted out' : ''}</p>
                </Td>
                <Td>
                  {entry.websiteClassification ? <Badge tone={classificationTone(entry.websiteClassification)}>{classificationLabel(entry.websiteClassification)}</Badge> : <span className="text-[12px] text-zinc-500">Pending</span>}
                </Td>
                <Td>
                  <Badge tone={priorityTone(entry.salesPriority)}>{priorityLabel(entry.salesPriority ?? '')}</Badge>
                  <p className="mt-1 text-[11.5px] text-zinc-500">{entry.scenario ? scenarioLabel(entry.scenario) : '—'}</p>
                  {entry.conversionStatus && <p className="text-[11.5px] text-zinc-500">Conversion: {entry.conversionStatus.replace(/_/g, ' ')}</p>}
                </Td>
                <Td>
                  {entry.conversationId ? (
                    <>
                      <p className="text-[12px] font-medium text-zinc-800">{entry.conversationStatus ?? 'open'} · {entry.conversationStage ?? 'new'}</p>
                      <p className="text-[11px] text-zinc-500">ID {entry.conversationId.slice(0, 8)}</p>
                    </>
                  ) : <span className="text-[12px] text-zinc-500">No conversation</span>}
                </Td>
                <Td>
                  {entry.previewId ? (
                    <a href={entry.previewUrl ?? `/demo/${entry.previewId}`} target="_blank" rel="noreferrer" className="text-[12px] font-semibold text-forest hover:underline">Open preview ↗</a>
                  ) : <span className="text-[12px] text-zinc-500">—</span>}
                </Td>
              </tr>
            ))}
          </Table>
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Online presence">
          <div className="space-y-3 text-[13px]">
            <div>
              <p className="text-[12px] font-semibold tracking-wide text-zinc-500 uppercase">Website</p>
              {onlinePresence.websites.length ? (
                <ul className="mt-1 space-y-1">
                  {onlinePresence.websites.map((url) => <li key={url}><a href={url} target="_blank" rel="noreferrer" className="break-all text-forest hover:underline">{url}</a></li>)}
                </ul>
              ) : <p className="mt-1 text-zinc-500">No website URL discovered.</p>}
            </div>
            <div>
              <p className="text-[12px] font-semibold tracking-wide text-zinc-500 uppercase">Social profiles</p>
              {onlinePresence.social.length ? (
                <ul className="mt-1 space-y-1">
                  {onlinePresence.social.map((entry, index) => (
                    <li key={index}>
                      <span className="font-medium uppercase">{entry.kind}:</span> {entry.value.startsWith('http') ? <a href={entry.value} target="_blank" rel="noreferrer" className="break-all text-forest hover:underline">{entry.value}</a> : entry.value}
                    </li>
                  ))}
                </ul>
              ) : <p className="mt-1 text-zinc-500">No social profile discovered.</p>}
            </div>
          </div>
        </Card>

        <Card title="Sales intelligence" description="Strategy and introduction are generated from this lead's saved website audit and verified business facts.">
          {!sales ? (
            <Notice tone="info" title="Sales preparation is pending">
              The website audit, preview and introduction run in the background after screenshots finish. This panel refreshes automatically.
            </Notice>
          ) : (
            <div className="space-y-3 text-[13px]">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={priorityTone(sales.priority)}>{priorityLabel(sales.priority)}</Badge>
                <Badge tone="blue">{scenarioLabel(sales.scenario)}</Badge>
                <Badge tone={sales.outreachStatus.includes('blocked') || sales.outreachStatus === 'not_recommended' ? 'neutral' : 'green'}>{sales.outreachStatus.replace(/_/g, ' ')}</Badge>
                <Badge tone="neutral">Conversion: {sales.conversionStatus.replace(/_/g, ' ')}</Badge>
              </div>
              <div>
                <p className="text-[12px] font-semibold tracking-wide text-zinc-500 uppercase">Strategy</p>
                <p className="mt-1 text-zinc-700">{sales.strategy}</p>
              </div>
              <div>
                <p className="text-[12px] font-semibold tracking-wide text-zinc-500 uppercase">Generated introduction</p>
                <pre className="mt-1 max-h-80 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-zinc-50 p-3 font-sans text-[13px] text-zinc-800">{sales.introText || 'No introduction generated.'}</pre>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                {sales.previewId ? (
                  <a href={sales.previewUrl ?? `/demo/${sales.previewId}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 font-semibold text-forest hover:underline">
                    <Sparkles className="size-3.5" aria-hidden /> Open personalised preview {sales.previewStatus ? `(${sales.previewStatus.replace(/_/g, ' ')})` : ''} <ExternalLink className="size-3" aria-hidden />
                  </a>
                ) : <span className="text-zinc-500">No preview generated yet.</span>}
              </div>
              {latestAudit && (
                <p className="text-[12px] text-zinc-500">
                  Based on audit from {formatDateTime(latestAudit.inspectionDate, 'Africa/Nairobi')} · {classificationLabel(latestAudit.classification)}
                </p>
              )}
            </div>
          )}
        </Card>
      </div>

      <Card title="Website intelligence" description="Actual public-page inspection linked to this exact branch lead. Inaccessible sites are never classified as poor.">
        {!latestAudit ? (
          <Notice tone="info" title="Website inspection pending">
            The background job will inspect this website before preparing a sales introduction. Refresh if this message stays after processing.
          </Notice>
        ) : (
          <div className="space-y-4">
            <WebsiteAuditPanel audit={latestAudit} />
            {data.websiteAudits.length > 1 && (
              <details>
                <summary className="cursor-pointer text-[12.5px] font-semibold text-zinc-700">Earlier audits ({data.websiteAudits.length - 1})</summary>
                <ul className="mt-2 space-y-1 text-[12.5px] text-zinc-600">
                  {data.websiteAudits.slice(1).map((audit) => (
                    <li key={audit.id}>{formatDateTime(audit.inspectionDate, 'Africa/Nairobi')} · {classificationLabel(audit.classification)} · {audit.requestedUrl ?? 'no URL'}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
      </Card>

      <Card title="Communication history" description="Messages, replies and follow-ups are scoped to this contact lead only. Permission and opt-out are checked before any draft or send.">
        {data.conversations.length === 0 ? (
          <p className="rounded-lg bg-zinc-50 px-3 py-4 text-[13px] text-zinc-500">
            {sales?.outreachStatus === 'blocked_no_permission'
              ? 'No conversation exists because this contact has no recorded WhatsApp permission. A phone number in a screenshot is not consent.'
              : sales?.outreachStatus === 'not_recommended'
                ? 'No outreach is recommended for this lead because no meaningful website opportunity was found.'
                : 'No WhatsApp conversation yet.'}
          </p>
        ) : (
          <div className="space-y-4">
            {data.conversations.map((conversation) => (
              <div key={conversation.id} className="rounded-xl border border-zinc-200">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-100 bg-zinc-50/60 px-3 py-2 text-[12px]">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-zinc-900">Conversation {conversation.id.slice(0, 8)}</span>
                    <Badge tone={conversation.status === 'closed' ? 'neutral' : 'blue'}>{conversation.status}</Badge>
                    <Badge tone="neutral">{conversation.stage.replace(/_/g, ' ')}</Badge>
                    {conversation.optedOut && <Badge tone="red">Opted out</Badge>}
                  </div>
                  <span className="text-zinc-500">{conversation.jid}</span>
                </div>
                {conversation.messages.length === 0 ? (
                  <p className="px-3 py-3 text-[12.5px] text-zinc-500">No messages in this conversation yet.</p>
                ) : (
                  <ul className="divide-y divide-zinc-100">
                    {conversation.messages.map((message) => (
                      <li key={message.id} className="px-3 py-2.5 text-[12.5px]">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge tone={message.direction === 'inbound' ? 'green' : message.status === 'failed' ? 'red' : 'blue'}>{message.direction} · {messageStatusLabel(message.status)}</Badge>
                            {message.sentAt && <span className="text-[11px] text-zinc-500">sent {formatDateTime(message.sentAt, 'Africa/Nairobi')}</span>}
                          </div>
                          <span className="text-[11px] text-zinc-500">{relativeTime(message.createdAt)}</span>
                        </div>
                        <p className="mt-1 whitespace-pre-wrap break-words text-zinc-800">{message.body}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
            {data.followups.length > 0 && (
              <div>
                <p className="mb-1 text-[12px] font-semibold tracking-wide text-zinc-500 uppercase">Follow-ups (maximum two unanswered)</p>
                <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 text-[12.5px]">
                  {data.followups.map((followup) => (
                    <li key={followup.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                      <span>Follow-up {followup.sequence} · scheduled {formatDateTime(followup.scheduledAt, 'Africa/Nairobi')}</span>
                      <Badge tone={followup.status === 'cancelled' ? 'neutral' : 'amber'}>{followup.status.replace(/_/g, ' ')}</Badge>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
        {sales && Object.keys(sales.communicationSummary).length > 0 && (
          <details className="mt-3">
            <summary className="cursor-pointer text-[12.5px] font-semibold text-zinc-700">Communication metadata</summary>
            <dl className="mt-2 grid gap-1 text-[12px] sm:grid-cols-2">
              {Object.entries(sales.communicationSummary).map(([key, value]) => (
                <div key={key} className="rounded-lg bg-zinc-50 px-2.5 py-1.5">
                  <dt className="text-zinc-500">{key}</dt>
                  <dd className="break-words font-medium text-zinc-800">{typeof value === 'string' ? value : JSON.stringify(value)}</dd>
                </div>
              ))}
            </dl>
          </details>
        )}
      </Card>

      {currentSummary?.permissionStatus && (
        <p className="text-[11.5px] text-zinc-500">
          Communication permission for this contact: <span className="font-medium text-zinc-700">{currentSummary.permissionStatus.replace(/_/g, ' ')}</span>
          {currentSummary.permissionChannels.length ? ` (${currentSummary.permissionChannels.join(', ')})` : ''}. Public phone numbers never grant permission automatically.
        </p>
      )}
    </div>
  )
}

export function LeadIntelligencePage({ canWrite }: { canWrite: boolean }) {
  const { id } = useParams()
  if (!id) return null
  return (
    <div className="space-y-5">
      <PageHeader
        title="Lead intelligence"
        description="Screenshots, extracted contacts and branches, website audit, personalised preview and independent WhatsApp sales progress."
        actions={
          <Link to={`/admin/leads/${id}`} className="inline-flex h-9 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-3 text-[13px] font-semibold text-zinc-700 hover:bg-zinc-50">
            <ArrowLeft className="size-3.5" aria-hidden /> Lead record
          </Link>
        }
      />
      <LeadIntelligenceView leadId={id} canWrite={canWrite} />
    </div>
  )
}

export function LeadIntelligenceSummaryLink({ leadId }: { leadId: string }) {
  return (
    <Link to={`/admin/leads/${leadId}/intelligence`} className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-forest hover:underline">
      <Brain className="size-3.5" aria-hidden /> Screenshot intelligence &amp; website audit
    </Link>
  )
}
