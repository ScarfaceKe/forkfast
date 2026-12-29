import { Brain, RefreshCw, ShieldCheck, TriangleAlert } from 'lucide-react'
import { useState } from 'react'

import type { AiDashboardResponse, AiProviderMonitorDto } from '../../shared/ai'
import { AI_RESUME_MESSAGE, BOTH_AI_UNAVAILABLE_BANNER } from '../../shared/ai'
import { Badge, Button, Card, EmptyState, Notice, PageHeader, Skeleton, Stat, Table, Td, Th } from '../components/ui'
import { adminPost, formatDateTime, relativeTime } from '../lib/api'
import { useAdminQuery } from '../lib/use-api'

const statusTone = (status: string): 'green' | 'amber' | 'red' | 'blue' | 'neutral' => {
  if (status === 'available') return 'green'
  if (status === 'unknown' || status === 'rate_limited' || status === 'outage' || status === 'network_error') return 'amber'
  if (status === 'daily_quota_exhausted') return 'blue'
  if (status === 'invalid_credentials' || status === 'insufficient_credits' || status === 'unapproved' || status === 'unsupported_model' || status === 'not_configured') return 'red'
  return 'neutral'
}

function ProviderCard({ provider, timezone }: { provider: AiProviderMonitorDto; timezone: string }) {
  const quota = provider.quota
  return (
    <Card
      title={`${provider.displayName} (${provider.provider === 'gemini' ? 'primary' : 'automatic fallback'})`}
      description="Only verified free-tier models are allowed. Requests stop before any paid overage."
      action={<Badge tone={statusTone(provider.status)}>{provider.statusLabel}</Badge>}
    >
      <dl className="grid gap-x-6 gap-y-3 text-[13px] sm:grid-cols-2">
        <div>
          <dt className="text-zinc-500">Connection status</dt>
          <dd className="font-medium text-zinc-900">{provider.available ? 'Connected and eligible' : provider.keyPresent ? 'Key present — blocked or checking' : 'Key missing'}</dd>
        </div>
        <div>
          <dt className="text-zinc-500">Model in use{provider.visionModel && provider.visionModel !== provider.model ? ' / vision' : ''}</dt>
          <dd className="font-mono text-[12px] text-zinc-900">{provider.model ?? '—'}{provider.visionModel && provider.visionModel !== provider.model ? ` / ${provider.visionModel}` : ''}</dd>
        </div>
        <div>
          <dt className="text-zinc-500">Quota status</dt>
          <dd className="text-zinc-900">
            {quota.quotaStatus.replace(/_/g, ' ')} — {quota.requestsToday}/{quota.dailyRequestCap} requests today
            {quota.blockedUntil ? ` — next eligible ${formatDateTime(quota.blockedUntil, timezone)}` : ''}
          </dd>
        </div>
        <div>
          <dt className="text-zinc-500">Local rate guard</dt>
          <dd className="text-zinc-900">
            {quota.requestsLastMinute}/{quota.requestsPerMinuteCap} requests/min · {quota.tokensLastMinute.toLocaleString()}/{quota.tokensPerMinuteCap.toLocaleString()} tokens/min
          </dd>
        </div>
        <div>
          <dt className="text-zinc-500">Last successful request</dt>
          <dd>{provider.lastSuccessAt ? `${relativeTime(provider.lastSuccessAt)} (${formatDateTime(provider.lastSuccessAt, timezone)})` : '—'}</dd>
        </div>
        <div>
          <dt className="text-zinc-500">Last error</dt>
          <dd className="text-zinc-900">
            {provider.lastError ? <span className="text-red-700">{provider.lastError}</span> : 'None'}
            {provider.lastErrorAt ? <span className="block text-[11px] text-zinc-500">{formatDateTime(provider.lastErrorAt, timezone)}</span> : null}
          </dd>
        </div>
        <div>
          <dt className="text-zinc-500">Requests processed</dt>
          <dd className="text-zinc-900">{provider.requestsProcessed} succeeded · {provider.requestsFailed} failed</dd>
        </div>
        <div>
          <dt className="text-zinc-500">Models available to this key</dt>
          <dd className="text-zinc-900">{provider.modelsAvailable.length ? `${provider.modelsAvailable.length} listed · free-eligible: ${provider.eligibleModels.join(', ')}` : 'Not checked yet'}</dd>
        </div>
      </dl>
      {provider.statusMessage && provider.status !== 'available' && (
        <p className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-900">{provider.statusMessage}</p>
      )}
    </Card>
  )
}

