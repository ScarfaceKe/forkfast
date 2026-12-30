import { ArrowLeft, Copy, Save, ShieldAlert } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router'

import {
  BUSINESS_MODELS,
  FACT_KEYS,
  LEAD_STATUSES,
  PERMISSION_CHANNELS,
  PERMISSION_METHODS,
  PERMISSION_STATUSES,
  RESEARCH_SOURCES,
  VERIFICATION_LEVELS,
  WEBSITE_ISSUES,
  WEBSITE_STATUSES,
  emptyLeadInput,
  statusLabel,
  type BusinessModel,
  type ChannelKind,
  type DuplicateCandidate,
  type LeadDetail,
  type LeadInput,
  type LeadMetaResponse,
  type LeadStatus,
  type PermissionChannel,
  type PermissionInput,
  type PermissionStatus,
  type VerificationLevel,
  type WebsiteStatus,
} from '../../shared/leads'
import { Badge, Button, Card, Notice, PageHeader } from '../components/ui'
import { AttachmentManager } from '../components/AttachmentManager'
import { ScreenshotIntakeForm } from '../components/ScreenshotIntake'
import { adminGet, adminPost, adminPut } from '../lib/api'
import { useAdminQuery } from '../lib/use-api'

const inputClass =
  'h-9 w-full rounded-lg border border-zinc-300 bg-white px-2.5 text-[13px] text-zinc-900 outline-none placeholder:text-zinc-400 focus:border-forest focus:ring-2 focus:ring-forest/15'
const areaClass =
  'w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-2 text-[13px] text-zinc-900 outline-none placeholder:text-zinc-400 focus:border-forest focus:ring-2 focus:ring-forest/15'

function Field({ label, error, hint, children, className }: { label: string; error?: string; hint?: string; children: ReactNode; className?: string }) {
  return (
    <label className={`block ${className ?? ''}`}>
      <span className="mb-1 block text-[12.5px] font-medium text-zinc-700">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11.5px] text-zinc-500">{hint}</span>}
      {error && <span className="mt-1 block text-[11.5px] font-medium text-red-600">{error}</span>}
    </label>
  )
}

function Check({ checked, onChange, label }: { checked: boolean; onChange: (value: boolean) => void; label: string }) {
  return (
    <label className="flex items-center gap-2 rounded-lg border border-zinc-200 px-2.5 py-1.5 text-[12.5px] text-zinc-700 hover:bg-zinc-50">
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} className="size-3.5 rounded border-zinc-300" />
      {label}
    </label>
  )
}

const emptyPermission: PermissionInput = { status: 'not_obtained', channels: [], obtainedAt: null, method: null, evidence: null, withdrawn: false }
const emptyFact = () => ({ value: '', provenance: 'unverified' as VerificationLevel, sourceUrl: '' })

