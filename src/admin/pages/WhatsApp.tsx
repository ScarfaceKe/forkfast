import { useEffect, useState } from 'react'

import { adminGet, adminPost, adminPut } from '../lib/api'
import { formatDateTime } from '../lib/api'

interface Connection {
  status: string
  phoneNumber: string | null
  displayName: string | null
  qrCode: string | null
  qrExpiresAt: string | null
  pairingCode: string | null
  pairingCodeExpiresAt: string | null
  lastConnectedAt: string | null
  lastIncomingAt: string | null
  lastOutgoingAt: string | null
  lastHealthCheckAt: string | null
  reconnectAttempts: number
  lastError: string | null
  serviceConfigured: boolean
}

interface Usage {
  conversations: number
  messages: number
  inbound: number
  outbound: number
  pendingApprovals: number
  unmatched: number
  suppressed: number
}

interface Settings {
  autoReplyEnabled: boolean
  autoFollowupEnabled: boolean
  maxFollowups: number
  followupFirstDays: number
  followupSecondDays: number
  businessHoursStart: number
  businessHoursEnd: number
  timezone: string
  manualTakeoverDefault: boolean
  allowedAutoTypes: string[]
  pauseAll: boolean
}

interface Conversation {
  id: string
  leadId: string
  leadName: string
  category: string | null
  phone: string
  jid: string
  status: string
  stage: string
  automationPaused: boolean
  unread: boolean
  lastMessageAt: string | null
  lastInboundAt: string | null
  createdAt: string
  updatedAt: string
}

interface Message {
  id: string
  conversationId: string
  direction: 'outbound' | 'inbound' | 'note'
  status: string
  body: string
  messageType: string
  aiGenerated: boolean
  classification: string | null
  createdAt: string
  providerMessageId: string | null
  error: string | null
}

interface ConversationDetail {
  conversation: Conversation & { messages: Message[] }
  followups: { id: string; sequence: number; scheduledAt: string; status: string }[]
  replyCandidates: Record<string, { candidates: string[]; selectedIndex: number; selectedText: string; reasoning: string | null; autoSent: boolean }>
}

interface VariantStat {
  variant: number
  sent: number
  replied: number
  replyRate: number
}

interface Unmatched {
  id: string
  fromJid: string
  fromPhone: string
  body: string
  messageType: string
  reason: string
  status: string
  createdAt: string
}

