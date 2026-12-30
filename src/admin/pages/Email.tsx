import { Inbox, Mail, RefreshCw, Send, ShieldAlert, TriangleAlert } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'

import {
  classificationLabel,
  domainStatusLabel,
  followupStatusLabel,
  messageStatusLabel,
  type EmailConversationDto,
  type EmailFollowupDto,
  type EmailMessageDto,
  type EmailSettingsResponse,
  type EmailUnmatchedDto,
  type SendEligibility,
} from '../../shared/email'
import { Badge, Button, Card, EmptyState, Notice, PageHeader, Skeleton, Stat, Table, Td, Th } from '../components/ui'
import { adminDelete, adminGet, adminPost, adminPut, formatDateTime, relativeTime, type ApiResult } from '../lib/api'
import { useAdminQuery } from '../lib/use-api'

type Tab = 'inbox' | 'sent' | 'drafts' | 'followups' | 'unmatched' | 'settings'
const TABS: { key: Tab; label: string }[] = [
  { key: 'inbox', label: 'Inbox' },
  { key: 'sent', label: 'Sent emails' },
  { key: 'drafts', label: 'Drafts' },
  { key: 'followups', label: 'Follow-ups' },
  { key: 'unmatched', label: 'Unmatched replies' },
  { key: 'settings', label: 'Settings & usage' },
]

type SentRow = EmailMessageDto & { leadName: string }
type DraftRow = EmailMessageDto & { leadName: string; leadId: string | null }
type Candidate = {
  id: string
  businessName: string
  category: string | null
  permissionStatus: string
  addresses: string[]
}

const tone = (status: string) =>
  status === 'delivered' || status === 'approved' || status === 'sent'
    ? 'green'
    : status === 'failed' || status === 'bounced' || status === 'complained' || status === 'rejected'
      ? 'red'
      : status === 'queued' || status === 'pending_approval' || status === 'sending'
        ? 'amber'
        : 'neutral'

function Checks({ eligibility }: { eligibility: SendEligibility | null }) {
  if (!eligibility) return null
  return (
    <ul className="mt-3 space-y-1 text-[12px]">
      {eligibility.checks.map((check) => (
        <li key={check.key} className={check.ok ? 'text-emerald-700' : 'text-red-700'}>
          {check.ok ? '✓' : '✕'} {check.label} — {check.detail}
        </li>
      ))}
    </ul>
  )
}

function DraftEditor({
  draft,
  canWrite,
  onChanged,
}: {
  draft: DraftRow
  canWrite: boolean
  onChanged: () => void
}) {
  const [subject, setSubject] = useState(draft.subject)
  const [body, setBody] = useState(draft.body)
  const [status, setStatus] = useState(draft.status)
  const [reason, setReason] = useState('')
  const [message, setMessage] = useState('')
  const [eligibility, setEligibility] = useState<SendEligibility | null>(null)
  const [preview, setPreview] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setSubject(draft.subject)
    setBody(draft.body)
    setStatus(draft.status)
  }, [draft.id, draft.updatedAt, draft.subject, draft.body, draft.status])

  const act = async (run: () => Promise<ApiResult<unknown>>, success: string, nextStatus?: EmailMessageDto['status']) => {
    setBusy(true)
    const result = await run()
    setBusy(false)
    if (!result.ok) {
      setMessage(result.message)
      // A refused send explains itself through the individual checks.
      void loadChecks()
      return
    }
    if (nextStatus) setStatus(nextStatus)
    setMessage(success)
    onChanged()
  }

  const loadChecks = async () => {
    setBusy(true)
    const result = await adminGet<{ eligibility: SendEligibility }>(`/api/admin/email/messages/${draft.id}`)
    if (result.ok) setEligibility(result.data.eligibility)
    else setMessage(result.message)
    setBusy(false)
  }

  return (
    <div className="space-y-3 rounded-xl border border-zinc-200 bg-zinc-50/60 p-4">
      <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-zinc-600">
        <Badge tone={tone(status) as 'green' | 'red' | 'amber' | 'neutral'}>{messageStatusLabel(status)}</Badge>
        <span>To {draft.toEmail}</span>
        <span>·</span>
        <span>{draft.aiGenerated ? 'Prepared from approved research' : 'Written manually'}</span>
        {draft.isTest && <Badge tone="amber">Test</Badge>}
      </div>
      <label className="block text-[12px] font-medium text-zinc-600">
        Subject
        <input
          value={subject}
          onChange={(event) => setSubject(event.target.value)}
          disabled={!canWrite || !['draft', 'pending_approval', 'rejected'].includes(status)}
          className="mt-1 h-9 w-full rounded-lg border border-zinc-300 bg-white px-2.5 text-[13px]"
        />
      </label>
      <label className="block text-[12px] font-medium text-zinc-600">
        Message
        <textarea
          value={body}
          onChange={(event) => setBody(event.target.value)}
          rows={8}
          disabled={!canWrite || !['draft', 'pending_approval', 'rejected'].includes(status)}
          className="mt-1 w-full rounded-lg border border-zinc-300 bg-white p-2.5 text-[13px] leading-relaxed"
        />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        {canWrite && ['draft', 'pending_approval', 'rejected'].includes(status) && (
          <>
            <Button
              variant="secondary"
              loading={busy}
              onClick={() => void act(() => adminPut(`/api/admin/email/messages/${draft.id}`, { subject, body }), 'Draft saved.')}
            >
              Save draft
            </Button>
            <Button
              loading={busy}
              onClick={() => void act(() => adminPost(`/api/admin/email/messages/${draft.id}/approve`), 'Draft approved. Sending still needs every check to pass.', 'approved')}
            >
              Approve
            </Button>
          </>
        )}
                      <Button variant="secondary" loading={busy} onClick={() => void loadChecks()}>
          Check send conditions
        </Button>
        <Button
          variant="secondary"
          loading={busy}
          onClick={async () => {
            setBusy(true)
            const result = await adminGet<{ html: string; eligibility: SendEligibility }>(`/api/admin/email/messages/${draft.id}/preview`)
            if (!result.ok) { setBusy(false); return setMessage(result.message) }
            setPreview(result.data.html)
            setEligibility(result.data.eligibility)
            setBusy(false)
          }}
        >
          Preview
        </Button>
        {canWrite && status === 'approved' && (
          <Button
            loading={busy}
            onClick={() => void act(() => adminPost(`/api/admin/email/messages/${draft.id}/send`), 'Queued. A background job performs the send.', 'queued')}
          >
            Queue send
          </Button>
        )}
        {canWrite && status === 'failed' && (
          <Button loading={busy} onClick={() => void act(() => adminPost(`/api/admin/email/messages/${draft.id}/retry`), 'Retry queued.', 'queued')}>
            Retry
          </Button>
        )}
        {canWrite && (
          <Button variant="ghost" loading={busy} onClick={() => void act(() => adminPost(`/api/admin/email/messages/${draft.id}/test-send`), 'Test send recorded (simulation unless a live provider is configured).')}>
            Send test to internal address
          </Button>
        )}
      </div>
      <Checks eligibility={eligibility} />
      {preview && (
        <div className="rounded-xl border border-zinc-200 bg-white p-4">
          <p className="mb-2 text-[12px] font-medium text-zinc-600">Preview — exactly as stored (safe text only)</p>
          <div className="text-[13px] leading-relaxed text-zinc-800" dangerouslySetInnerHTML={{ __html: preview }} />
        </div>
      )}
      {canWrite && ['draft', 'pending_approval', 'approved'].includes(status) && (
        <div className="flex flex-wrap items-end gap-2 border-t border-zinc-200 pt-3">
          <label className="flex-1 text-[12px] font-medium text-zinc-600">
            Reject with a reason
            <input
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              className="mt-1 h-9 w-full rounded-lg border border-zinc-300 bg-white px-2.5 text-[13px]"
            />
          </label>
          <Button variant="secondary" disabled={reason.trim().length < 3} loading={busy} onClick={() => void act(() => adminPost(`/api/admin/email/messages/${draft.id}/reject`, { reason }), 'Draft rejected.', 'rejected')}>
            Reject
          </Button>
        </div>
      )}
      {message && <p className="text-[12.5px] text-zinc-600">{message}</p>}
    </div>
  )
}

