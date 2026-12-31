import { Archive, ArrowLeft, CheckCircle2, ExternalLink, Pencil, RotateCcw, ShieldCheck, XCircle } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router'

import {
  BUSINESS_MODELS,
  FACT_KEYS,
  LEAD_STATUSES,
  PERMISSION_CHANNELS,
  PERMISSION_METHODS,
  PERMISSION_STATUSES,
  VERIFICATION_LEVELS,
  WEBSITE_STATUSES,
  permissionAllowsOutreach,
  statusLabel,
  statusTone,
  type LeadDetail,
  type PermissionChannel,
  type PermissionStatus,
} from '../../shared/leads'
import { Badge, Button, Card, Notice, PageHeader, Skeleton } from '../components/ui'
import { AttachmentManager } from '../components/AttachmentManager'
import { ResearchPanel } from '../components/ResearchPanel'
import { LeadIntelligenceView } from '../components/LeadIntelligence'
import { adminGet, adminPost, formatDateTime, relativeTime } from '../lib/api'

const inputClass =
  'h-9 w-full rounded-lg border border-zinc-300 bg-white px-2.5 text-[13px] text-zinc-900 outline-none focus:border-forest focus:ring-2 focus:ring-forest/15'
const areaClass =
  'w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-2 text-[13px] text-zinc-900 outline-none focus:border-forest focus:ring-2 focus:ring-forest/15'

interface ActivityEntry {
  id: string
  action: string
  outcome: string
  actorEmail: string | null
  metadata: Record<string, unknown>
  createdAt: string
}

const factLabel = (key: string) => FACT_KEYS.find((fact) => fact.key === key)?.label ?? key
const verificationLabel = (value: string) => VERIFICATION_LEVELS.find((entry) => entry.value === value)?.label ?? value
const websiteLabel = (value: string) => WEBSITE_STATUSES.find((entry) => entry.value === value)?.label ?? value

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-2 border-b border-zinc-100 py-2 text-[13px] last:border-0">
      <dt className="text-zinc-500">{label}</dt>
      <dd className="max-w-[65%] text-right font-medium text-zinc-900">{children}</dd>
    </div>
  )
}

