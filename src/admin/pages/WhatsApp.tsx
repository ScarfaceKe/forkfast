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
  const [codeSeconds, setCodeSeconds] = useState(0)
  const [panel, setPanel] = useState<'choose' | 'code' | 'qr' | null>(null)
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

  const isConnected = connection?.status === 'connected'

  useEffect(() => {
    if (isConnected) { setPanel(null); setPairingCode(null); setCodeSeconds(0) }
  }, [isConnected])

  useEffect(() => {
    if (codeSeconds <= 0) return
    const timer = setTimeout(() => setCodeSeconds((s) => s - 1), 1000)
    return () => clearTimeout(timer)
  }, [codeSeconds])

  useEffect(() => {
    if (!panel || isConnected) return
    // Each poll writes an API request metric row and index entry to D1, so
    // poll less often while the pairing panel is open.
    const timer = setInterval(() => { load() }, 10000)
    return () => clearInterval(timer)
  }, [panel, isConnected])

  // Show a code that is still valid on the server, for example after a reload.
  useEffect(() => {
    if (!connection?.pairingCode || !connection.pairingCodeExpiresAt) return
    const left = Math.max(0, Math.ceil((new Date(connection.pairingCodeExpiresAt).getTime() - Date.now()) / 1000))
    if (left > 0) { setPairingCode(connection.pairingCode); setCodeSeconds(left) }
  }, [connection?.pairingCode, connection?.pairingCodeExpiresAt])

  const serviceConnect = async () => {
    setServiceBusy(true)
    setError(null)
    setPairingCode(null)
    setCodeSeconds(0)
    const res = await adminPost('/api/admin/whatsapp/service/connect', {})
    if (!res.ok) setError(res.message)
    // The QR code is pushed by the service a moment after connect returns, so
    // poll briefly to surface it instead of requiring a manual refresh.
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1000))
      await load()
    }
    setServiceBusy(false)
  }

  const startConnect = async () => {
    setPanel('choose')
    await serviceConnect()
  }

  const serviceDisconnect = async () => {
    setServiceBusy(true)
    setError(null)
    const res = await adminPost('/api/admin/whatsapp/service/disconnect', {})
    if (!res.ok) setError(res.message)
    setPanel(null)
    setPairingCode(null)
    setCodeSeconds(0)
    await load()
    setServiceBusy(false)
  }

  const showQr = async () => {
    setPanel('qr')
    setPairingCode(null)
    // Always start a fresh connection so the QR is new and valid.
    await serviceConnect()
  }

  const requestPairingCode = async () => {
    const number = pairingPhone.trim()
    if (!number) return
    setServiceBusy(true)
    setError(null)
    setPairingCode(null)
    const res = await adminPost<{ code: string | null }>('/api/admin/whatsapp/service/pairing-code', { phoneNumber: number })
    if (res.ok && res.data.code) {
      setPairingCode(res.data.code)
      setCodeSeconds(60)
    } else {
      setError(res.ok ? 'WhatsApp did not return a code. Try again.' : res.message)
    }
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

      <section className="rounded border p-4 space-y-3">
        <div className="flex items-center gap-2">
          <h2 className="font-medium">WhatsApp connection</h2>
          <span className={`text-sm ${isConnected ? 'text-green-700' : 'text-gray-500'}`}>
            {isConnected ? 'Connected' : ['initialising', 'connecting', 'reconnecting'].includes(connection?.status ?? '') ? 'Connecting...' : 'Not connected'}
          </span>
        </div>
        {error && <div className="text-red-600">{error}</div>}
        {isConnected ? (
          <div className="space-y-2">
            <p>Phone: {connection?.phoneNumber ?? '—'}</p>
            <p>Name: {connection?.displayName ?? '—'}</p>
            <p className="text-sm text-gray-500">Last connected: {formatDateTime(connection?.lastConnectedAt ?? null, 'Africa/Nairobi')}</p>
            <button type="button" onClick={serviceDisconnect} disabled={serviceBusy} className="px-3 py-1 border rounded bg-gray-100 hover:bg-gray-200 cursor-pointer disabled:opacity-50 inline-flex items-center gap-2">
              {serviceBusy && <span className="size-3 animate-spin rounded-full border-2 border-gray-500 border-t-transparent" aria-hidden />}
              Disconnect
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {panel === null ? (
              <button type="button" onClick={startConnect} disabled={serviceBusy} className="px-5 py-2 border rounded bg-blue-600 text-white hover:bg-blue-700 cursor-pointer disabled:opacity-50 inline-flex items-center gap-2">
                {serviceBusy && <span className="size-3 animate-spin rounded-full border-2 border-white/40 border-t-white" aria-hidden />}
                Connect
              </button>
            ) : (
              <>
                <div className="flex gap-2">
                  <button type="button" onClick={() => setPanel('code')} className={`px-3 py-2 border rounded cursor-pointer ${panel === 'code' ? 'bg-blue-600 text-white border-blue-600' : 'bg-gray-100 hover:bg-gray-200'}`}>Use code</button>
                  <button type="button" onClick={showQr} disabled={serviceBusy} className={`px-3 py-2 border rounded cursor-pointer disabled:opacity-50 ${panel === 'qr' ? 'bg-blue-600 text-white border-blue-600' : 'bg-gray-100 hover:bg-gray-200'}`}>Use QR code</button>
                </div>

                {panel === 'code' && (
                  <div className="space-y-2">
                    <div className="flex gap-2 flex-wrap items-center">
                      <input className="border px-2 py-1" placeholder="WhatsApp number (e.g. 0740413458)" value={pairingPhone} onChange={(e) => setPairingPhone(e.target.value)} />
                      <button type="button" onClick={requestPairingCode} disabled={serviceBusy || !pairingPhone.trim()} className="px-3 py-1 border rounded bg-blue-600 text-white hover:bg-blue-700 cursor-pointer disabled:opacity-50 inline-flex items-center gap-2">
                        {serviceBusy && <span className="size-3 animate-spin rounded-full border-2 border-white/40 border-t-white" aria-hidden />}
                        Get pairing code
                      </button>
                    </div>
                    {pairingCode && codeSeconds > 0 ? (
                      <div>
                        <div className="text-3xl font-mono tracking-widest bg-blue-50 px-4 py-3 rounded inline-block">{pairingCode}</div>
                        <p className="text-sm text-gray-600 mt-1">Enter this code in WhatsApp within {codeSeconds} seconds.</p>
                      </div>
                    ) : pairingCode ? (
                      <p className="text-sm text-amber-700">Code expired. Click Get pairing code again.</p>
                    ) : (
                      <p className="text-sm text-gray-600">Enter your WhatsApp number, then click Get pairing code. In WhatsApp, open Linked devices, then Link with phone number.</p>
                    )}
                  </div>
                )}

                {panel === 'qr' && (
                  <div className="space-y-2">
                    {connection?.qrCode ? (
                      <img src={connection.qrCode} alt="WhatsApp QR code" className="w-48 h-48" />
                    ) : (
                      <p className="text-sm text-gray-600 inline-flex items-center gap-2">
                        <span className="size-3 animate-spin rounded-full border-2 border-gray-400 border-t-transparent" aria-hidden /> Loading QR code...
                      </p>
                    )}
                    <p className="text-sm text-gray-600">In WhatsApp, open Linked devices, then Link a device, and scan this QR code.</p>
                  </div>
                )}
              </>
            )}
          </div>
        )}
        {!isConnected && connection?.lastError && <p className="text-sm text-amber-700">{connection.lastError}</p>}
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