export function WhatsAppPage({ canWrite }: { canWrite: boolean }) {
  const [connection, setConnection] = useState<Connection | null>(null)
  const [usage, setUsage] = useState<Usage | null>(null)
  const [settings, setSettings] = useState<Settings | null>(null)
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<ConversationDetail | null>(null)
  const [unmatched, setUnmatched] = useState<Unmatched[]>([])
  const [error, setError] = useState<string | null>(null)
  const [phone, setPhone] = useState('')
  const [leadId, setLeadId] = useState('')
  const [pairingPhone, setPairingPhone] = useState('')
  const [pairingCode, setPairingCode] = useState<string | null>(null)
  const [serviceBusy, setServiceBusy] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [variantStats, setVariantStats] = useState<VariantStat[]>([])

  const load = async () => {
    setError(null)
    const [s, c, u] = await Promise.all([
      adminGet<{ settings: Settings }>('/api/admin/whatsapp/automation'),
      adminGet<{ connection: Connection; usage: Usage; settings: Settings }>('/api/admin/whatsapp'),
      adminGet<{ conversations: Conversation[] }>('/api/admin/whatsapp/conversations'),
    ])
    if (s.ok) setSettings(s.data.settings)
    if (c.ok) { setConnection(c.data.connection); setUsage(c.data.usage); if (!settings) setSettings(c.data.settings) }
    if (u.ok) setConversations(u.data.conversations)
    const un = await adminGet<{ unmatched: Unmatched[] }>('/api/admin/whatsapp/unmatched')
    if (un.ok) setUnmatched(un.data.unmatched)
    const vs = await adminGet<{ variants: VariantStat[] }>('/api/admin/whatsapp/first-contact/variants')
    if (vs.ok) setVariantStats(vs.data.variants)
  }

  useEffect(() => { load() }, [])

  const loadDetail = async (id: string) => {
    setBusy(`detail:${id}`)
    setSelectedId(id)
    try {
      const res = await adminGet<ConversationDetail>(`/api/admin/whatsapp/conversations/${id}`)
      if (res.ok) setDetail(res.data)
    } finally { setBusy(null) }
  }

  const doConnect = async () => { await load() }

  const serviceConnect = async () => {
    setServiceBusy(true)
    setError(null)
    const res = await adminPost('/api/admin/whatsapp/service/connect', {})
    if (!res.ok) setError(res.message)
    // The QR code is pushed by the service a moment after connect returns, so
    // poll briefly to surface it instead of requiring a manual refresh.
    for (let i = 0; i < 6; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1000))
      await load()
    }
    setServiceBusy(false)
  }
  const serviceDisconnect = async () => {
    setServiceBusy(true)
    setError(null)
    const res = await adminPost('/api/admin/whatsapp/service/disconnect', {})
    if (!res.ok) setError(res.message)
    await load()
    setServiceBusy(false)
  }
  const serviceLogout = async () => {
    setServiceBusy(true)
    setError(null)
    const res = await adminPost('/api/admin/whatsapp/service/logout', {})
    if (!res.ok) setError(res.message)
    setPairingCode(null)
    await load()
    setServiceBusy(false)
  }
  const requestPairingCode = async () => {
    if (!pairingPhone) return
    setServiceBusy(true)
    setError(null)
    const res = await adminPost<{ code: string | null }>('/api/admin/whatsapp/service/pairing-code', { phoneNumber: pairingPhone })
    if (res.ok) setPairingCode(res.data.code)
    else setError(res.message)
    await load()
    setServiceBusy(false)
  }

  const togglePauseAll = async () => {
    if (!settings) return
    setBusy('pauseAll')
    try {
      await adminPut('/api/admin/whatsapp/automation', { pauseAll: !settings.pauseAll })
      await load()
    } finally { setBusy(null) }
  }

  const markNotInterested = async () => {
    if (!selectedId) return
    setBusy('notInterested')
    try {
      await adminPost(`/api/admin/whatsapp/conversations/${selectedId}/not-interested`, {})
      await loadDetail(selectedId)
      await load()
    } finally { setBusy(null) }
  }

  const pauseAuto = async () => {
    if (!selectedId) return
    setBusy('pauseAuto')
    try {
      await adminPost(`/api/admin/whatsapp/conversations/${selectedId}/pause-automation`, {})
      await loadDetail(selectedId)
    } finally { setBusy(null) }
  }

  const resumeAuto = async () => {
    if (!selectedId) return
    setBusy('resumeAuto')
    try {
      await adminPost(`/api/admin/whatsapp/conversations/${selectedId}/resume-automation`, {})
      await loadDetail(selectedId)
    } finally { setBusy(null) }
  }

  const firstContact = async () => {
    if (!leadId || !phone) return
    setBusy('firstContact')
    try {
      await adminPost('/api/admin/whatsapp/first-contact', { leadId, phone })
      setLeadId(''); setPhone('')
      await load()
    } finally { setBusy(null) }
  }

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">WhatsApp sales assistant</h1>
      {error && <div className="text-red-600">{error}</div>}

      <section className="rounded border p-4 space-y-2">
        <h2 className="font-medium">Connection</h2>
        <p>Status: {connection?.status ?? '—'}</p>
        <p>Phone: {connection?.phoneNumber ?? '—'}</p>
        <p>Name: {connection?.displayName ?? '—'}</p>
        <p>Last connected: {formatDateTime(connection?.lastConnectedAt ?? null, 'Africa/Nairobi')}</p>
        <p>Last error: {connection?.lastError ?? '—'}</p>
        {connection?.pairingCode && !connection?.qrCode && (
          <div className="text-lg font-mono tracking-widest bg-blue-50 px-4 py-2 rounded">{connection.pairingCode}</div>
        )}
        {connection?.qrCode && !connection?.pairingCode && <img src={connection.qrCode} alt="QR code" className="w-48 h-48" />}
        {pairingCode && (
          <div className="text-lg font-mono tracking-widest bg-blue-50 px-4 py-2 rounded">{pairingCode}</div>
        )}
        <div className="flex gap-2 flex-wrap">
          <button type="button" onClick={doConnect} className="px-3 py-1 border rounded bg-gray-100 hover:bg-gray-200 cursor-pointer disabled:opacity-50" disabled={serviceBusy}>Refresh</button>
          <button type="button" onClick={serviceConnect} className="px-3 py-1 border rounded bg-blue-600 text-white hover:bg-blue-700 cursor-pointer disabled:opacity-50" disabled={serviceBusy}>Start connection</button>
          <button type="button" onClick={serviceDisconnect} className="px-3 py-1 border rounded bg-gray-100 hover:bg-gray-200 cursor-pointer disabled:opacity-50" disabled={serviceBusy}>Disconnect</button>
          <button type="button" onClick={serviceLogout} className="px-3 py-1 border rounded bg-gray-100 hover:bg-gray-200 cursor-pointer disabled:opacity-50" disabled={serviceBusy}>Logout</button>
        </div>
        <div className="flex gap-2 flex-wrap items-center">
          <input className="border px-2 py-1" placeholder="Phone number (e.g. 0740413458 or 254740413458)" value={pairingPhone} onChange={(e) => setPairingPhone(e.target.value)} />
          <button type="button" onClick={requestPairingCode} className="px-3 py-1 border rounded bg-blue-600 text-white hover:bg-blue-700 cursor-pointer disabled:opacity-50" disabled={serviceBusy || !pairingPhone}>Get pairing code</button>
        </div>
        <p className="text-xs text-gray-500">Enter your WhatsApp number. You can type it as 0740413458 or 254740413458. Then open WhatsApp on your phone, go to Linked Devices, tap "Link with phone number", and enter the code shown above within 60 seconds.</p>
        <p className="text-xs text-amber-600">If you see "rate-limited", wait 30-60 minutes before trying again. WhatsApp limits how often pairing codes can be requested.</p>
        <p className="text-xs text-gray-500">Scan the QR code above, or request a pairing code and enter it in WhatsApp (Linked Devices → Link with phone number). The connection persists across restarts.</p>
      </section>

      <section className="rounded border p-4 space-y-2">
        <h2 className="font-medium">Usage</h2>
        {usage && (
          <ul className="grid grid-cols-2 gap-2 text-sm">
            <li>Conversations: {usage.conversations}</li>
            <li>Messages: {usage.messages}</li>
            <li>Inbound: {usage.inbound}</li>
            <li>Outbound: {usage.outbound}</li>
            <li>Pending approvals: {usage.pendingApprovals}</li>
            <li>Unmatched: {usage.unmatched}</li>
            <li>Suppressed: {usage.suppressed}</li>
          </ul>
        )}
      </section>

      <section className="rounded border p-4 space-y-2">
        <h2 className="font-medium">Automation</h2>
        {settings && (
          <div className="space-y-1 text-sm">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={settings.pauseAll} onChange={togglePauseAll} disabled={!canWrite || busy !== null} />
              Pause all outgoing {busy === 'pauseAll' && <span className="size-3 animate-spin rounded-full border-2 border-gray-400 border-t-transparent" aria-hidden />}
            </label>
            <p>Auto reply: {settings.autoReplyEnabled ? 'on' : 'off'}</p>
            <p>Auto follow-up: {settings.autoFollowupEnabled ? 'on' : 'off'}</p>
            <p>Max follow-ups: {settings.maxFollowups}</p>
            <p>Business hours: {settings.businessHoursStart}:00–{settings.businessHoursEnd}:00 {settings.timezone}</p>
          </div>
        )}
      </section>

      <section className="rounded border p-4 space-y-2">
        <h2 className="font-medium">First contact</h2>
        {canWrite && (
          <div className="flex gap-2 flex-wrap">
            <input className="border px-2 py-1" placeholder="Lead ID" value={leadId} onChange={(e) => setLeadId(e.target.value)} />
            <input className="border px-2 py-1" placeholder="Phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
            <button onClick={firstContact} disabled={busy !== null || !canWrite} className="px-3 py-1 border rounded inline-flex items-center gap-2">{busy === 'firstContact' && <span className="size-3 animate-spin rounded-full border-2 border-gray-400 border-t-transparent" aria-hidden />} Send first contact</button>
          </div>
        )}
      </section>

      <section className="rounded border p-4 space-y-2">
        <h2 className="font-medium">First-contact reply rates by approach</h2>
        {variantStats.length === 0 ? (
          <p className="text-sm text-gray-500">No first-contact messages sent yet.</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {variantStats.map((v) => (
              <li key={v.variant}>
                Approach {v.variant + 1}: sent {v.sent}, replied {v.replied}, reply rate {(v.replyRate * 100).toFixed(0)}%
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded border p-4 space-y-2">
        <h2 className="font-medium">Conversations</h2>
        <div className="grid grid-cols-3 gap-4">
          <div className="col-span-1 border rounded p-2 max-h-80 overflow-auto">
            {conversations.map((c) => (
              <button key={c.id} onClick={() => loadDetail(c.id)} className={`block w-full text-left px-2 py-1 rounded ${selectedId === c.id ? 'bg-gray-200' : ''}`}>
                <div className="font-medium">{c.leadName}</div>
                <div className="text-xs text-gray-500">{c.phone} · {c.status} · {c.stage}</div>
              </button>
            ))}
          </div>
          <div className="col-span-2 border rounded p-2">
            {detail ? (
              <div className="space-y-2">
                <div className="font-medium">{detail.conversation.leadName} ({detail.conversation.phone})</div>
                <div className="text-xs text-gray-500">Stage: {detail.conversation.stage} · Status: {detail.conversation.status}</div>
                <div className="flex gap-2">
                  {canWrite && <button onClick={pauseAuto} disabled={busy !== null} className="px-2 py-1 border rounded text-xs inline-flex items-center gap-1">{busy === 'pauseAuto' && <span className="size-3 animate-spin rounded-full border-2 border-gray-400 border-t-transparent" aria-hidden />} Pause automation</button>}
                  {canWrite && <button onClick={resumeAuto} disabled={busy !== null} className="px-2 py-1 border rounded text-xs inline-flex items-center gap-1">{busy === 'resumeAuto' && <span className="size-3 animate-spin rounded-full border-2 border-gray-400 border-t-transparent" aria-hidden />} Resume automation</button>}
                  {canWrite && <button onClick={markNotInterested} disabled={busy !== null} className="px-2 py-1 border rounded text-xs inline-flex items-center gap-1">{busy === 'notInterested' && <span className="size-3 animate-spin rounded-full border-2 border-gray-400 border-t-transparent" aria-hidden />} Mark not interested</button>}
                </div>
                <div className="max-h-60 overflow-auto space-y-1">
                  {detail.conversation.messages?.map((m) => (
                    <div key={m.id} className={`p-2 rounded text-sm ${m.direction === 'inbound' ? 'bg-gray-100' : 'bg-blue-50'}`}>
                      <div className="text-xs text-gray-500">{m.direction} · {m.status} · {formatDateTime(m.createdAt, 'Africa/Nairobi')}</div>
                      <div>{m.body}</div>
                      {detail.replyCandidates?.[m.id] && (
                        <div className="mt-1 text-xs text-gray-600">
                          <div>Candidates: {detail.replyCandidates[m.id].candidates.join(' | ')}</div>
                          <div>Selected: {detail.replyCandidates[m.id].selectedText}</div>
                          <div>Auto-sent: {detail.replyCandidates[m.id].autoSent ? 'yes' : 'no'}</div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <p className="text-gray-500">Select a conversation.</p>
            )}
          </div>
        </div>
      </section>

      <section className="rounded border p-4 space-y-2">
        <h2 className="font-medium">Unmatched inbound</h2>
        <ul className="space-y-1 text-sm">
          {unmatched.map((u) => (
            <li key={u.id} className="border rounded p-2">
              <div className="font-medium">{u.fromPhone}</div>
              <div>{u.body}</div>
              <div className="text-xs text-gray-500">{u.reason} · {formatDateTime(u.createdAt, 'Africa/Nairobi')}</div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