export function LeadDetailPage({ canWrite }: { canWrite: boolean }) {
  const { id } = useParams()
  const [lead, setLead] = useState<LeadDetail | null>(null)
  const [activity, setActivity] = useState<ActivityEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const [status, setStatus] = useState<string>('')
  const [statusMessage, setStatusMessage] = useState<string | null>(null)

  const [permissionOpen, setPermissionOpen] = useState(false)
  const [permissionStatus, setPermissionStatus] = useState<PermissionStatus>('not_obtained')
  const [permissionChannels, setPermissionChannels] = useState<PermissionChannel[]>([])
  const [permissionMethod, setPermissionMethod] = useState('')
  const [permissionDate, setPermissionDate] = useState('')
  const [permissionEvidence, setPermissionEvidence] = useState('')
  const [permissionWithdrawn, setPermissionWithdrawn] = useState(false)
  const [permissionError, setPermissionError] = useState<string | null>(null)

  const [note, setNote] = useState('')
  const [noteBusy, setNoteBusy] = useState(false)

  const reload = () => {
    if (!id) return
    setLoading(true)
    Promise.all([adminGet<{ lead: LeadDetail }>(`/api/admin/leads/${id}`), adminGet<{ activity: ActivityEntry[] }>(`/api/admin/leads/${id}/activity`)]).then(
      ([leadResult, activityResult]) => {
        setLoading(false)
        if (!leadResult.ok) {
          setError(leadResult.message)
          return
        }
        const next = leadResult.data.lead
        setLead(next)
        setStatus(next.status)
        setPermissionStatus(next.permission.status)
        setPermissionChannels(next.permission.channels)
        setPermissionMethod(next.permission.method ?? '')
        setPermissionDate(next.permission.obtainedAt ? next.permission.obtainedAt.slice(0, 10) : '')
        setPermissionEvidence(next.permission.evidence ?? '')
        setPermissionWithdrawn(Boolean(next.permission.withdrawnAt))
        if (activityResult.ok) setActivity(activityResult.data.activity)
      },
    )
  }

  useEffect(reload, [id])

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton rows={6} />
      </div>
    )
  }

  if (!lead) {
    return (
      <div className="space-y-4">
        <PageHeader title="Lead not found" description={error ?? 'That lead does not exist, or you no longer have access to it.'} />
        <Link to="/admin/leads" className="inline-flex items-center gap-2 text-[13px] font-semibold text-forest hover:underline">
          <ArrowLeft className="size-3.5" aria-hidden /> Back to leads
        </Link>
      </div>
    )
  }

  const changeStatus = async () => {
    setBusy(true)
    setStatusMessage(null)
    const result = await adminPost(`/api/admin/leads/${lead.id}/status`, { status })
    setBusy(false)
    if (!result.ok) {
      setStatusMessage(result.message)
      return
    }
    reload()
  }

  const toggleArchive = async () => {
    setBusy(true)
    const result = await adminPost(`/api/admin/leads/${lead.id}/${lead.archivedAt ? 'restore' : 'archive'}`, {})
    setBusy(false)
    if (!result.ok) {
      setStatusMessage(result.message)
      return
    }
    reload()
  }

  const savePermission = async () => {
    setPermissionError(null)
    setBusy(true)
    const result = await adminPost(`/api/admin/leads/${lead.id}/permission`, {
      status: permissionStatus,
      channels: permissionChannels,
      obtainedAt: permissionDate || null,
      method: permissionMethod || null,
      evidence: permissionEvidence || null,
      withdrawn: permissionWithdrawn,
    })
    if (!result.ok) {
      setPermissionError(result.message)
      setBusy(false)
      return
    }
    setPermissionOpen(false)
    reload()
    setBusy(false)
  }

  const addNote = async () => {
    if (!note.trim()) return
    setNoteBusy(true)
    const result = await adminPost(`/api/admin/leads/${lead.id}/notes`, { body: note.trim(), kind: 'research' })
    setNoteBusy(false)
    if (!result.ok) {
      setPermissionError(result.message)
      setBusy(false)
      return
    }
    setNote('')
    reload()
  }

  const permissionAllows = permissionAllowsOutreach(lead.permission.status, lead.permission.channels, lead.permission.withdrawnAt)

  return (
    <div className="space-y-5">
      <PageHeader
        title={lead.businessName || 'Untitled draft'}
        description={`${lead.categoryLabel ?? 'Uncategorised'}${lead.branch ? ` · ${lead.branch}` : ''}${lead.town ? ` · ${lead.town}` : ''}`}
        badge={
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={statusTone(lead.status)}>{statusLabel(lead.status)}</Badge>
            {lead.qualification === 'qualified' ? <Badge tone="green">Qualified</Badge> : <Badge tone="amber">Incomplete</Badge>}
            {lead.outreachReady && <Badge tone="green">Outreach ready</Badge>}
            {lead.archivedAt && <Badge tone="neutral">Archived</Badge>}
          </div>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link to="/admin/leads" className="inline-flex h-9 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-3 text-[13px] font-semibold text-zinc-700 hover:bg-zinc-50">
              <ArrowLeft className="size-3.5" aria-hidden /> Leads
            </Link>
            {canWrite && (
              <>
                <Link
                  to={`/admin/leads/${lead.id}/edit`}
                  className="inline-flex h-9 items-center gap-2 rounded-lg bg-forest px-3.5 text-[13px] font-semibold text-white hover:bg-forest-2"
                >
                  <Pencil className="size-3.5" aria-hidden /> Edit lead
                </Link>
                <Button variant="secondary" onClick={() => void toggleArchive()} loading={busy}>
                  {lead.archivedAt ? <RotateCcw className="size-3.5" aria-hidden /> : <Archive className="size-3.5" aria-hidden />}
                  {lead.archivedAt ? 'Restore' : 'Archive'}
                </Button>
              </>
            )}
          </div>
        }
      />

      {statusMessage && (
        <Notice tone="warn" title="Status not changed">
          {statusMessage}
        </Notice>
      )}

      {canWrite && (
        <Card title="Lead status" description="Readiness is enforced on the server: qualification needs a name, location and one channel; outreach needs documented permission.">
          <div className="flex flex-wrap items-center gap-2">
            <select value={status} onChange={(event) => setStatus(event.target.value)} aria-label="Change status" className={`${inputClass} w-auto`}>
              {LEAD_STATUSES.filter((entry) => entry.value !== 'archived').map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {entry.label}
                </option>
              ))}
            </select>
            <Button onClick={() => void changeStatus()} loading={busy} disabled={status === lead.status}>
              Apply status
            </Button>
            <span className="text-[12px] text-zinc-500">
              Currently <span className="font-medium text-zinc-700">{statusLabel(lead.status)}</span>
            </span>
          </div>
        </Card>
      )}

      <div className="grid gap-5 lg:grid-cols-2">
        <Card title="Business" description="Classification is data, not a separate system: every food business shares this record.">
          <dl>
            <Row label="Category">{lead.categoryLabel ?? '—'}</Row>
            <Row label="Subcategory">{lead.subcategory ?? '—'}</Row>
            <Row label="Business model">{BUSINESS_MODELS.find((entry) => entry.value === lead.businessModel)?.label ?? '—'}</Row>
            <Row label="Priority">{lead.priority}</Row>
            <Row label="Information reliability">{verificationLabel(lead.verification)}</Row>
          </dl>
          {lead.description && <p className="mt-3 rounded-lg bg-zinc-50 p-3 text-[13px] leading-relaxed text-zinc-700">{lead.description}</p>}
          {lead.offeringLabels.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {lead.offeringLabels.map((offering) => (
                <span key={offering} className="rounded-full bg-zinc-100 px-2.5 py-1 text-[11.5px] font-medium text-zinc-700">
                  {offering}
                </span>
              ))}
            </div>
          )}
        </Card>

        <Card title="Contact" description="Every channel is kept separately. A public number is not automatically a WhatsApp number.">
          {lead.channels.length === 0 ? (
            <p className="text-[13px] text-zinc-500">No contact channels recorded yet.</p>
          ) : (
            <ul className="space-y-2">
              {lead.channels.map((channel) => (
                <li key={channel.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-200 px-3 py-2">
                  <div className="min-w-0">
                    <p className="text-[11px] font-semibold tracking-wide text-zinc-500 uppercase">{channel.kind}</p>
                    <p className="truncate text-[13px] text-zinc-900">{channel.value}</p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {channel.shopLabel && <Badge tone="blue">{channel.shopLabel}</Badge>}
                    {channel.isPrimary && <Badge tone="blue">Primary</Badge>}
                    {channel.kind === 'whatsapp' && <Badge tone={channel.verified ? 'green' : 'amber'}>{channel.verified ? 'Confirmed' : 'Unconfirmed'}</Badge>}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {lead.contacts.length > 0 && (
            <div className="mt-3 space-y-1 border-t border-zinc-100 pt-3 text-[13px]">
              {lead.contacts.map((contact) => (
                <p key={contact.id}>
                  <span className="font-medium text-zinc-900">{contact.name}</span>
                  {contact.position ? ` · ${contact.position}` : ''}
                  {contact.phone ? ` · ${contact.phone}` : ''}
                  {contact.email ? ` · ${contact.email}` : ''}
                </p>
              ))}
            </div>
          )}
        </Card>

        <Card title="Location">
          <dl>
            <Row label="Location">{lead.location || '—'}</Row>
            <Row label="Town / city">{lead.town ?? '—'}</Row>
            <Row label="County">{lead.county ?? '—'}</Row>
            <Row label="Shopping mall">{lead.shoppingMall ?? '—'}</Row>
            <Row label="Branch">{lead.branch ?? '—'}</Row>
            <Row label="Google Maps">
              {lead.mapsUrl ? (
                <a href={lead.mapsUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-forest hover:underline">
                  Open <ExternalLink className="size-3" aria-hidden />
                </a>
              ) : (
                '—'
              )}
            </Row>
          </dl>
        </Card>

        <Card title="Website and digital presence">
          <dl>
            <Row label="Website status">
              <Badge tone={lead.websiteStatus === 'none' ? 'green' : lead.websiteStatus === 'needs_improvement' ? 'amber' : 'neutral'}>{websiteLabel(lead.websiteStatus)}</Badge>
            </Row>
            <Row label="Website">
              {lead.websiteUrl ? (
                <a href={lead.websiteUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-forest hover:underline">
                  {lead.websiteDomain ?? 'website'} <ExternalLink className="size-3" aria-hidden />
                </a>
              ) : (
                '—'
              )}
            </Row>
          </dl>
          {lead.websiteIssues.length > 0 && (
            <ul className="mt-3 list-disc space-y-1 pl-5 text-[13px] text-zinc-700">
              {lead.websiteIssues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <ResearchPanel lead={lead} canWrite={canWrite} />

      <div className="space-y-3 border-t border-zinc-200 pt-5">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="text-[17px] font-semibold text-zinc-900">Screenshots, contacts, website audit &amp; sales automation</h2>
            <p className="mt-0.5 text-[13px] text-zinc-500">Add screenshots, review extracted phone numbers and independent branch leads, inspect the saved website audit, preview link and WhatsApp conversation history.</p>
          </div>
          <Link to={`/admin/leads/${lead.id}/intelligence`} className="inline-flex h-9 items-center rounded-lg border border-zinc-300 bg-white px-3 text-[13px] font-semibold text-zinc-700 hover:bg-zinc-50">
            Open full intelligence page
          </Link>
        </div>
        <LeadIntelligenceView leadId={lead.id} canWrite={canWrite} compact />
      </div>

      <Card
        title="Communication permission"
        description="Separate from qualification. Nothing is sent in this stage; permission is only recorded."
        action={
          canWrite ? (
            <Button variant="secondary" onClick={() => setPermissionOpen((open) => !open)}>
              {permissionOpen ? 'Close' : 'Record permission'}
            </Button>
          ) : undefined
        }
      >
        <div className="flex flex-wrap items-center gap-3">
          <Badge tone={lead.permission.status === 'do_not_contact' ? 'red' : lead.permission.status === 'not_obtained' ? 'neutral' : 'green'}>
            {PERMISSION_STATUSES.find((entry) => entry.value === lead.permission.status)?.label ?? lead.permission.status}
          </Badge>
          {permissionAllows ? (
            <span className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-emerald-700">
              <CheckCircle2 className="size-4" aria-hidden /> Marketing contact allowed for {lead.permission.channels.join(', ') || 'the recorded channel'}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-[12.5px] text-zinc-500">
              <XCircle className="size-4" aria-hidden /> No marketing permission — outreach readiness stays blocked
            </span>
          )}
          {lead.permission.withdrawnAt && <Badge tone="red">Withdrawn</Badge>}
        </div>
        <dl className="mt-3">
          <Row label="Obtained">{lead.permission.obtainedAt ? formatDateTime(lead.permission.obtainedAt, 'Africa/Nairobi') : '—'}</Row>
          <Row label="Method">{lead.permission.method ?? '—'}</Row>
          <Row label="Evidence">{lead.permission.evidence ?? '—'}</Row>
        </dl>

        {permissionOpen && canWrite && (
          <div className="mt-4 space-y-3 rounded-xl border border-zinc-200 bg-zinc-50/70 p-4">
            {permissionError && <p className="text-[12.5px] text-red-600">{permissionError}</p>}
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block text-[12px] font-medium text-zinc-700">Status</span>
                <select value={permissionStatus} onChange={(event) => setPermissionStatus(event.target.value as PermissionStatus)} aria-label="Permission status" className={inputClass}>
                  {PERMISSION_STATUSES.map((entry) => (
                    <option key={entry.value} value={entry.value}>
                      {entry.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="mb-1 block text-[12px] font-medium text-zinc-700">Date obtained</span>
                <input type="date" value={permissionDate} onChange={(event) => setPermissionDate(event.target.value)} aria-label="Permission date" className={inputClass} />
              </label>
              <label className="block">
                <span className="mb-1 block text-[12px] font-medium text-zinc-700">How it was obtained</span>
                <input value={permissionMethod} onChange={(event) => setPermissionMethod(event.target.value)} list="permission-methods-detail" aria-label="Permission method" className={inputClass} />
                <datalist id="permission-methods-detail">
                  {PERMISSION_METHODS.map((method) => (
                    <option key={method} value={method} />
                  ))}
                </datalist>
              </label>
              <div>
                <span className="mb-1 block text-[12px] font-medium text-zinc-700">Approved channels</span>
                <div className="flex flex-wrap gap-2">
                  {PERMISSION_CHANNELS.map((channel) => (
                    <label key={channel} className="flex items-center gap-1.5 text-[12.5px] text-zinc-700">
                      <input
                        type="checkbox"
                        checked={permissionChannels.includes(channel)}
                        onChange={() =>
                          setPermissionChannels((current) =>
                            current.includes(channel) ? current.filter((entry) => entry !== channel) : [...current, channel],
                          )
                        }
                        className="size-3.5 rounded border-zinc-300"
                      />
                      {channel}
                    </label>
                  ))}
                </div>
              </div>
            </div>
            <label className="block">
              <span className="mb-1 block text-[12px] font-medium text-zinc-700">Evidence or notes</span>
              <textarea value={permissionEvidence} onChange={(event) => setPermissionEvidence(event.target.value)} rows={2} aria-label="Permission evidence" className={areaClass} />
            </label>
            <label className="flex items-center gap-2 text-[12.5px] text-zinc-700">
              <input type="checkbox" checked={permissionWithdrawn} onChange={(event) => setPermissionWithdrawn(event.target.checked)} className="size-3.5 rounded border-zinc-300" />
              Permission was withdrawn
            </label>
            <div className="flex justify-end">
              <Button loading={busy} onClick={() => void savePermission()}>
                <ShieldCheck className="size-3.5" aria-hidden /> Save permission
              </Button>
            </div>
          </div>
        )}
      </Card>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card title="Photographs and attachments" description="Stored privately; only administrators can open these files.">
          <AttachmentManager leadId={lead.id} attachments={lead.attachments} canWrite={canWrite} onChanged={reload} />
        </Card>

        <Card title="Research notes and sources">
          <dl>
            <Row label="Discovered via">{lead.sources.join(', ') || '—'}</Row>
            <Row label="Source URL">
              {lead.sourceUrl ? (
                <a href={lead.sourceUrl} target="_blank" rel="noreferrer" className="text-forest hover:underline">
                  Open source
                </a>
              ) : (
                '—'
              )}
            </Row>
            <Row label="Physically visited">{lead.physicallyVisited ? 'Yes' : 'No'}</Row>
            <Row label="Someone contacted">{lead.contacted ? 'Yes' : 'No'}</Row>
          </dl>

          {lead.facts.length > 0 && (
            <ul className="mt-3 space-y-1.5 border-t border-zinc-100 pt-3 text-[13px]">
              {lead.facts.map((fact) => (
                <li key={fact.id} className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-zinc-500">{factLabel(fact.key)}</span>
                  <span className="text-right">
                    <span className="font-medium text-zinc-900">{fact.value}</span>
                    <span className="ml-2 text-[11px] text-zinc-500">({verificationLabel(fact.provenance)})</span>
                  </span>
                </li>
              ))}
            </ul>
          )}

          {canWrite && (
            <div className="mt-4 border-t border-zinc-100 pt-3">
              <label className="block">
                <span className="mb-1 block text-[12px] font-medium text-zinc-700">Add a research note</span>
                <textarea value={note} onChange={(event) => setNote(event.target.value)} rows={2} className={areaClass} placeholder="What you observed or were told." />
              </label>
              <div className="mt-2 flex justify-end">
                <Button variant="secondary" onClick={() => void addNote()} loading={noteBusy} disabled={!note.trim()}>
                  Add note
                </Button>
              </div>
            </div>
          )}

          {lead.notes.length > 0 && (
            <ul className="mt-3 space-y-2 border-t border-zinc-100 pt-3">
              {lead.notes.map((entry) => (
                <li key={entry.id} className="rounded-lg bg-zinc-50 p-3 text-[12.5px] text-zinc-700">
                  <p className="whitespace-pre-wrap">{entry.body}</p>
                  <p className="mt-1 text-[11px] text-zinc-500">
                    {entry.kind} · {relativeTime(entry.createdAt)}
                    {entry.source ? ` · ${entry.source}` : ''}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card title="Activity history" description="Every lead change is appended to the platform audit log.">
        {activity.length === 0 ? (
          <p className="text-[13px] text-zinc-500">No activity recorded for this lead yet.</p>
        ) : (
          <ul className="divide-y divide-zinc-100">
            {activity.map((entry) => (
              <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-[12.5px]">
                <div>
                  <p className="font-medium text-zinc-900">{entry.action.replace(/\./g, ' · ').replace(/^lead · /, '')}</p>
                  <p className="text-[11.5px] text-zinc-500">{entry.actorEmail ?? 'system'}</p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge tone={entry.outcome === 'denied' ? 'red' : entry.outcome === 'failure' ? 'amber' : 'green'}>{entry.outcome}</Badge>
                  <span className="text-zinc-500">{formatDateTime(entry.createdAt, 'Africa/Nairobi')}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <p className="text-[11.5px] text-zinc-500">
        Created {formatDateTime(lead.createdAt, 'Africa/Nairobi')} · Updated {relativeTime(lead.updatedAt)} · No messages are sent from this stage.
      </p>
    </div>
  )
}