function ConversationPanel({ conversationId, canWrite, onChanged }: { conversationId: string; canWrite: boolean; onChanged: () => void }) {
  const detail = useAdminQuery<{
    conversation: EmailConversationDto
    followups: EmailFollowupDto[]
    permission: { ok: boolean; status: string; detail: string }
    addresses: string[]
    suppressed: boolean
  }>(`/api/admin/email/conversations/${conversationId}`)
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [note, setNote] = useState('')
  const [followBody, setFollowBody] = useState('')
  const [message, setMessage] = useState('')
  const [draftResult, setDraftResult] = useState<DraftRow | null>(null)
  const [busy, setBusy] = useState(false)
  const conversation = detail.data?.conversation

  useEffect(() => {
    if (conversation) setSubject(conversation.subject.startsWith('Re:') ? conversation.subject : `Re: ${conversation.subject}`)
  }, [conversation?.id, conversation?.subject])

  const submitDraft = async () => {
    if (!conversation) return
    setBusy(true)
    const result = await adminPost<{ message: EmailMessageDto }>('/api/admin/email/messages', {
      leadId: conversation.leadId,
      contactEmail: conversation.contactEmail,
      conversationId: conversation.id,
      subject,
      body,
    })
    if (!result.ok) { setBusy(false); return setMessage(result.message) }
    setMessage('Draft saved. Approve it and queue the send when you are ready.')
    setBody('')
    setDraftResult({ ...result.data.message, leadName: conversation.leadName, leadId: conversation.leadId })
    detail.reload()
    onChanged()
    setBusy(false)
  }

  const submitFollowup = async () => {
    if (!conversation) return
    setBusy(true)
    const result = await adminPost(`/api/admin/email/conversations/${conversation.id}/followups`, { body: followBody })
    if (!result.ok) return setMessage(result.message)
    setMessage('Follow-up draft created. It needs approval before it is scheduled.')
    setFollowBody('')
    detail.reload()
    onChanged()
    setBusy(false)
  }

  const simple = async (path: string, success: string) => {
    setBusy(true)
    const result = await adminPost(path)
    if (!result.ok) return setMessage(result.message)
    setMessage(success)
    detail.reload()
    onChanged()
    setBusy(false)
  }

  const archive = async () => {
    setBusy(true)
    const result = await adminPost(`/api/admin/email/conversations/${conversationId}/archive`)
    if (!result.ok) { setBusy(false); return setMessage(result.message) }
    detail.reload()
    onChanged()
    setBusy(false)
  }

  const reopen = async () => {
    setBusy(true)
    const result = await adminPost(`/api/admin/email/conversations/${conversationId}/reopen`)
    if (!result.ok) { setBusy(false); return setMessage(result.message) }
    detail.reload()
    onChanged()
    setBusy(false)
  }

  return (
    <Card
      title={conversation ? conversation.leadName : 'Conversation'}
      description={conversation ? `${conversation.contactEmail} · ${conversation.status}` : undefined}
      action={
        conversation ? (
          <div className="flex flex-wrap gap-2">
            <Button variant="ghost" loading={busy} onClick={() => void simple(`/api/admin/email/conversations/${conversationId}/read`, 'Marked read.')}>
              Mark read
            </Button>
            {conversation.status === 'archived' ? (
              <Button variant="secondary" loading={busy} onClick={() => void reopen()}>
                Reopen
              </Button>
            ) : (
              <Button variant="secondary" loading={busy} onClick={() => void archive()}>
                Archive
              </Button>
            )}
          </div>
        ) : undefined
      }
    >
      {detail.loading ? (
        <Skeleton rows={4} />
      ) : detail.error ? (
        <Notice tone="error" title="Could not load the conversation">{detail.error.message}</Notice>
      ) : detail.data && conversation ? (
        <div className="space-y-5">
          <div className="flex flex-wrap gap-2 text-[12px]">
            <Badge tone={detail.data.permission.ok ? 'green' : 'red'}>
              {detail.data.permission.ok ? 'Email permission recorded' : 'No email permission'}
            </Badge>
            {detail.data.suppressed && <Badge tone="red">Recipient suppressed</Badge>}
            {conversation.unread && <Badge tone="amber">Unread</Badge>}
          </div>
          <p className="text-[12.5px] text-zinc-500">{detail.data.permission.detail}</p>

          <ol className="space-y-3">
            {conversation.messages?.map((entry) => (
              <li
                key={entry.id}
                className={`rounded-xl border p-3 ${
                  entry.direction === 'inbound'
                    ? 'border-emerald-200 bg-emerald-50/50'
                    : entry.direction === 'note'
                      ? 'border-amber-200 bg-amber-50/50'
                      : 'border-zinc-200 bg-white'
                }`}
              >
                <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-zinc-500">
                  <Badge tone={entry.direction === 'inbound' ? 'green' : entry.direction === 'note' ? 'amber' : 'blue'}>
                    {entry.direction === 'inbound' ? 'Received' : entry.direction === 'note' ? 'Internal note' : 'Outgoing'}
                  </Badge>
                  <span>{messageStatusLabel(entry.status)}</span>
                  <span>· {formatDateTime(entry.createdAt, 'Africa/Nairobi')}</span>
                  {entry.classification && <span>· {classificationLabel(entry.classification)} ({(entry.classificationConfidence ?? 0).toFixed(2)})</span>}
                  {entry.isTest && <Badge tone="amber">Test</Badge>}
                </div>
                <p className="mt-1.5 text-[13px] font-semibold text-zinc-800">{entry.subject}</p>
                <pre className="mt-1 whitespace-pre-wrap font-sans text-[13px] leading-relaxed text-zinc-700">{entry.body}</pre>
                {entry.error && <p className="mt-1 text-[12px] text-red-600">{entry.error}</p>}
                {entry.direction === 'inbound' && canWrite && (
                  <div className="mt-2">
                    <Button variant="secondary" loading={busy} onClick={async () => { setBusy(true); const r = await adminGet<{ suggestion: string }>(`/api/admin/email/messages/${entry.id}/reply-suggestion`); if (!r.ok) { setBusy(false); return setMessage(r.message) }; setBody(r.data.suggestion); setBusy(false) }}>Suggest a reply</Button>
                  </div>
                )}
              </li>
            ))}
          </ol>

          {draftResult && <DraftEditor draft={draftResult} canWrite={canWrite} onChanged={() => { detail.reload(); onChanged() }} />}

          {canWrite && (
            <div className="space-y-3 border-t border-zinc-200 pt-4">
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="text-[12px] font-medium text-zinc-600">
                  Reply subject
                  <input value={subject} onChange={(event) => setSubject(event.target.value)} className="mt-1 h-9 w-full rounded-lg border border-zinc-300 px-2.5 text-[13px]" />
                </label>
                <label className="text-[12px] font-medium text-zinc-600">
                  Send to
                  <select value={conversation.contactEmail} disabled className="mt-1 h-9 w-full rounded-lg border border-zinc-300 bg-zinc-50 px-2.5 text-[13px]">
                    {detail.data.addresses.map((address) => (
                      <option key={address}>{address}</option>
                    ))}
                  </select>
                </label>
              </div>
              <textarea
                value={body}
                onChange={(event) => setBody(event.target.value)}
                rows={5}
                placeholder="Write a reply. It is saved as a draft and never sent automatically."
                className="w-full rounded-lg border border-zinc-300 p-2.5 text-[13px]"
              />
              <div className="flex flex-wrap gap-2">
                <Button loading={busy} onClick={() => void submitDraft()} disabled={body.trim().length < 10 || busy}>
                  Save reply draft
                </Button>
                <Button
                  variant="ghost"
                  loading={busy}
                  onClick={async () => {
                    setBusy(true)
                    const result = await adminPost(`/api/admin/email/drafts/from-research`, {
                      leadId: conversation.leadId,
                      contactEmail: conversation.contactEmail,
                    })
                    if (!result.ok) { setBusy(false); return setMessage(result.message) }
                    setMessage('Draft prepared from the approved research report. Review it before approval.')
                    onChanged()
                    setBusy(false)
                  }}
                >
                  Draft from approved research
                </Button>
              </div>
              <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
                <input
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  placeholder="Internal note (never sent)"
                  className="h-9 rounded-lg border border-zinc-300 px-2.5 text-[13px]"
                />
                <Button
                  variant="secondary"
                  disabled={note.trim().length < 2 || busy}
                  loading={busy}
                  onClick={async () => {
                    setBusy(true)
                    const result = await adminPost(`/api/admin/email/conversations/${conversation.id}/notes`, { body: note })
                    if (!result.ok) { setBusy(false); return setMessage(result.message) }
                    setNote('')
                    detail.reload()
                    setBusy(false)
                  }}
                >
                  Add note
                </Button>
              </div>
            </div>
          )}

          <div className="border-t border-zinc-200 pt-4">
            <h3 className="text-[13px] font-semibold text-zinc-800">Follow-ups</h3>
            {detail.data.followups.length === 0 ? (
              <p className="mt-1 text-[12.5px] text-zinc-500">No follow-ups for this conversation.</p>
            ) : (
              <ul className="mt-2 space-y-2">
                {detail.data.followups.map((followup) => (
                  <li key={followup.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-zinc-200 px-3 py-2 text-[12.5px]">
                    <Badge tone={followup.status === 'sent' ? 'green' : followup.status === 'awaiting_approval' || followup.status === 'paused' ? 'amber' : 'neutral'}>
                      {followupStatusLabel(followup.status)}
                    </Badge>
                    <span>#{followup.sequence}</span>
                    <span>{formatDateTime(followup.scheduledAt, 'Africa/Nairobi')}</span>
                    {followup.status === 'awaiting_approval' && canWrite && (
                      <Button variant="secondary" onClick={async () => { const result = await adminPost(`/api/admin/email/followups/${followup.id}/approve`); if (!result.ok) return setMessage(result.message); detail.reload() }}>Approve</Button>
                    )}
                    {followup.status === 'scheduled' && canWrite && (
                      <Button variant="secondary" onClick={async () => { const result = await adminPost(`/api/admin/email/followups/${followup.id}/pause`, { note: 'Paused by an administrator.' }); if (!result.ok) return setMessage(result.message); detail.reload() }}>Pause</Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {canWrite && (
              <div className="mt-3 space-y-2">
                <textarea
                  value={followBody}
                  onChange={(event) => setFollowBody(event.target.value)}
                  rows={3}
                  placeholder="Follow-up draft. Weekdays only, 08:00–18:00 East Africa Time, at least 48 hours apart."
                  className="w-full rounded-lg border border-zinc-300 p-2.5 text-[13px]"
                />
                <Button variant="secondary" disabled={followBody.trim().length < 10 || busy} loading={busy} onClick={() => void submitFollowup()}>
                  Create follow-up draft
                </Button>
              </div>
            )}
          </div>
          {message && <p className="text-[12.5px] text-zinc-600">{message}</p>}
        </div>
      ) : null}
    </Card>
  )
}

function SettingsTab({ data, canWrite, onChanged }: { data: EmailSettingsResponse; canWrite: boolean; onChanged: () => void }) {
  const [form, setForm] = useState(data.settings)
  const update = (key: string, value: unknown) => setForm((current) => ({ ...current, [key]: value }) as typeof current)
  const [message, setMessage] = useState('')
  const [suppressionEmail, setSuppressionEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const suppressions = useAdminQuery<{ suppressions: { id: string; email: string; reason: string; createdAt: string }[] }>('/api/admin/email/suppressions')

  useEffect(() => setForm(data.settings), [data.settings.updatedAt, data.settings])

  const save = async () => {
    setBusy(true)
    const result = await adminPut('/api/admin/email/settings', form)
    if (!result.ok) { setBusy(false); return setMessage(result.message) }
    setMessage('Email settings saved.')
    onChanged()
    setBusy(false)
  }

  const domain = async (action: 'verify' | 'suspend' | 'reset') => {
    setBusy(true)
    const result = await adminPost('/api/admin/email/settings/domain', { action })
    if (!result.ok) { setBusy(false); return setMessage(result.message) }
    setMessage(action === 'verify' ? 'Domain marked verified. Test mode does not check DNS.' : `Domain state changed: ${action}.`)
    onChanged()
    setBusy(false)
  }

  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Emails sent" value={data.usage.sent} hint="Accepted by a provider at least once" icon={Send} />
        <Stat label="Delivered" value={data.usage.delivered} hint="Confirmed by a delivery webhook only" icon={Mail} tone="ok" />
        <Stat label="Replies" value={data.usage.replies} hint="Inbound messages stored" icon={Inbox} />
        <Stat label="Awaiting approval" value={data.usage.pendingApprovals} hint="Nothing sends without approval" icon={TriangleAlert} tone={data.usage.pendingApprovals ? 'warn' : 'neutral'} />
        <Stat label="Hard bounces" value={data.usage.hardBounces} hint="Addresses are suppressed automatically" tone={data.usage.hardBounces ? 'warn' : 'neutral'} />
        <Stat label="Complaints" value={data.usage.complaints} hint="Suppressed and follow-ups cancelled" tone={data.usage.complaints ? 'warn' : 'neutral'} />
        <Stat label="Unsubscribes" value={data.usage.unsubscribes} hint="One click or a reply" />
        <Stat label="Suppressed" value={data.usage.suppressed} hint="Never removed automatically" />
        <Stat label="Queued follow-ups" value={data.usage.queuedFollowups} hint="Require the scheduler to run" />
        <Stat label="Replies unmatched" value={data.usage.unmatched} hint="Waiting for a person" tone={data.usage.unmatched ? 'warn' : 'neutral'} />
        <Stat label="Estimated cost" value={`$${data.usage.estimatedCost.amount.toFixed(2)}`} hint={data.usage.estimatedCost.basis} />
      </div>

      <Card title="Sender and provider" description="No domain is hardcoded. Credentials belong in Worker secrets, never here.">
        <div className="grid gap-3 sm:grid-cols-2">
          {[
            ['fromName', 'Sender name'],
            ['fromEmail', 'Sender email'],
            ['replyTo', 'Reply-To address'],
            ['sendingDomain', 'Sending domain'],
            ['inboundAddress', 'Inbound email address'],
            ['timezone', 'Timezone'],
          ].map(([key, label]) => (
            <label key={key} className="text-[12px] font-medium text-zinc-600">
              {label}
              <input
                value={String((form as unknown as Record<string, unknown>)[key] ?? '')}
                onChange={(event) => update(key, event.target.value)}
                disabled={!canWrite}
                className="mt-1 h-9 w-full rounded-lg border border-zinc-300 px-2.5 text-[13px]"
              />
            </label>
          ))}
          <label className="text-[12px] font-medium text-zinc-600">
            Provider
            <select
              value={form.provider}
              onChange={(event) => update('provider', event.target.value as 'resend' | 'test')}
              disabled={!canWrite}
              className="mt-1 h-9 w-full rounded-lg border border-zinc-300 bg-white px-2.5 text-[13px]"
            >
              <option value="resend">Resend</option>
              <option value="test">Simulation (no email leaves the server)</option>
            </select>
          </label>
          <label className="text-[12px] font-medium text-zinc-600">
            Daily sending limit
            <input
              type="number"
              min={1}
              max={200}
              value={form.dailySendLimit}
              onChange={(event) => update('dailySendLimit', Number(event.target.value))}
              disabled={!canWrite}
              className="mt-1 h-9 w-full rounded-lg border border-zinc-300 px-2.5 text-[13px]"
            />
          </label>
          <label className="text-[12px] font-medium text-zinc-600 sm:col-span-2">
            Signature
            <textarea
              value={form.signature}
              onChange={(event) => update('signature', event.target.value)}
              rows={3}
              disabled={!canWrite}
              className="mt-1 w-full rounded-lg border border-zinc-300 p-2.5 text-[13px]"
            />
          </label>
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          {canWrite && <Button loading={busy} onClick={() => void save()}>Save settings</Button>}
          {canWrite && form.domainStatus !== 'verified' && (
            <Button variant="secondary" loading={busy} onClick={() => void domain('verify')}>
              Mark domain verified
            </Button>
          )}
          {canWrite && form.domainStatus === 'verified' && (
            <Button variant="secondary" loading={busy} onClick={() => void domain('reset')}>
              Reset to awaiting DNS
            </Button>
          )}
          {canWrite && (
            <Button variant="ghost" loading={busy} onClick={() => void domain('suspend')}>
              Suspend sending
            </Button>
          )}
        </div>
        <p className="mt-3 text-[12.5px] text-zinc-600">
          Status: <strong>{domainStatusLabel(form.domainStatus)}</strong>. {data.provider.note}
          {form.provider === 'test' ? ' Verification in test mode does not check DNS.' : ''}
        </p>
        {message && <p className="mt-2 text-[12.5px] text-zinc-700">{message}</p>}
      </Card>

      <Card title="Required DNS records" description="Create these at your domain registrar, then verify them in the provider dashboard. Nothing here claims they are configured.">
        <Table
          head={
            <tr>
              <Th>Purpose</Th>
              <Th>Type</Th>
              <Th>Host</Th>
              <Th>Value</Th>
              <Th>Status</Th>
            </tr>
          }
        >
          {data.dnsRecords.map((record) => (
            <tr key={record.purpose}>
              <Td className="font-medium text-zinc-900">{record.purpose.toUpperCase()}</Td>
              <Td>{record.type}</Td>
              <Td className="font-mono text-[12px]">{record.host}</Td>
              <Td className="max-w-md font-mono text-[11.5px] break-all">{record.value}</Td>
              <Td>
                <Badge tone="amber">{record.status}</Badge>
                <p className="mt-1 max-w-xs text-[11.5px] text-zinc-500">{record.note}</p>
              </Td>
            </tr>
          ))}
        </Table>
      </Card>

      <Card title="Suppression list" description="Unsubscribes, hard bounces and complaints are added automatically and never removed automatically.">
        {canWrite && (
          <div className="mb-3 flex flex-wrap gap-2">
            <input
              value={suppressionEmail}
              onChange={(event) => setSuppressionEmail(event.target.value)}
              placeholder="address@example.com"
              className="h-9 flex-1 rounded-lg border border-zinc-300 px-2.5 text-[13px]"
            />
            <Button
              variant="secondary"
              loading={busy}
              onClick={async () => {
                setBusy(true)
                const result = await adminPost('/api/admin/email/suppressions', { email: suppressionEmail })
                if (!result.ok) { setBusy(false); return setMessage(result.message) }
                setSuppressionEmail('')
                suppressions.reload()
                onChanged()
                setBusy(false)
              }}
            >
              Suppress address
            </Button>
          </div>
        )}
        {suppressions.data?.suppressions.length ? (
          <ul className="divide-y divide-zinc-100">
            {suppressions.data.suppressions.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-[13px]">
                <span>{row.email}</span>
                <span className="text-[12px] text-zinc-500">{row.reason.replace(/_/g, ' ')} · {relativeTime(row.createdAt)}</span>
                {canWrite && (
                  <Button
                    variant="ghost"
                    loading={busy}
                    onClick={async () => {
                      setBusy(true)
                      const result = await adminDelete(`/api/admin/email/suppressions/${row.id}`)
                      if (!result.ok) { setBusy(false); return setMessage(result.message) }
                      suppressions.reload()
                      onChanged()
                      setBusy(false)
                    }}
                  >
                    Remove
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13px] text-zinc-500">No suppressed addresses.</p>
        )}
      </Card>
      <p className="text-[12px] text-zinc-500">
        Scheduler: {data.schedulerConfigured ? 'configured. Queued sends and follow-ups run on the next tick.' : 'not configured. Approved sends stay queued and follow-ups stay scheduled until JOBS_TICK_SECRET and an external scheduler are set.'}
      </p>
      <p className="text-[12px] text-zinc-500">Estimated cost is an estimate from published Resend pricing, never a provider invoice.</p>
    </div>
  )
}

export function EmailPage({ canWrite }: { canWrite: boolean }) {
  const [params, setParams] = useSearchParams()
  const tab = (params.get('tab') as Tab) || 'inbox'
  const selected = params.get('conversation')
  const [notice, setNotice] = useState('')
  const [, setNonce] = useState(0)
  const reload = () => setNonce((value) => value + 1)

  const settings = useAdminQuery<EmailSettingsResponse>('/api/admin/email')
  const setTab = (next: Tab) => {
    const query = new URLSearchParams(params)
    query.set('tab', next)
    query.delete('conversation')
    setParams(query, { replace: true })
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Email communication"
        description="Every message is written or reviewed by a person, approved before sending, and blocked unless permission, suppression, domain and provider checks pass. No message is sent automatically."
        badge={<Badge tone="green">Stage 5</Badge>}
        actions={
          <Button variant="secondary" onClick={() => { settings.reload(); reload() }}>
            <RefreshCw className="size-3.5" aria-hidden /> Refresh
          </Button>
        }
      />

      {settings.data && (
        <div className="grid gap-3 sm:grid-cols-3">
          <Notice tone={settings.data.provider.configured ? 'info' : 'warn'} title={settings.data.provider.configured ? `Provider: ${settings.data.provider.label}` : 'Provider not configured'}>
            {settings.data.provider.note}
          </Notice>
          <Notice tone={settings.data.settings.domainStatus === 'verified' ? 'info' : 'warn'} title={`Sender domain: ${domainStatusLabel(settings.data.settings.domainStatus)}`}>
            Sending is blocked until the domain is marked verified after the DNS records are in place.
          </Notice>
          <Notice tone={settings.data.schedulerConfigured ? 'info' : 'warn'} title={settings.data.schedulerConfigured ? 'Scheduler configured' : 'Scheduler not configured'}>
            {settings.data.schedulerConfigured
              ? 'Queued sends and follow-ups run when the scheduler ticks.'
              : 'Queued sends and follow-ups will wait visibly until an external scheduler is configured. Nothing is marked delivered in the meantime.'}
          </Notice>
        </div>
      )}

      <div className="flex flex-wrap gap-1 border-b border-zinc-200">
        {TABS.map((entry) => (
          <button
            key={entry.key}
            type="button"
            onClick={() => setTab(entry.key)}
            className={`-mb-px border-b-2 px-3 py-2 text-[13px] font-medium ${
              tab === entry.key ? 'border-forest text-forest' : 'border-transparent text-zinc-500 hover:text-zinc-800'
            }`}
          >
            {entry.label}
          </button>
        ))}
      </div>

      {notice && <Notice tone="warn" title="Action not completed">{notice}</Notice>}

      {settings.loading ? (
        <Skeleton rows={5} />
      ) : settings.error ? (
        <Notice tone="error" title="Could not load email settings">{settings.error.message}</Notice>
      ) : settings.data ? (
        tab === 'settings' ? (
          <SettingsTab data={settings.data} canWrite={canWrite} onChanged={() => { settings.reload(); reload() }} />
        ) : tab === 'inbox' ? (
          <InboxTab
            canWrite={canWrite}
            selected={selected}
            onSelect={(id) => {
              const query = new URLSearchParams(params)
              query.set('tab', 'inbox')
              query.set('conversation', id)
              setParams(query, { replace: true })
            }}
            onChanged={reload}
            onError={setNotice}
          />
        ) : tab === 'sent' ? (
          <SentTab />
        ) : tab === 'drafts' ? (
          <DraftsTab canWrite={canWrite} onChanged={reload} />
        ) : tab === 'followups' ? (
          <FollowupsTab canWrite={canWrite} onChanged={reload} />
        ) : (
          <UnmatchedTab canWrite={canWrite} onChanged={reload} />
        )
      ) : null}
    </div>
  )
}

function InboxTab({
  canWrite,
  selected,
  onSelect,
  onChanged,
  onError,
}: {
  canWrite: boolean
  selected: string | null
  onSelect: (id: string) => void
  onChanged: () => void
  onError: (message: string) => void
}) {
  const inbox = useAdminQuery<{ conversations: EmailConversationDto[] }>('/api/admin/email/inbox')
  const candidates = useAdminQuery<{ candidates: Candidate[] }>('/api/admin/email/candidates')
  const [leadId, setLeadId] = useState('')
  const [contactEmail, setContactEmail] = useState('')
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [created, setCreated] = useState<DraftRow | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const candidate = candidates.data?.candidates.find((entry) => entry.id === leadId)

  return (
    <div className="space-y-6">
      <Card title="New email" description="Manual composition needs no AI provider. Review and approve the draft before sending.">
        {canWrite ? (
          <div className="space-y-3">
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="text-[12px] font-medium text-zinc-600">
                Business
                <select
                  value={leadId}
                  onChange={(event) => {
                    setLeadId(event.target.value)
                    const next = candidates.data?.candidates.find((entry) => entry.id === event.target.value)
                    setContactEmail(next?.addresses[0] ?? '')
                  }}
                  className="mt-1 h-9 w-full rounded-lg border border-zinc-300 bg-white px-2.5 text-[13px]"
                >
                  <option value="">Choose a lead with an email address</option>
                  {candidates.data?.candidates.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.businessName} ({entry.permissionStatus.replace(/_/g, ' ')})
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-[12px] font-medium text-zinc-600">
                Recipient
                <select value={contactEmail} onChange={(event) => setContactEmail(event.target.value)} className="mt-1 h-9 w-full rounded-lg border border-zinc-300 bg-white px-2.5 text-[13px]">
                  {candidate?.addresses.map((address) => (
                    <option key={address}>{address}</option>
                  ))}
                </select>
              </label>
            </div>
            <input value={subject} onChange={(event) => setSubject(event.target.value)} placeholder="Subject" className="h-9 w-full rounded-lg border border-zinc-300 px-2.5 text-[13px]" />
            <textarea value={body} onChange={(event) => setBody(event.target.value)} rows={5} placeholder="Write a professional, specific message." className="w-full rounded-lg border border-zinc-300 p-2.5 text-[13px]" />
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={!leadId || !contactEmail || body.trim().length < 10 || busy === 'save'}
                loading={busy === 'save'}
                onClick={async () => {
                  setBusy('save')
                  const result = await adminPost<{ message: EmailMessageDto }>('/api/admin/email/messages', {
                    leadId,
                    contactEmail,
                    subject,
                    body,
                  })
                  if (!result.ok) { setBusy(null); return onError(result.message) }
                  setCreated({ ...result.data.message, leadName: candidate?.businessName ?? '', leadId })
                  onChanged()
                  setBusy(null)
                }}
              >
                Save draft
              </Button>
              <Button
                variant="ghost"
                disabled={!leadId || !contactEmail || busy === 'research'}
                loading={busy === 'research'}
                onClick={async () => {
                  setBusy('research')
                  const result = await adminPost<{ message: EmailMessageDto }>('/api/admin/email/drafts/from-research', { leadId, contactEmail })
                  if (!result.ok) { setBusy(null); return onError(result.message) }
                  setCreated({ ...result.data.message, leadName: candidate?.businessName ?? '', leadId })
                  onChanged()
                  setBusy(null)
                }}
              >
                Prepare from approved research
              </Button>
            </div>
            {created && <DraftEditor draft={created} canWrite={canWrite} onChanged={() => { onChanged(); inbox.reload() }} />}
          </div>
        ) : (
          <p className="text-[13px] text-zinc-500">Your role is read-only.</p>
        )}
      </Card>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        <Card padded={false} title="Inbox" description="Open and replied conversations. Archived threads stay in the lead record.">
          {inbox.loading ? (
            <Skeleton rows={4} />
          ) : inbox.error ? (
            <Notice tone="error" title="Could not load the inbox">{inbox.error.message}</Notice>
          ) : !inbox.data?.conversations.length ? (
            <EmptyState icon={Inbox} title="No conversations yet" body="Start with a draft above. Replies appear here once the provider forwards them." />
          ) : (
            <ul className="divide-y divide-zinc-100">
              {inbox.data.conversations.map((conversation) => (
                <li key={conversation.id}>
                  <button
                    type="button"
                    onClick={() => onSelect(conversation.id)}
                    className={`w-full px-5 py-3 text-left hover:bg-zinc-50 ${selected === conversation.id ? 'bg-zinc-50' : ''}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className="truncate text-[13.5px] font-semibold text-zinc-900">{conversation.leadName}</p>
                      <span className="shrink-0 text-[11.5px] text-zinc-500">{relativeTime(conversation.lastMessageAt)}</span>
                    </div>
                    <p className="truncate text-[12.5px] text-zinc-600">{conversation.subject}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      <Badge tone={conversation.status === 'replied' ? 'green' : conversation.unread ? 'amber' : 'neutral'}>
                        {conversation.status}
                      </Badge>
                      {conversation.unread && <span className="text-[11px] font-semibold text-sky-700">Unread</span>}
                      {!conversation.permissionStatus.includes('email') && conversation.permissionStatus !== 'multiple' && (
                        <span className="text-[11px] text-red-600">No email permission</span>
                      )}
                      {conversation.suppressed && <span className="text-[11px] text-red-600">Suppressed</span>}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {selected ? (
          <ConversationPanel conversationId={selected} canWrite={canWrite} onChanged={() => { inbox.reload(); onChanged() }} />
        ) : (
          <Card title="Conversation" description="Choose a conversation from the inbox.">
            <div className="flex flex-col items-center gap-2 py-8 text-center text-[13px] text-zinc-500">
              <ShieldAlert className="size-6 text-zinc-400" aria-hidden />
              A public email address is not consent. Every send is checked against recorded permission and the suppression list.
            </div>
          </Card>
        )}
      </div>
    </div>
  )
}

function SentTab() {
  const sent = useAdminQuery<{ messages: SentRow[] }>('/api/admin/email/sent')
  return (
    <Card padded={false} title="Sent emails" description="Accepted by the provider is not the same as delivered. Delivery comes from provider events.">
      {sent.loading ? (
        <Skeleton rows={4} />
      ) : sent.error ? (
        <Notice tone="error" title="Could not load sent email">{sent.error.message}</Notice>
      ) : !sent.data?.messages.length ? (
        <EmptyState icon={Send} title="Nothing sent yet" body="Approved messages appear here after the provider accepts them." />
      ) : (
        <Table
          head={
            <tr>
              <Th>Business</Th>
              <Th>Recipient</Th>
              <Th>Subject</Th>
              <Th>Status</Th>
              <Th>Sent</Th>
            </tr>
          }
        >
          {sent.data.messages.map((message) => (
            <tr key={message.id}>
              <Td className="font-medium text-zinc-900">{message.leadName}</Td>
              <Td>{message.toEmail}</Td>
              <Td className="max-w-xs truncate">{message.subject}</Td>
              <Td>
                <Badge tone={tone(message.status) as 'green' | 'red' | 'amber' | 'neutral'}>{messageStatusLabel(message.status)}</Badge>
                {message.error && <p className="mt-1 text-[11.5px] text-red-600">{message.error}</p>}
              </Td>
              <Td className="whitespace-nowrap">{formatDateTime(message.sentAt, 'Africa/Nairobi')}</Td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  )
}

function DraftsTab({ canWrite, onChanged }: { canWrite: boolean; onChanged: () => void }) {
  const drafts = useAdminQuery<{ messages: DraftRow[] }>('/api/admin/email/drafts')
  const [selected, setSelected] = useState<string | null>(null)
  const current = drafts.data?.messages.find((entry) => entry.id === selected)
  return (
    <div className="space-y-4">
      <Card padded={false} title="Drafts and approvals" description="AI-prepared and manual drafts stay drafts until a person approves them.">
        {drafts.loading ? (
          <Skeleton rows={4} />
        ) : drafts.error ? (
          <Notice tone="error" title="Could not load drafts">{drafts.error.message}</Notice>
        ) : !drafts.data?.messages.length ? (
          <EmptyState icon={Mail} title="No drafts" body="Write a message from the inbox tab. Nothing is sent automatically." />
        ) : (
          <Table
            head={
              <tr>
                <Th>Business</Th>
                <Th>Subject</Th>
                <Th>Status</Th>
                <Th>Source</Th>
                <Th>Updated</Th>
                <Th />
              </tr>
            }
          >
            {drafts.data.messages.map((message) => (
              <tr key={message.id}>
                <Td className="font-medium text-zinc-900">{message.leadName || message.toEmail}</Td>
                <Td className="max-w-xs truncate">{message.subject}</Td>
                <Td>
                  <Badge tone={tone(message.status) as 'green' | 'red' | 'amber' | 'neutral'}>{messageStatusLabel(message.status)}</Badge>
                </Td>
                <Td>{message.aiGenerated ? 'Research-assisted' : 'Manual'}</Td>
                <Td className="whitespace-nowrap">{relativeTime(message.updatedAt)}</Td>
                <Td>
                  <button type="button" className="text-[12.5px] font-semibold text-forest hover:underline" onClick={() => setSelected(message.id)}>
                    Review
                  </button>
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {current && <DraftEditor key={current.id} draft={current} canWrite={canWrite} onChanged={() => { drafts.reload(); onChanged() }} />}
    </div>
  )
}

function FollowupsTab({ canWrite, onChanged }: { canWrite: boolean; onChanged: () => void }) {
  const followups = useAdminQuery<{ followups: EmailFollowupDto[] }>('/api/admin/email/followups')
  const [busy, setBusy] = useState<string | null>(null)
  const act = async (path: string) => {
    setBusy(path)
    try {
      await adminPost(path)
      followups.reload()
      onChanged()
    } finally { setBusy(null) }
  }
  return (
    <Card padded={false} title="Follow-ups" description="Approval is required by default. Weekdays only, 08:00–18:00 East Africa Time, at least 48 hours apart, maximum three attempts.">
      {followups.loading ? (
        <Skeleton rows={3} />
      ) : followups.error ? (
        <Notice tone="error" title="Could not load follow-ups">{followups.error.message}</Notice>
      ) : !followups.data?.followups.length ? (
        <EmptyState icon={RefreshCw} title="No follow-ups" body="Create one from a conversation. It is a draft until approved." />
      ) : (
        <Table
          head={
            <tr>
              <Th>Business</Th>
              <Th>Attempt</Th>
              <Th>Scheduled</Th>
              <Th>Status</Th>
              <Th />
            </tr>
          }
        >
          {followups.data.followups.map((followup) => (
            <tr key={followup.id}>
              <Td className="font-medium text-zinc-900">{followup.leadName}</Td>
              <Td>#{followup.sequence}</Td>
              <Td className="whitespace-nowrap">{formatDateTime(followup.scheduledAt, 'Africa/Nairobi')}</Td>
              <Td>
                <Badge tone={followup.status === 'sent' ? 'green' : followup.status === 'failed' ? 'red' : followup.status === 'cancelled' ? 'neutral' : 'amber'}>
                  {followupStatusLabel(followup.status)}
                </Badge>
                {followup.note && <p className="mt-1 max-w-xs text-[11.5px] text-zinc-500">{followup.note}</p>}
              </Td>
              <Td>
                                {canWrite && followup.status === 'awaiting_approval' && (
                  <button type="button" className="text-[12.5px] font-semibold text-forest hover:underline inline-flex items-center gap-1" disabled={busy !== null} onClick={() => void act(`/api/admin/email/followups/${followup.id}/approve`)}>{busy === `/api/admin/email/followups/${followup.id}/approve` && <span className="size-3 animate-spin rounded-full border-2 border-forest border-t-transparent" aria-hidden />} Approve</button>
                )}
                {canWrite && followup.status === 'scheduled' && (
                  <button type="button" className="ml-3 text-[12.5px] font-semibold text-forest hover:underline inline-flex items-center gap-1" disabled={busy !== null} onClick={() => void act(`/api/admin/email/followups/${followup.id}/pause`)}>{busy === `/api/admin/email/followups/${followup.id}/pause` && <span className="size-3 animate-spin rounded-full border-2 border-forest border-t-transparent" aria-hidden />} Pause</button>
                )}
                {canWrite && ['awaiting_approval', 'scheduled', 'paused'].includes(followup.status) && (
                  <button type="button" className="ml-3 text-[12.5px] font-semibold text-red-700 hover:underline inline-flex items-center gap-1" disabled={busy !== null} onClick={() => void act(`/api/admin/email/followups/${followup.id}/cancel`)}>
                    {busy === `/api/admin/email/followups/${followup.id}/cancel` && <span className="size-3 animate-spin rounded-full border-2 border-red-400 border-t-transparent" aria-hidden />} Cancel
                  </button>
                )}
              </Td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  )
}

function UnmatchedTab({ canWrite, onChanged }: { canWrite: boolean; onChanged: () => void }) {
  const unmatched = useAdminQuery<{ unmatched: EmailUnmatchedDto[] }>('/api/admin/email/unmatched')
  const inbox = useAdminQuery<{ conversations: EmailConversationDto[] }>('/api/admin/email/inbox')
  const [target, setTarget] = useState('')
  const [message, setMessage] = useState('')
  return (
    <Card padded={false} title="Unmatched replies" description="Nothing is attached to a business automatically when the sender or thread is uncertain.">
      {message && <p className="px-5 pt-4 text-[12.5px] text-red-700">{message}</p>}
      {unmatched.loading ? (
        <Skeleton rows={3} />
      ) : !unmatched.data?.unmatched.length ? (
        <EmptyState icon={ShieldAlert} title="No unmatched replies" body="Replies that cannot be matched with confidence wait here for a person." />
      ) : (
        <ul className="divide-y divide-zinc-100">
          {unmatched.data.unmatched.map((entry) => (
            <li key={entry.id} className="space-y-2 px-5 py-4">
              <div className="flex flex-wrap items-center gap-2 text-[12px] text-zinc-500">
                <Badge tone="amber">{entry.reason.replace(/_/g, ' ')}</Badge>
                <span>{entry.fromEmail}</span>
                <span>· {relativeTime(entry.createdAt)}</span>
              </div>
              <p className="text-[13px] font-semibold text-zinc-900">{entry.subject || '(no subject)'}</p>
              <pre className="max-h-32 overflow-y-auto whitespace-pre-wrap font-sans text-[12.5px] text-zinc-600">{entry.body}</pre>
              {canWrite && (
                <div className="flex flex-wrap items-center gap-2">
                  <select value={target} onChange={(event) => setTarget(event.target.value)} className="h-8 rounded-lg border border-zinc-300 bg-white px-2 text-[12px]">
                    <option value="">Choose a conversation</option>
                    {inbox.data?.conversations.map((conversation) => (
                      <option key={conversation.id} value={conversation.id}>
                        {conversation.leadName} — {conversation.contactEmail}
                      </option>
                    ))}
                  </select>
                  <Button
                    variant="secondary"
                    disabled={!target}
                    onClick={async () => {
                      const result = await adminPost(`/api/admin/email/unmatched/${entry.id}/link`, { conversationId: target })
                      if (!result.ok) return setMessage(result.message)
                      unmatched.reload()
                      onChanged()
                    }}
                  >
                    Link to conversation
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={async () => {
                      const result = await adminPost(`/api/admin/email/unmatched/${entry.id}/discard`)
                      if (!result.ok) return setMessage(result.message)
                      unmatched.reload()
                      onChanged()
                    }}
                  >
                    Discard
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

