import { Activity, Brain, Camera, Play, RotateCw, Sparkles, TriangleAlert, Upload } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'

import type { IntelligenceDashboardResponse, IntakeResponse } from '../../shared/intelligence'
import { QUALIFICATION_STATUSES, qualificationLabel } from '../../shared/intelligence'
import { Badge, Button, Card, EmptyState, Notice, PageHeader, Skeleton, Stat, Table, Td, Th } from '../components/ui'
import { adminPatch, adminPost, formatDateTime, relativeTime, type ApiResult } from '../lib/api'
import { useAdminQuery } from '../lib/use-api'

const qualificationTone = (value: string): 'green' | 'amber' | 'blue' | 'neutral' => {
  const found = QUALIFICATION_STATUSES.find((entry) => entry.value === value)
  return (found?.tone ?? 'neutral') as 'green' | 'amber' | 'blue' | 'neutral'
}

const emptyIntake = {
  tiktok: '',
  instagram: '',
  facebook: '',
  mapsUrl: '',
  websiteUrl: '',
  businessName: '',
  phone: '',
  whatsapp: '',
  email: '',
  location: '',
  knownProducts: '',
  description: '',
  notes: '',
}

type IntakeFields = typeof emptyIntake

export function IntelligencePage({ canWrite }: { canWrite: boolean }) {
  const { data, error, loading, reload } = useAdminQuery<IntelligenceDashboardResponse>('/api/admin/intelligence/dashboard')
  const [message, setMessage] = useState<{ tone: 'info' | 'warn' | 'error'; title: string; text: string } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [intake, setIntake] = useState<IntakeFields>(emptyIntake)
  const [intakeResult, setIntakeResult] = useState<IntakeResponse | null>(null)
  const [limits, setLimits] = useState<Record<string, string>>({})
  const [editingLead, setEditingLead] = useState<string | null>(null)
  const [correction, setCorrection] = useState({ businessName: '', town: '', category: '' })

  const settings = data?.settings

  const patchSettings = async (patch: Record<string, unknown>, label: string) => {
    setBusy(label)
    setMessage(null)
    const result = await adminPatch<{ settings: unknown; schedulerStarted: boolean }>('/api/admin/intelligence/settings', patch)
    setBusy(null)
    if (!result.ok) {
      setMessage({ tone: 'error', title: 'Could not update the engine', text: result.message })
      return
    }
    reload()
  }

  const saveLimits = async () => {
    const patch: Record<string, number> = {}
    for (const [key, value] of Object.entries(limits)) {
      if (value.trim() !== '' && Number.isFinite(Number(value))) patch[key] = Number(value)
    }
    if (!Object.keys(patch).length) {
      setMessage({ tone: 'warn', title: 'No limits entered', text: 'Enter at least one new limit value.' })
      return
    }
    setBusy('limits')
    setMessage(null)
    const result = await adminPatch<unknown>('/api/admin/intelligence/settings', patch)
    setBusy(null)
    if (!result.ok) {
      setMessage({ tone: 'error', title: 'Could not save limits', text: result.message })
      return
    }
    setLimits({})
    reload()
  }

  const retryFailed = async () => {
    setBusy('retry')
    setMessage(null)
    const result = await adminPost<{ retried: number }>('/api/admin/intelligence/retry-failed')
    setBusy(null)
    if (!result.ok) {
      setMessage({ tone: 'error', title: 'Retry failed', text: result.message })
      return
    }
    setMessage({ tone: 'info', title: 'Failed jobs retried', text: `${result.data.retried} research job(s) were put back in the queue.` })
    reload()
  }

  const excludeLead = async (leadId: string) => {
    setBusy(`exclude:${leadId}`)
    setMessage(null)
    const result = await adminPost<{ excluded: boolean }>(`/api/admin/intelligence/leads/${leadId}/exclude`, { reason: 'Excluded from the dashboard' })
    setBusy(null)
    if (!result.ok) {
      setMessage({ tone: 'error', title: 'Could not exclude the business', text: result.message })
      return
    }
    reload()
  }

  const saveCorrection = async (leadId: string) => {
    const payload: Record<string, string> = {}
    if (correction.businessName.trim()) payload.businessName = correction.businessName.trim()
    if (correction.town.trim()) payload.town = correction.town.trim()
    if (correction.category.trim()) payload.category = correction.category.trim()
    if (!Object.keys(payload).length) {
      setMessage({ tone: 'warn', title: 'Nothing to correct', text: 'Enter a business name, town or category first.' })
      return
    }
    setBusy(`correct:${leadId}`)
    setMessage(null)
    const result = await adminPost<unknown>(`/api/admin/intelligence/leads/${leadId}/corrections`, payload)
    setBusy(null)
    if (!result.ok) {
      setMessage({ tone: 'error', title: 'Could not save the correction', text: result.message })
      return
    }
    setEditingLead(null)
    setCorrection({ businessName: '', town: '', category: '' })
    reload()
  }

  const submitIntake = async () => {
    setBusy('intake')
    setMessage(null)
    setIntakeResult(null)
    const body: Record<string, string> = {}
    for (const [key, value] of Object.entries(intake)) {
      if (value.trim()) body[key] = value.trim()
    }
    const result: ApiResult<IntakeResponse> = await adminPost<IntakeResponse>('/api/admin/intelligence/intake', body)
    setBusy(null)
    if (!result.ok) {
      setMessage({ tone: 'error', title: 'Intake was not accepted', text: result.message })
      return
    }
    setIntakeResult(result.data)
    setIntake(emptyIntake)
    reload()
  }

  const setIntakeField = (key: keyof IntakeFields, value: string) => setIntake((current) => ({ ...current, [key]: value }))

  return (
    <div className="space-y-6">
      <PageHeader
        title="Intelligence engine"
        description="The autonomous 24/7 researcher: flexible intake, evidence-based investigation, qualification, automatic previews and quality checks."
        badge={<Badge tone={data?.engine.running ? 'green' : 'amber'}>{data?.engine.running ? 'Running' : 'Paused'}</Badge>}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link to="/admin/screenshot-intake" className="inline-flex h-9 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-3 text-[13px] font-semibold text-zinc-700 hover:bg-zinc-50">
              <Camera className="size-3.5" aria-hidden /> Screenshot intake
            </Link>
            <Button variant="secondary" onClick={reload}>
              <RotateCw className="size-3.5" aria-hidden /> Refresh
            </Button>
          </div>
        }
      />

      {message && (
        <Notice tone={message.tone} title={message.title}>
          {message.text}
        </Notice>
      )}
      {intakeResult && (
        <Notice tone="info" title={intakeResult.merged ? 'Merged into an existing lead' : 'Lead accepted'}>
          {intakeResult.startingPoint}. {intakeResult.researchQueued ? 'Research was queued.' : 'Research was not queued (engine paused).'}
        </Notice>
      )}

      {loading ? (
        <Skeleton rows={6} />
      ) : error ? (
        <Notice tone="error" title="Could not load the engine state">
          {error.message}
        </Notice>
      ) : data ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Stat label="Engine" value={data.engine.running ? 'On' : 'Paused'} hint={data.engine.schedulerQueued ? 'Scheduler job queued' : 'No scheduler job queued'} tone={data.engine.running ? 'ok' : 'warn'} icon={Brain} />
            <Stat label="Businesses discovered" value={data.counts.discovered} hint="Leads on record" icon={Activity} />
            <Stat label="Qualified" value={data.counts.qualified} hint="Ready for automatic preview" tone="ok" icon={Sparkles} />
            <Stat label="Needs more research" value={data.counts.needsMoreResearch} hint="Missing evidence to continue" icon={Activity} />
            <Stat label="Previews ready" value={data.counts.previewsReady} hint="Pending review or approved" />
            <Stat label="Previews shared" value={data.counts.previewsShared} hint={`${data.counts.previewsDraft} draft preview(s)`} />
            <Stat label="Failed jobs" value={data.counts.failedJobs} hint="Autonomous research failures" tone={data.counts.failedJobs ? 'warn' : 'neutral'} icon={TriangleAlert} />
            <Stat label="Purchases" value={`${data.counts.paidPurchases}/${data.counts.purchases}`} hint="Paid / recorded purchases" />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Engine controls" description="Pause or resume work. All controls are audited.">
              <div className="flex flex-wrap gap-2">
                <Button disabled={!canWrite || !settings} loading={busy === 'engine'} onClick={() => settings && void patchSettings({ engineEnabled: !settings.engineEnabled }, 'engine')}>
                  <Play className="size-3.5" aria-hidden /> {settings?.engineEnabled ? 'Pause engine' : 'Resume engine'}
                </Button>
                <Button variant="secondary" disabled={!canWrite || !settings} loading={busy === 'research'} onClick={() => settings && void patchSettings({ researchEnabled: !settings.researchEnabled }, 'research')}>
                  {settings?.researchEnabled ? 'Pause research' : 'Resume research'}
                </Button>
                <Button variant="secondary" disabled={!canWrite || !settings} loading={busy === 'preview'} onClick={() => settings && void patchSettings({ autoPreviewEnabled: !settings.autoPreviewEnabled }, 'preview')}>
                  Auto preview: {settings?.autoPreviewEnabled ? 'On' : 'Off'}
                </Button>
                <Button variant="secondary" disabled={!canWrite || !settings} loading={busy === 'comm'} onClick={() => settings && void patchSettings({ autoCommunicationEnabled: !settings.autoCommunicationEnabled }, 'comm')}>
                  Approved drafts: {settings?.autoCommunicationEnabled ? 'On' : 'Off'}
                </Button>
                <Button variant="secondary" disabled={!canWrite} loading={busy === 'retry'} onClick={() => void retryFailed()}>
                  <RotateCw className="size-3.5" aria-hidden /> Retry failed jobs
                </Button>
              </div>
              <dl className="mt-4 grid grid-cols-2 gap-3 text-[13px] text-zinc-600">
                <div>
                  <dt className="text-zinc-400">Queue</dt>
                  <dd className="font-medium text-zinc-800">{Object.entries(data.engine.queue).map(([key, value]) => `${key}: ${value}`).join(' · ')}</dd>
                </div>
                <div>
                  <dt className="text-zinc-400">Due jobs</dt>
                  <dd className="font-medium text-zinc-800">{data.engine.dueJobs}</dd>
                </div>
                <div>
                  <dt className="text-zinc-400">Next scheduler wake-up</dt>
                  <dd className="font-medium text-zinc-800">{relativeTime(data.engine.nextTickAt)}</dd>
                </div>
                <div>
                  <dt className="text-zinc-400">Worker</dt>
                  <dd className="font-medium text-zinc-800">{data.engine.workerMode}</dd>
                </div>
              </dl>
              {!settings?.autoCommunicationEnabled && (
                <p className="mt-3 text-[12px] text-zinc-500">
                  Approved drafts are off. No message is prepared in the email or WhatsApp systems unless this is on and permission exists. Nothing is ever sent automatically.
                </p>
              )}
            </Card>

            <Card title="Resource limits" description="Research frequency, retries and spending controls.">
              {settings && (
                <div className="grid grid-cols-2 gap-3 text-[12px]">
                  {(
                    [
                      ['researchFrequencyMinutes', 'Research frequency (minutes)', settings.researchFrequencyMinutes],
                      ['maxAttempts', 'Max attempts per job', settings.maxAttempts],
                      ['maxJobsPerTick', 'Max jobs per tick', settings.maxJobsPerTick],
                      ['dailyResearchLimit', 'Daily research limit', settings.dailyResearchLimit],
                      ['maxCostMicrosPerDay', 'Daily AI budget (micros)', settings.maxCostMicrosPerDay],
                    ] as [string, string, number][]
                  ).map(([key, label, current]) => (
                    <label key={key} className="block">
                      <span className="text-zinc-500">{label}</span>
                      <input
                        type="number"
                        className="mt-1 h-9 w-full rounded-lg border border-zinc-300 px-2.5 text-[13px]"
                        placeholder={String(current)}
                        value={limits[key] ?? ''}
                        onChange={(event) => setLimits((value) => ({ ...value, [key]: event.target.value }))}
                      />
                    </label>
                  ))}
                </div>
              )}
              <div className="mt-3 flex items-center gap-2">
                <Button disabled={!canWrite} loading={busy === 'limits'} onClick={() => void saveLimits()}>
                  Save limits
                </Button>
                <span className="text-[12px] text-zinc-500">Current values stay unchanged unless a field is filled.</span>
              </div>
            </Card>
          </div>

          <Card title="Flexible intake" description="Every field is optional. One meaningful starting point is enough.">
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {(
                [
                  ['tiktok', 'TikTok profile or video URL'],
                  ['instagram', 'Instagram profile or post URL'],
                  ['facebook', 'Facebook page URL'],
                  ['mapsUrl', 'Google Maps URL'],
                  ['websiteUrl', 'Business website URL'],
                  ['businessName', 'Business name'],
                  ['phone', 'Phone number'],
                  ['whatsapp', 'WhatsApp number'],
                  ['email', 'Email address'],
                  ['location', 'Location or area'],
                  ['knownProducts', 'Known products (comma separated)'],
                  ['description', 'Rough product description'],
                ] as [keyof IntakeFields, string][]
              ).map(([key, label]) => (
                <label key={key} className="block">
                  <span className="text-[12px] text-zinc-500">{label}</span>
                  <input
                    className="mt-1 h-9 w-full rounded-lg border border-zinc-300 px-2.5 text-[13px]"
                    value={intake[key]}
                    onChange={(event) => setIntakeField(key, event.target.value)}
                  />
                </label>
              ))}
            </div>
            <label className="mt-3 block">
              <span className="text-[12px] text-zinc-500">Administrator notes</span>
              <textarea
                className="mt-1 min-h-16 w-full rounded-lg border border-zinc-300 px-2.5 py-2 text-[13px]"
                value={intake.notes}
                onChange={(event) => setIntakeField('notes', event.target.value)}
              />
            </label>
            <div className="mt-3">
              <Button disabled={!canWrite} loading={busy === 'intake'} onClick={() => void submitIntake()}>
                <Upload className="size-3.5" aria-hidden /> Submit business
              </Button>
            </div>
          </Card>

          {data.recentProfiles.length > 0 && (
            <Card padded={false} title="Recent business profiles" description="Qualification and the reason recorded from evidence.">
              <Table
                head={
                  <tr>
                    <Th>Business</Th>
                    <Th>Qualification</Th>
                    <Th>Products</Th>
                    <Th>Score</Th>
                    <Th>Updated</Th>
                    <Th />
                  </tr>
                }
              >
                {data.recentProfiles.map((profile) => (
                  <tr key={profile.leadId}>
                    <Td>
                      <p className="font-medium text-zinc-900">{profile.businessName || profile.identityName || 'Unnamed lead'}</p>
                      {editingLead === profile.leadId && (
                        <div className="mt-2 flex flex-wrap gap-2">
                          <input className="h-8 w-40 rounded-lg border border-zinc-300 px-2 text-[12px]" placeholder="Business name" value={correction.businessName} onChange={(event) => setCorrection({ ...correction, businessName: event.target.value })} />
                          <input className="h-8 w-28 rounded-lg border border-zinc-300 px-2 text-[12px]" placeholder="Town" value={correction.town} onChange={(event) => setCorrection({ ...correction, town: event.target.value })} />
                          <input className="h-8 w-28 rounded-lg border border-zinc-300 px-2 text-[12px]" placeholder="Category slug" value={correction.category} onChange={(event) => setCorrection({ ...correction, category: event.target.value })} />
                          <Button variant="secondary" disabled={!canWrite} loading={busy === `correct:${profile.leadId}`} onClick={() => void saveCorrection(profile.leadId)}>
                            Save
                          </Button>
                        </div>
                      )}
                    </Td>
                    <Td>
                      <Badge tone={qualificationTone(profile.qualification)}>{qualificationLabel(profile.qualification)}</Badge>
                      <p className="mt-1 max-w-[320px] text-[12px] text-zinc-500">{profile.qualificationReason}</p>
                    </Td>
                    <Td className="tabular-nums">{profile.allProducts.length}</Td>
                    <Td className="tabular-nums">{profile.qualityScore}</Td>
                    <Td className="whitespace-nowrap text-zinc-500">{relativeTime(profile.updatedAt)}</Td>
                    <Td className="text-right">
                      <div className="flex justify-end gap-2">
                        <Button variant="secondary" disabled={!canWrite} onClick={() => { setEditingLead(editingLead === profile.leadId ? null : profile.leadId); setCorrection({ businessName: '', town: '', category: '' }) }}>
                          Correct
                        </Button>
                        <Button variant="ghost" disabled={!canWrite} loading={busy === `exclude:${profile.leadId}`} onClick={() => void excludeLead(profile.leadId)}>
                          Exclude
                        </Button>
                      </div>
                    </Td>
                  </tr>
                ))}
              </Table>
            </Card>
          )}

          <div className="grid gap-4 lg:grid-cols-2">
            <Card padded={false} title="Recent research jobs" description="Autonomous work from the durable queue.">
              {data.recentJobs.length === 0 ? (
                <EmptyState icon={Activity} title="No autonomous research yet" body="Submit a business through intake to start the engine." />
              ) : (
                <Table
                  head={
                    <tr>
                      <Th>Business</Th>
                      <Th>Status</Th>
                      <Th>Progress</Th>
                      <Th>Updated</Th>
                    </tr>
                  }
                >
                  {data.recentJobs.map((job) => (
                    <tr key={job.id}>
                      <Td>{job.businessName || 'Unnamed lead'}</Td>
                      <Td>
                        <Badge tone={job.status === 'failed' ? 'red' : job.status === 'awaiting_review' ? 'blue' : 'amber'}>{job.status}</Badge>
                        {job.lastError && <p className="mt-1 max-w-[200px] text-[11px] text-red-600">{job.lastError}</p>}
                      </Td>
                      <Td className="text-[12px] text-zinc-500">{job.progress ?? '—'}</Td>
                      <Td className="whitespace-nowrap text-zinc-500">{relativeTime(job.updatedAt)}</Td>
                    </tr>
                  ))}
                </Table>
              )}
            </Card>

            <Card title="AI use and cost" description="Budget tracking from recorded usage.">
              <div className="space-y-1 text-[13px] text-zinc-600">
                <p>
                  Provider: <span className="font-medium text-zinc-900">{data.ai.provider}</span>
                  {data.ai.model ? ` (${data.ai.model})` : ''}
                </p>
                <p>Runs today: {data.ai.runsToday}</p>
                <p>Estimated cost today: {data.ai.estimatedCostMicrosToday} micros</p>
                <p>Estimated cost total: {data.ai.estimatedCostMicrosTotal} micros</p>
                <p>Daily budget limit: {data.ai.maxCostMicrosPerDay} micros</p>
                <p className="pt-2 text-[12px] text-zinc-500">{data.costs.note}</p>
              </div>
            </Card>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card padded={false} title="Source access failures" description="Recorded limitations. Nothing was bypassed.">
              {data.sourceFailures.length === 0 ? (
                <p className="px-5 py-6 text-[13px] text-zinc-500">No source access failures recorded.</p>
              ) : (
                <Table
                  head={
                    <tr>
                      <Th>Business</Th>
                      <Th>Source</Th>
                      <Th>Status</Th>
                      <Th>When</Th>
                    </tr>
                  }
                >
                  {data.sourceFailures.map((failure) => (
                    <tr key={failure.id}>
                      <Td>{failure.businessName || 'Unknown'}</Td>
                      <Td className="max-w-[220px] truncate" >
                        <span title={failure.url}>{failure.host}</span>
                        {failure.note && <p className="text-[11px] text-zinc-500">{failure.note}</p>}
                      </Td>
                      <Td>
                        <Badge tone="amber">{failure.status}</Badge>
                      </Td>
                      <Td className="whitespace-nowrap text-zinc-500">{formatDateTime(failure.fetchedAt, 'UTC')}</Td>
                    </tr>
                  ))}
                </Table>
              )}
            </Card>

            <Card title="Recorded outcomes" description="Used to improve future research prioritisation and quality.">
              {data.outcomes.length === 0 ? (
                <p className="text-[13px] text-zinc-500">No outcomes recorded yet.</p>
              ) : (
                <ul className="divide-y divide-zinc-100 text-[13px]">
                  {data.outcomes.map((entry) => (
                    <li key={entry.outcomeType} className="flex items-center justify-between py-2">
                      <span className="text-zinc-700">{entry.outcomeType}</span>
                      <span className="font-semibold tabular-nums text-zinc-900">{entry.count}</span>
                    </li>
                  ))}
                </ul>
              )}
              {Object.keys(data.engagement).length > 0 && (
                <div className="mt-4 border-t border-zinc-100 pt-3">
                  <p className="text-[12px] font-semibold text-zinc-500 uppercase">Preview engagement</p>
                  <ul className="mt-1 space-y-1 text-[13px] text-zinc-700">
                    {Object.entries(data.engagement).map(([event, count]) => (
                      <li key={event} className="flex justify-between">
                        <span>{event}</span>
                        <span className="font-semibold tabular-nums">{count}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </Card>
          </div>
        </>
      ) : null}
    </div>
  )
}