export function LeadFormPage({ canWrite }: { canWrite: boolean }) {
  const { id } = useParams()
  const navigate = useNavigate()
  const meta = useAdminQuery<LeadMetaResponse>('/api/admin/leads/meta')

  // A new lead starts as New; "Save draft" deliberately sets Draft instead.
  const [input, setInput] = useState<LeadInput>({ ...emptyLeadInput(), status: 'new' })
  const [permission, setPermission] = useState<PermissionInput>(emptyPermission)
  const [permissionDirty, setPermissionDirty] = useState(false)
  const [facts, setFacts] = useState<Record<string, { value: string; provenance: VerificationLevel; sourceUrl: string }>>({})
  const [attachments, setAttachments] = useState<LeadDetail['attachments']>([])
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [duplicates, setDuplicates] = useState<DuplicateCandidate[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [loading, setLoading] = useState(Boolean(id))
  const [entryMode, setEntryMode] = useState<'screenshots' | 'manual'>('screenshots')

  const load = () => {
    if (!id) return
    setLoading(true)
    adminGet<{ lead: LeadDetail }>(`/api/admin/leads/${id}`).then((result) => {
      setLoading(false)
      if (!result.ok) {
        setError(result.message)
        return
      }
      const lead = result.data.lead
      setInput({
        businessName: lead.businessName,
        category: lead.category,
        subcategory: lead.subcategory,
        description: lead.description,
        businessModel: lead.businessModel,
        offerings: lead.offerings,
        location: lead.location,
        town: lead.town,
        county: lead.county,
        shoppingMall: lead.shoppingMall,
        branch: lead.branch,
        mapsUrl: lead.mapsUrl,
        websiteUrl: lead.websiteUrl,
        websiteStatus: lead.websiteStatus,
        websiteIssues: lead.websiteIssues,
        channels: lead.channels.map((channel) => ({ kind: channel.kind, value: channel.value, isPrimary: channel.isPrimary, verified: channel.verified })),
        contacts: lead.contacts.map((contact) => ({
          name: contact.name,
          position: contact.position,
          phone: contact.phone,
          email: contact.email,
          preferredChannel: contact.preferredChannel,
        })),
        sources: lead.sources,
        sourceUrl: lead.sourceUrl,
        verification: lead.verification,
        physicallyVisited: lead.physicallyVisited,
        contacted: lead.contacted,
        facts: [],
        notes: '',
        status: lead.status,
        priority: lead.priority,
      })
      setFacts(
        Object.fromEntries(
          lead.facts.map((fact) => [fact.key, { value: fact.value, provenance: fact.provenance, sourceUrl: fact.sourceUrl ?? '' }]),
        ),
      )
      setPermission({
        status: lead.permission.status,
        channels: lead.permission.channels,
        obtainedAt: lead.permission.obtainedAt,
        method: lead.permission.method,
        evidence: lead.permission.evidence,
        withdrawn: Boolean(lead.permission.withdrawnAt),
      })
      setAttachments(lead.attachments)
    })
  }

  useEffect(load, [id])

  const set = (patch: Partial<LeadInput>) => setInput((previous) => ({ ...previous, ...patch }))
  const setPermissionField = (patch: Partial<PermissionInput>) => {
    setPermissionDirty(true)
    setPermission((previous) => ({ ...previous, ...patch }))
  }

  const updateChannel = (index: number, patch: Partial<LeadInput['channels'][number]>) =>
    set({ channels: input.channels.map((channel, position) => (position === index ? { ...channel, ...patch } : channel)) })
  const addChannel = (kind: ChannelKind) => set({ channels: [...input.channels, { kind, value: '', verified: false }] })
  const removeChannel = (index: number) => set({ channels: input.channels.filter((_, position) => position !== index) })

  const socialKinds: ChannelKind[] = ['instagram', 'facebook', 'tiktok']
  const contactKinds: ChannelKind[] = ['phone', 'whatsapp', 'email', 'website']
  const contacts = input.contacts.length ? input.contacts : [{ name: '', position: '', phone: '', email: '', preferredChannel: '' }]
  const updateContact = (index: number, patch: Partial<LeadInput['contacts'][number]>) =>
    set({ contacts: contacts.map((contact, position) => (position === index ? { ...contact, ...patch } : contact)) })

  const subcategories = (meta.data?.subcategories ?? []).filter((entry) => entry.parentSlug === input.category)

  const toggle = (list: string[], value: string): string[] => (list.includes(value) ? list.filter((entry) => entry !== value) : [...list, value])

  const save = async (statusOverride?: LeadStatus, acknowledge = false) => {
    if (!canWrite) return
    setSaving(true)
    setError(null)
    setFieldErrors({})
    setDuplicates(null)

    const body: LeadInput = {
      ...input,
      status: statusOverride ?? input.status,
      duplicateAcknowledged: acknowledge,
      facts: Object.entries(facts)
        .filter(([, fact]) => fact.value.trim())
        .map(([key, fact]) => ({ key, value: fact.value.trim(), provenance: fact.provenance, sourceUrl: fact.sourceUrl || null })),
    }

    const result = id
      ? await adminPut<{ lead: LeadDetail }>(`/api/admin/leads/${id}`, body)
      : await adminPost<{ lead: LeadDetail }>('/api/admin/leads', body)

    if (!result.ok) {
      setSaving(false)
      if (result.status === 409) {
        const details = result.details as { candidates?: DuplicateCandidate[] } | undefined
        setDuplicates(details?.candidates ?? [])
        return
      }
      if (result.status === 422) {
        const details = result.details as { fieldErrors?: Record<string, string> } | undefined
        setFieldErrors(details?.fieldErrors ?? {})
      }
      setError(result.message)
      return
    }

    const saved = result.data.lead
    if (permissionDirty) {
      const permissionResult = await adminPost(`/api/admin/leads/${saved.id}/permission`, permission)
      if (!permissionResult.ok) {
        setSaving(false)
        setError(`Lead saved, but the communication permission was not: ${permissionResult.message}`)
        return
      }
    }
    setSaving(false)
    navigate(`/admin/leads/${saved.id}`)
  }

  if (loading) return <p className="text-[13px] text-zinc-500">Loading lead…</p>

  return (
    <div className="space-y-5">
      <PageHeader
        title={id ? 'Edit lead' : 'New lead'}
        description={
          id
            ? 'Changes are audited. Communication permission is stored separately from qualification.'
            : 'Submit screenshots for AI reading, or enter one business manually. Save a draft at any time — name, location and one confirmed channel are only required to move past research.'
        }
        actions={
          <Link to={id ? `/admin/leads/${id}` : '/admin/leads'} className="inline-flex h-9 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-3.5 text-[13px] font-semibold text-zinc-700 hover:bg-zinc-50">
            <ArrowLeft className="size-3.5" aria-hidden /> Back
          </Link>
        }
      />

      {!id && (
        <div role="tablist" aria-label="Lead submission method" className="inline-flex rounded-xl border border-zinc-200 bg-white p-1">
          <button
            type="button"
            role="tab"
            aria-selected={entryMode === 'screenshots'}
            onClick={() => setEntryMode('screenshots')}
            className={`h-8 rounded-lg px-3 text-[12.5px] font-semibold ${entryMode === 'screenshots' ? 'bg-forest text-white' : 'text-zinc-600 hover:bg-zinc-50'}`}
          >
            Upload screenshots
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={entryMode === 'manual'}
            onClick={() => setEntryMode('manual')}
            className={`h-8 rounded-lg px-3 text-[12.5px] font-semibold ${entryMode === 'manual' ? 'bg-forest text-white' : 'text-zinc-600 hover:bg-zinc-50'}`}
          >
            Manual entry
          </button>
        </div>
      )}

      {!id && entryMode === 'screenshots' ? (
        <Card
          title="Submit screenshots"
          description="Pick one or several screenshots from your phone gallery or computer. My Restaurant stores each original, reads it with vision, creates one independent lead per phone number, inspects any website and prepares a personalised preview."
        >
          <ScreenshotIntakeForm canWrite={canWrite} />
        </Card>
      ) : (
        <>
      {error && (
        <Notice tone="error" title="Could not save">
          {error}
        </Notice>
      )}

      {Object.keys(fieldErrors).length > 0 && (
        <Notice tone="error" title="Please fix these fields">
          <ul className="list-disc space-y-1 pl-4">
            {Object.entries(fieldErrors).map(([field, message]) => (
              <li key={field}>
                <span className="font-medium">{field.replace(/\./g, ' · ')}</span>: {message}
              </li>
            ))}
          </ul>
        </Notice>
      )}

      {duplicates && duplicates.length > 0 && (
        <div className="rounded-2xl border border-amber-300 bg-amber-50 p-5">
          <p className="flex items-center gap-2 text-[14px] font-semibold text-amber-900">
            <ShieldAlert className="size-4" aria-hidden /> Possible duplicate
          </p>
          <p className="mt-1 text-[13px] text-amber-900">
            These businesses already exist and look similar. A different branch is a separate record — only continue if it really is a different business or outlet.
          </p>
          <ul className="mt-3 space-y-2">
            {duplicates.map((candidate) => (
              <li key={candidate.id} className="rounded-xl border border-amber-200 bg-white px-3 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Link to={`/admin/leads/${candidate.id}`} className="text-[13px] font-semibold text-zinc-900 hover:underline">
                    {candidate.businessName}
                  </Link>
                  <Badge tone="amber">{statusLabel(candidate.status)}</Badge>
                  <span className="text-[12px] text-zinc-500">{[candidate.town, candidate.branch].filter(Boolean).join(' · ')}</span>
                </div>
                <p className="mt-1 text-[12px] text-amber-800">{candidate.reasons.join(' · ')}</p>
              </li>
            ))}
          </ul>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button onClick={() => void save(undefined, true)} loading={saving}>
              <Copy className="size-3.5" aria-hidden /> This is a different business or branch — save anyway
            </Button>
            <Button variant="secondary" onClick={() => setDuplicates(null)}>
              Let me check the existing record
            </Button>
          </div>
        </div>
      )}

      <div className="sticky top-14 z-20 -mx-1 flex flex-wrap items-center gap-2 rounded-xl border border-zinc-200 bg-white/95 px-3 py-2.5 shadow-sm backdrop-blur">
        <label className="flex items-center gap-2 text-[12.5px] text-zinc-600">
          Status
          <select
            value={input.status}
            onChange={(event) => set({ status: event.target.value as LeadStatus })}
            className={`${inputClass} w-auto`}
            aria-label="Lead status"
          >
            {LEAD_STATUSES.filter((entry) => entry.value !== 'archived').map((entry) => (
              <option key={entry.value} value={entry.value}>
                {entry.label}
              </option>
            ))}
          </select>
        </label>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={() => void save('draft')} loading={saving} disabled={!canWrite || saving}>
            Save draft
          </Button>
          <Button onClick={() => void save()} loading={saving} disabled={!canWrite}>
            <Save className="size-3.5" aria-hidden /> Save lead
          </Button>
        </div>
      </div>

      <Card title="A — Business information" description="One flexible section for every suitable food business: restaurants, takeaways, bakeries and cake studios.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Business name" error={fieldErrors.businessName} hint="Not required for a draft.">
            <input value={input.businessName} onChange={(event) => set({ businessName: event.target.value })} className={inputClass} placeholder="e.g. Sweet Layers Cake Studio" />
          </Field>
          <Field label="Business category">
            <select
              value={input.category ?? ''}
              onChange={(event) => set({ category: event.target.value || null, subcategory: null })}
              className={inputClass}
            >
              <option value="">Choose a category</option>
              {(meta.data?.categories ?? []).map((entry) => (
                <option key={entry.slug} value={entry.slug}>
                  {entry.label}
                </option>
              ))}
            </select>
          </Field>
          {subcategories.length > 0 && (
            <Field label="Subcategory">
              <select value={input.subcategory ?? ''} onChange={(event) => set({ subcategory: event.target.value || null })} className={inputClass}>
                <option value="">Choose a subcategory</option>
                {subcategories.map((entry) => (
                  <option key={entry.slug} value={entry.slug}>
                    {entry.label}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field label="Business model">
            <select value={input.businessModel} onChange={(event) => set({ businessModel: event.target.value as BusinessModel })} className={inputClass}>
              {BUSINESS_MODELS.map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {entry.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Business description" className="sm:col-span-2">
            <textarea value={input.description} onChange={(event) => set({ description: event.target.value })} rows={3} className={areaClass} placeholder="What the business sells and how it operates." />
          </Field>
        </div>

        <div className="mt-5">
          <p className="mb-2 text-[12.5px] font-medium text-zinc-700">Products and specialities</p>
          <div className="flex flex-wrap gap-2">
            {(meta.data?.specialities ?? []).map((entry) => (
              <Check
                key={entry.slug}
                label={entry.label}
                checked={input.offerings.includes(entry.slug)}
                onChange={() => set({ offerings: toggle(input.offerings, entry.slug) })}
              />
            ))}
          </div>
          <p className="mt-2 text-[11.5px] text-zinc-500">Select every speciality that applies. A bakery can sell cakes, cupcakes, doughnuts and bread at the same time.</p>
        </div>

        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          <Field label="Location" error={fieldErrors.location} hint="Street, area or landmark.">
            <input value={input.location} onChange={(event) => set({ location: event.target.value })} className={inputClass} placeholder="e.g. Gateway Mall, Syokimau" />
          </Field>
          <Field label="Town or city">
            <input value={input.town ?? ''} onChange={(event) => set({ town: event.target.value || null })} className={inputClass} placeholder="e.g. Kitengela" />
          </Field>
          <Field label="County">
            <input value={input.county ?? ''} onChange={(event) => set({ county: event.target.value || null })} className={inputClass} placeholder="e.g. Kajiado" />
          </Field>
          <Field label="Shopping mall or centre">
            <input value={input.shoppingMall ?? ''} onChange={(event) => set({ shoppingMall: event.target.value || null })} className={inputClass} placeholder="If applicable" />
          </Field>
          <Field label="Branch or outlet" hint="Different branches are separate leads.">
            <input value={input.branch ?? ''} onChange={(event) => set({ branch: event.target.value || null })} className={inputClass} placeholder="e.g. Kitengela branch" />
          </Field>
          <Field label="Google Maps URL" error={fieldErrors.mapsUrl}>
            <input value={input.mapsUrl ?? ''} onChange={(event) => set({ mapsUrl: event.target.value || null })} className={inputClass} placeholder="https://maps.app.goo.gl/…" />
          </Field>
        </div>
      </Card>

      <Card title="B — Contact information" description="A public number is not automatically a WhatsApp number. Record only what you have confirmed.">
        <div className="space-y-3">
          {input.channels.map((channel, index) =>
            !contactKinds.includes(channel.kind) ? null : (
              <div key={`${channel.kind}-${index}`} className="grid gap-2 sm:grid-cols-[140px_1fr_auto_auto]">
                <select value={channel.kind} onChange={(event) => updateChannel(index, { kind: event.target.value as ChannelKind })} className={inputClass} aria-label="Channel kind">
                  {contactKinds.map((kind) => (
                    <option key={kind} value={kind}>
                      {kind === 'phone' ? 'Phone' : kind === 'whatsapp' ? 'WhatsApp' : kind === 'email' ? 'Email' : 'Website'}
                    </option>
                  ))}
                </select>
                <input
                  value={channel.value}
                  onChange={(event) => updateChannel(index, { value: event.target.value })}
                  className={inputClass}
                  placeholder={channel.kind === 'email' ? 'orders@business.co.ke' : channel.kind === 'website' ? 'https://…' : '07XX XXX XXX'}
                  aria-label={`${channel.kind} value`}
                />
                {channel.kind === 'whatsapp' ? (
                  <Check checked={Boolean(channel.verified)} onChange={(value) => updateChannel(index, { verified: value })} label="Confirmed" />
                ) : (
                  <span />
                )}
                <button type="button" onClick={() => removeChannel(index)} className="h-9 rounded-lg px-2 text-[12px] font-semibold text-zinc-500 hover:bg-red-50 hover:text-red-600">
                  Remove
                </button>
              </div>
            ),
          )}
          <div className="flex flex-wrap gap-2">
            {(['phone', 'whatsapp', 'email', 'website'] as ChannelKind[]).map((kind) => (
              <button key={kind} type="button" onClick={() => addChannel(kind)} className="h-8 rounded-lg border border-zinc-300 px-2.5 text-[12px] font-semibold text-zinc-700 hover:bg-zinc-50">
                + {kind === 'whatsapp' ? 'WhatsApp' : kind === 'phone' ? 'Phone' : kind === 'email' ? 'Email' : 'Website'}
              </button>
            ))}
          </div>
          {fieldErrors['channel.phone'] && <p className="text-[11.5px] text-red-600">{fieldErrors['channel.phone']}</p>}
          {fieldErrors['channel.whatsapp'] && <p className="text-[11.5px] text-red-600">{fieldErrors['channel.whatsapp']}</p>}
          {fieldErrors['channel.email'] && <p className="text-[11.5px] text-red-600">{fieldErrors['channel.email']}</p>}
        </div>

        <div className="mt-5 border-t border-zinc-100 pt-4">
          <p className="mb-2 text-[12.5px] font-medium text-zinc-700">Contact person</p>
          {contacts.map((contact, index) => (
            <div key={index} className="mb-2 grid gap-2 sm:grid-cols-2">
              <input value={contact.name} onChange={(event) => updateContact(index, { name: event.target.value })} placeholder="Name" aria-label="Contact name" className={inputClass} />
              <input value={contact.position ?? ''} onChange={(event) => updateContact(index, { position: event.target.value })} placeholder="Position" aria-label="Contact position" className={inputClass} />
              <input value={contact.phone ?? ''} onChange={(event) => updateContact(index, { phone: event.target.value })} placeholder="Phone" aria-label="Contact phone" className={inputClass} />
              <input value={contact.email ?? ''} onChange={(event) => updateContact(index, { email: event.target.value })} placeholder="Email" aria-label="Contact email" className={inputClass} />
            </div>
          ))}
        </div>
      </Card>

      <Card title="C — Website and digital presence" description="Unknown is a valid status. An empty URL never means “no website”.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Website status">
            <select value={input.websiteStatus} onChange={(event) => set({ websiteStatus: event.target.value as WebsiteStatus })} className={inputClass}>
              {WEBSITE_STATUSES.map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {entry.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Website URL" error={fieldErrors.websiteUrl}>
            <input value={input.websiteUrl ?? ''} onChange={(event) => set({ websiteUrl: event.target.value || null })} className={inputClass} placeholder="https://…" />
          </Field>
        </div>

        {input.websiteStatus === 'needs_improvement' && (
          <div className="mt-4">
            <p className="mb-2 text-[12.5px] font-medium text-zinc-700">What needs improvement</p>
            <div className="flex flex-wrap gap-2">
              {WEBSITE_ISSUES.map((issue) => (
                <Check key={issue} label={issue} checked={input.websiteIssues.includes(issue)} onChange={() => set({ websiteIssues: toggle(input.websiteIssues, issue) })} />
              ))}
            </div>
            {fieldErrors.websiteIssues && <p className="mt-1 text-[11.5px] text-red-600">{fieldErrors.websiteIssues}</p>}
          </div>
        )}

        <div className="mt-4 space-y-2">
          <p className="text-[12.5px] font-medium text-zinc-700">Social profiles</p>
          {socialKinds.map((kind) => {
            const index = input.channels.findIndex((channel) => channel.kind === kind)
            return (
              <div key={kind} className="grid gap-2 sm:grid-cols-[140px_1fr]">
                <span className="flex h-9 items-center text-[12.5px] text-zinc-600 capitalize">{kind}</span>
                <input
                  value={index >= 0 ? input.channels[index].value : ''}
                  onChange={(event) =>
                    set({
                      channels:
                        index < 0
                          ? [...input.channels, { kind, value: event.target.value }]
                          : input.channels.map((channel, position) => (position === index ? { ...channel, value: event.target.value } : channel)),
                    })
                  }
                  className={inputClass}
                  placeholder={`${kind} profile link`}
                  aria-label={`${kind} URL`}
                />
              </div>
            )
          })}
        </div>
      </Card>

      <Card title="D — Photographs and attachments" description="Logo, food and cake photographs, menu images, PDF menus, screenshots. Optional.">
        {id ? (
          <AttachmentManager leadId={id} attachments={attachments} canWrite={canWrite} onChanged={load} />
        ) : (
          <p className="rounded-lg bg-zinc-50 px-3 py-4 text-[12.5px] text-zinc-500">Save the lead first, then upload photographs and documents here or on the lead page.</p>
        )}
      </Card>

      <Card title="E — Research notes and information sources" description="Where the facts came from, and how sure you are of them.">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <p className="mb-2 text-[12.5px] font-medium text-zinc-700">Where was it discovered?</p>
            <div className="flex flex-wrap gap-2">
              {RESEARCH_SOURCES.map((source) => (
                <Check key={source} label={source} checked={input.sources.includes(source)} onChange={() => set({ sources: toggle(input.sources, source) })} />
              ))}
            </div>
          </div>
          <div className="space-y-4">
            <Field label="Exact source URL">
              <input value={input.sourceUrl ?? ''} onChange={(event) => set({ sourceUrl: event.target.value || null })} className={inputClass} placeholder="https://…" />
            </Field>
            <Field label="How reliable is this information?">
              <select value={input.verification} onChange={(event) => set({ verification: event.target.value as VerificationLevel })} className={inputClass}>
                {VERIFICATION_LEVELS.map((entry) => (
                  <option key={entry.value} value={entry.value}>
                    {entry.label}
                  </option>
                ))}
              </select>
            </Field>
            <div className="flex flex-wrap gap-2">
              <Check checked={input.physicallyVisited} onChange={(value) => set({ physicallyVisited: value })} label="Physically visited" />
              <Check checked={input.contacted} onChange={(value) => set({ contacted: value })} label="Someone was contacted" />
            </div>
            <Field label="Priority (0–100)" hint="Higher ranks first when sorting by priority.">
              <input type="number" min={0} max={100} value={input.priority} onChange={(event) => set({ priority: Number(event.target.value) })} className={inputClass} />
            </Field>
          </div>
        </div>

        <div className="mt-5 space-y-2">
          <p className="text-[12.5px] font-medium text-zinc-700">Recorded facts</p>
          {FACT_KEYS.map((fact) => {
            const value = facts[fact.key] ?? emptyFact()
            return (
              <div key={fact.key} className="grid gap-2 sm:grid-cols-[1fr_1.2fr_150px]">
                <span className="flex h-9 items-center text-[12.5px] text-zinc-600">{fact.label}</span>
                <input
                  value={value.value}
                  onChange={(event) => setFacts({ ...facts, [fact.key]: { ...value, value: event.target.value } })}
                  className={inputClass}
                  placeholder="Yes / No / details"
                  aria-label={fact.label}
                />
                <select
                  value={value.provenance}
                  onChange={(event) => setFacts({ ...facts, [fact.key]: { ...value, provenance: event.target.value as VerificationLevel } })}
                  className={inputClass}
                  aria-label={`${fact.label} source`}
                >
                  {VERIFICATION_LEVELS.map((entry) => (
                    <option key={entry.value} value={entry.value}>
                      {entry.label}
                    </option>
                  ))}
                </select>
              </div>
            )
          })}
        </div>

        <Field label={id ? 'Add a research note on save (optional)' : 'Research notes'} className="mt-4">
          <textarea value={input.notes ?? ''} onChange={(event) => set({ notes: event.target.value })} rows={3} className={areaClass} placeholder="Observed website problems, potential improvements, anything useful." />
        </Field>
      </Card>

      <Card title="F — Communication permission" description="Researching a business is not marketing consent. Public contact details never imply permission.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Permission status">
            <select value={permission.status} onChange={(event) => setPermissionField({ status: event.target.value as PermissionStatus })} className={inputClass}>
              {PERMISSION_STATUSES.map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {entry.label}
                </option>
              ))}
            </select>
          </Field>
          {(permission.status === 'multiple' || permission.status === 'email' || permission.status === 'whatsapp' || permission.status === 'phone') && (
            <div>
              <p className="mb-1 text-[12.5px] font-medium text-zinc-700">Approved channels</p>
              <div className="flex flex-wrap gap-2">
                {PERMISSION_CHANNELS.map((channel) => (
                  <Check
                    key={channel}
                    label={channel === 'whatsapp' ? 'WhatsApp' : channel === 'email' ? 'Email' : 'Phone'}
                    checked={permission.channels.includes(channel)}
                    onChange={() =>
                      setPermissionField({
                        channels: permission.channels.includes(channel)
                          ? permission.channels.filter((entry) => entry !== channel)
                          : [...permission.channels, channel as PermissionChannel],
                      })
                    }
                  />
                ))}
              </div>
            </div>
          )}
          <Field label="Date permission was obtained">
            <input
              type="date"
              value={permission.obtainedAt ? permission.obtainedAt.slice(0, 10) : ''}
              onChange={(event) => setPermissionField({ obtainedAt: event.target.value || null })}
              className={inputClass}
            />
          </Field>
          <Field label="How it was obtained">
            <input
              value={permission.method ?? ''}
              onChange={(event) => setPermissionField({ method: event.target.value || null })}
              className={inputClass}
              placeholder="Physical visit, written permission…"
              list="permission-methods"
            />
            <datalist id="permission-methods">
              {PERMISSION_METHODS.map((method) => (
                <option key={method} value={method} />
              ))}
            </datalist>
          </Field>
          <Field label="Supporting evidence or notes" className="sm:col-span-2">
            <textarea value={permission.evidence ?? ''} onChange={(event) => setPermissionField({ evidence: event.target.value || null })} rows={2} className={areaClass} />
          </Field>
          <Check checked={permission.withdrawn} onChange={(value) => setPermissionField({ withdrawn: value })} label="Permission was withdrawn" />
        </div>
      </Card>

      <div className="flex flex-wrap items-center justify-end gap-2 pb-4">
        <Button variant="secondary" onClick={() => void save('draft')} loading={saving} disabled={!canWrite || saving}>
          Save draft
        </Button>
        <Button onClick={() => void save()} loading={saving} disabled={!canWrite}>
          <Save className="size-3.5" aria-hidden /> Save lead
        </Button>
      </div>
        </>
      )}
    </div>
  )
}