export function AiProvidersPage({ canWrite }: { canWrite: boolean }) {
  const { data, error, loading, reload } = useAdminQuery<AiDashboardResponse>('/api/admin/ai/dashboard')
  const [refreshing, setRefreshing] = useState(false)
  const [notice, setNotice] = useState<{ tone: 'info' | 'error'; title: string; text: string } | null>(null)
  const timezone = 'Africa/Nairobi'

  const refresh = async () => {
    setRefreshing(true)
    setNotice(null)
    const result = await adminPost<{ probes: { provider: string; ok: boolean; status: string; message: string }[] }>('/api/admin/ai/refresh')
    setRefreshing(false)
    if (!result.ok) {
      setNotice({ tone: 'error', title: 'Connection check failed', text: result.message })
      return
    }
    const summary = result.data.probes.map((probe) => `${probe.provider}: ${probe.ok ? 'OK' : 'blocked'} — ${probe.message}`).join(' | ')
    setNotice({ tone: 'info', title: 'Connection check completed', text: summary || 'No providers needed a check.' })
    reload()
  }

  if (loading && !data) {
    return (
      <div className="space-y-4">
        <PageHeader title="AI providers" description="Central free-only AI router: Gemini primary, Groq automatic fallback." />
        <Skeleton rows={8} />
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="AI providers"
        description="Central free-only AI router: Gemini is primary, Groq is the automatic fallback, and tasks queue when both are out of verified free capacity."
        badge={<Badge tone="green">Zero-paid guard on</Badge>}
        actions={
          <Button variant="secondary" onClick={() => void refresh()} loading={refreshing} disabled={!canWrite}>
            <RefreshCw className="size-3.5" aria-hidden /> Check connections
          </Button>
        }
      />

      {error && <Notice tone="error" title="Could not load AI status">{error.message}</Notice>}
      {notice && <Notice tone={notice.tone} title={notice.title}>{notice.text}</Notice>}

      {data?.global.bothUnavailable && (
        <div role="alert" className="rounded-2xl border-2 border-red-300 bg-red-50 p-4 text-red-950">
          <div className="flex items-start gap-3">
            <TriangleAlert className="mt-0.5 size-5 shrink-0" aria-hidden />
            <div className="space-y-1 text-[13px]">
              <p className="text-sm font-bold tracking-wide">{BOTH_AI_UNAVAILABLE_BANNER}</p>
              {data.providers.map((provider) => (
                <p key={provider.provider}>
                  <span className="font-semibold capitalize">{provider.provider}:</span> {provider.statusLabel}
                </p>
              ))}
              <p>
                <span className="font-semibold">Pending tasks:</span> {data.global.pendingJobs}
              </p>
              <p>{AI_RESUME_MESSAGE}</p>
              <p>All non-AI functionality continues operating normally. No paid provider is called.</p>
            </div>
          </div>
        </div>
      )}

      {data && (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
            <Stat label="Current provider" value={data.global.currentProvider === 'none' ? 'None (queued)' : data.global.currentProvider === 'gemini' ? 'Gemini (primary)' : 'Groq (fallback)'} hint={data.global.automaticSwitching ? 'Automatic switching enabled' : 'Manual'} />
            <Stat label="Pending AI jobs" value={data.global.pendingJobs} tone={data.global.pendingJobs ? 'warn' : 'neutral'} hint={`${data.queue.waitingForAi} waiting for capacity`} />
            <Stat label="Completed AI jobs" value={data.global.completedJobs} hint="Durable jobs succeeded" />
            <Stat label="Failed AI jobs" value={data.global.failedJobs} tone={data.global.failedJobs ? 'warn' : 'neutral'} hint="Non-capacity failures" />
            <Stat label="Paid API spending" value="$0.00" tone="ok" icon={ShieldCheck} hint="Never bills; paid usage requires separate approval" />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            {data.providers.map((provider) => (
              <ProviderCard key={provider.provider} provider={provider} timezone={timezone} />
            ))}
          </div>

          <Card title="Global AI status" description="Real router and queue state from the database.">
            <dl className="grid gap-x-6 gap-y-3 text-[13px] sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <dt className="text-zinc-500">Automatic switching</dt>
                <dd className="font-medium text-zinc-900">{data.global.automaticSwitching ? 'Active — Gemini first, then Groq, then queue' : 'Off'}</dd>
              </div>
              <div>
                <dt className="text-zinc-500">Last recovery event</dt>
                <dd className="text-zinc-900">
                  {data.global.lastRecoveryAt ? `${formatDateTime(data.global.lastRecoveryAt, timezone)} — ${data.global.lastRecoveryDetail ?? 'Processing resumed.'}` : 'No recovery event recorded yet'}
                </dd>
              </div>
              <div>
                <dt className="text-zinc-500">Paid API spending</dt>
                <dd className="font-medium text-emerald-700">$0.00 — zero-paid guard active</dd>
              </div>
              <div>
                <dt className="text-zinc-500">Pending / completed / failed AI jobs</dt>
                <dd className="text-zinc-900">{data.global.pendingJobs} / {data.global.completedJobs} / {data.global.failedJobs}</dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-zinc-500">Policy</dt>
                <dd className="text-zinc-700">{data.policy.note}</dd>
              </div>
            </dl>
          </Card>

          <Card padded={false} title="Provider switching history" description="Recorded automatically when routing changes between Gemini, Groq and the queue.">
            {data.global.switchHistory.length === 0 ? (
              <EmptyState icon={Brain} title="No switches yet" body="The first provider request, failover or recovery will appear here." />
            ) : (
              <Table
                head={
                  <tr>
                    <Th>When</Th>
                    <Th>From</Th>
                    <Th>To</Th>
                    <Th>Reason</Th>
                    <Th>Task</Th>
                    <Th>Detail</Th>
                  </tr>
                }
              >
                {data.global.switchHistory.map((entry) => (
                  <tr key={entry.id}>
                    <Td className="whitespace-nowrap">{formatDateTime(entry.createdAt, timezone)}</Td>
                    <Td className="capitalize">{entry.fromProvider ?? 'none'}</Td>
                    <Td className="capitalize">{entry.toProvider ?? 'queued'}</Td>
                    <Td>{entry.reason}</Td>
                    <Td>{entry.task ?? '—'}</Td>
                    <Td className="max-w-[380px] text-[12px] text-zinc-600">{entry.detail ?? '—'}</Td>
                  </tr>
                ))}
              </Table>
            )}
          </Card>

          <Card padded={false} title="Recent AI requests" description="Provider, model, token counts and failures; API keys are never stored or shown.">
            {data.recentUsage.length === 0 ? (
              <EmptyState icon={Brain} title="No AI requests recorded yet" body="Screenshot extraction and research use the central router." />
            ) : (
              <Table
                head={
                  <tr>
                    <Th>When</Th>
                    <Th>Provider</Th>
                    <Th>Model</Th>
                    <Th>Task</Th>
                    <Th>Status</Th>
                    <Th>Tokens</Th>
                    <Th>Latency</Th>
                    <Th>Error</Th>
                  </tr>
                }
              >
                {data.recentUsage.map((entry) => (
                  <tr key={entry.id}>
                    <Td className="whitespace-nowrap">{relativeTime(entry.createdAt)}</Td>
                    <Td className="capitalize">{entry.provider}</Td>
                    <Td className="font-mono text-[11px]">{entry.model}</Td>
                    <Td>{entry.task}</Td>
                    <Td>
                      <Badge tone={entry.status === 'success' ? 'green' : entry.status === 'blocked' ? 'neutral' : 'red'}>
                        {entry.status}{entry.requestSent ? '' : ' (local guard)'}
                      </Badge>
                    </Td>
                    <Td>{entry.inputTokens + entry.outputTokens}</Td>
                    <Td>{entry.latencyMs === null ? '—' : `${entry.latencyMs} ms`}</Td>
                    <Td className="max-w-[320px] text-[12px] text-red-700">{entry.errorKind ? `${entry.errorKind}${entry.httpStatus ? ` (HTTP ${entry.httpStatus})` : ''}` : '—'}</Td>
                  </tr>
                ))}
              </Table>
            )}
          </Card>
        </>
      )}
    </div>
  )
}
