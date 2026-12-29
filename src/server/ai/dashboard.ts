// Read model for the AI provider monitoring dashboard. Shows real state from
// provider rows, usage records, switch history and the durable job queue.
import {
  AI_RESUME_MESSAGE,
  BOTH_AI_UNAVAILABLE_BANNER,
  type AiDashboardResponse,
  type AiProviderMonitorDto,
  type AiProviderName,
  type AiProviderStatus,
} from '../../shared/ai'
import { first } from '../db/client'
import type { Env } from '../env'
import {
  aiJobCounts,
  clearExpiredBlocks,
  ensureAiProviderRows,
  getRouterState,
  listProviderRows,
  listSwitches,
  parseModels,
  providerFreeTierConfirmed,
  providerKeyPresent,
  providerStatusLabel,
  recentProviderUsage,
  refreshConfiguredFlags,
  usageSnapshot,
  type AiProviderRow,
} from './state'
import { PROVIDER_ORDER, chooseModel, eligibleFreeModels, policyFor, quotaDayKey } from './policy'
import { acknowledgeProviderState, probeProviderConnections } from './recovery'

function quotaStatusFor(
  provider: AiProviderName,
  row: AiProviderRow,
  snapshot: Awaited<ReturnType<typeof usageSnapshot>>,
  available: boolean,
  now: Date,
): AiProviderMonitorDto['quota']['quotaStatus'] {
  void available
  const policy = policyFor(provider)
  if (!available) {
    if (row.status === 'daily_quota_exhausted') return 'daily_exhausted'
    if (row.status === 'rate_limited') return 'rate_limited'
    return 'unavailable'
  }
  if (row.blocked_until && Date.parse(row.blocked_until) > now.getTime()) return 'blocked'
  if (snapshot.requestsToday >= policy.dailyRequestCap || snapshot.tokensToday >= policy.dailyTokenCap) return 'daily_exhausted'
  if (snapshot.requestsThisMonth >= policy.monthlyRequestCap || snapshot.tokensThisMonth >= policy.monthlyTokenCap) return 'daily_exhausted'
  if (snapshot.requestsLastMinute >= policy.perMinuteRequestCap || snapshot.tokensLastMinute >= policy.tokensPerMinuteCap) return 'rate_limited'
  if (snapshot.requestsToday >= policy.dailyRequestCap * 0.8 || snapshot.requestsLastMinute >= policy.perMinuteRequestCap * 0.8) return 'near_limit'
  return 'available'
}

async function providerDto(env: Env, db: D1Database, row: AiProviderRow, now: Date): Promise<AiProviderMonitorDto> {
  const provider = row.provider
  const policy = policyFor(provider)
  const keyPresent = providerKeyPresent(env, provider)
  const confirmed = providerFreeTierConfirmed(env, provider)
  const snapshot = await usageSnapshot(db, provider, now)
  const models = parseModels(row)
  const status: AiProviderStatus = !keyPresent
    ? 'not_configured'
    : !confirmed
      ? 'unapproved'
      : row.status
  const model = row.model ?? chooseModel(provider, models, false)
  const visionModel = row.vision_model ?? chooseModel(provider, models, true)
  const quotaStatus = quotaStatusFor(provider, { ...row, status }, snapshot, status === 'available', now)
  const dayKey = quotaDayKey(provider, now)
  return {
    provider,
    displayName: policy.displayName,
    keyPresent,
    configured: keyPresent && confirmed,
    freeTierConfirmed: confirmed,
    status,
    statusLabel: providerStatusLabel(status, confirmed, keyPresent),
    available: status === 'available' && quotaStatus !== 'daily_exhausted' && quotaStatus !== 'blocked' && quotaStatus !== 'rate_limited',
    statusMessage:
      status === 'available'
        ? row.status_reason ?? 'Verified free-tier model available. Requests route automatically.'
        : row.status_reason ?? providerStatusLabel(status, confirmed, keyPresent),
    model,
    visionModel,
    modelsAvailable: models,
    eligibleModels: eligibleFreeModels(provider, false),
    quota: {
      dayKey,
      dailyRequestCap: policy.dailyRequestCap,
      requestsToday: snapshot.requestsToday,
      requestsPerMinuteCap: policy.perMinuteRequestCap,
      requestsLastMinute: snapshot.requestsLastMinute,
      tokensPerMinuteCap: policy.tokensPerMinuteCap,
      tokensLastMinute: snapshot.tokensLastMinute,
      tokensToday: snapshot.tokensToday,
      resetsAt: row.quota_reset_at,
      blockedUntil: row.blocked_until,
      quotaStatus,
    },
    lastCheckedAt: row.last_checked_at,
    lastSuccessAt: row.last_success_at,
    lastErrorAt: row.last_error_at,
    lastError: row.last_error,
    requestsProcessed: row.requests_processed,
    requestsFailed: row.requests_failed,
  }
}

export async function getAiDashboard(env: Env, db: D1Database): Promise<AiDashboardResponse> {
  await ensureAiProviderRows(env, db)
  await refreshConfiguredFlags(env, db)
  await acknowledgeProviderState(env, db)

  const now = new Date()
  // Probe model metadata for unconfigured/unknown providers without generating content.
  const rowsBefore = await listProviderRows(db)
  const needsProbe = rowsBefore.some(
    (row) =>
      (row.status === 'unknown' || !row.last_model_refresh_at) &&
      providerKeyPresent(env, row.provider) &&
      providerFreeTierConfirmed(env, row.provider),
  )
  if (needsProbe) {
    await probeProviderConnections(env, db, { onlyUnknown: true }).catch(() => undefined)
  }
  // Expire time-based blocks so the dashboard reflects recovered providers.
  for (const provider of PROVIDER_ORDER) {
    await clearExpiredBlocks(db, provider, now)
  }
  const rows = await listProviderRows(db)
  const providers: AiProviderMonitorDto[] = []
  for (const row of rows) providers.push(await providerDto(env, db, row, now))

  const state = await getRouterState(db)
  const jobCounts = await aiJobCounts(db)
  const switches = await listSwitches(db, 25)
  const recent = await recentProviderUsage(db, 15)
  const gemini = providers.find((entry) => entry.provider === 'gemini')
  const groq = providers.find((entry) => entry.provider === 'groq')
  const anyAvailable = providers.some((entry) => entry.available)
  const bothUnavailable = !anyAvailable
  const currentProvider: AiProviderName | 'none' = gemini?.available
    ? 'gemini'
    : groq?.available
      ? 'groq'
      : 'none'
  // The router state row records the last provider actually used. The banner is
  // shown whenever no provider has verified free capacity right now.
  const waitingCount = jobCounts.pending
  const banner = bothUnavailable
    ? [
        BOTH_AI_UNAVAILABLE_BANNER,
        `Gemini: ${gemini?.statusLabel ?? 'Unknown'}`,
        `Groq: ${groq?.statusLabel ?? 'Unknown'}`,
        `Pending tasks: ${waitingCount}`,
        AI_RESUME_MESSAGE,
        'All non-AI My Restaurant functions continue normally.',
      ].join('\n')
    : null

  const lastErrorRow = await first<{ message: string | null }>(db, 'SELECT error_message AS message FROM ai_provider_usage WHERE error_kind IS NOT NULL ORDER BY created_at DESC, rowid DESC LIMIT 1')

  return {
    providers,
    global: {
      currentProvider,
      automaticSwitching: true,
      bothUnavailable,
      banner,
      pendingJobs: jobCounts.pending,
      completedJobs: jobCounts.completed,
      failedJobs: jobCounts.failed,
      lastRecoveryAt: state?.last_recovery_at ?? null,
      lastRecoveryDetail: state?.last_recovery_detail ?? null,
      paidApiSpendingMicros: 0,
      zeroPaidGuard: true,
      switchHistory: switches.map((entry) => ({
        id: entry.id,
        fromProvider: entry.from_provider,
        toProvider: entry.to_provider,
        reason: entry.reason,
        detail: entry.detail,
        task: entry.task,
        createdAt: entry.created_at,
      })),
      lastError: lastErrorRow?.message ?? null,
    },
    queue: {
      waitingForAi: jobCounts.waitingForAi,
      queuedAiJobs: jobCounts.queued,
      runningAiJobs: jobCounts.running,
    },
    policy: {
      primary: 'gemini',
      secondary: 'groq',
      freeOnly: true,
      note: `Free models only. Local caps: Gemini ${policyFor('gemini').dailyRequestCap} requests/day and ${policyFor('gemini').perMinuteRequestCap}/min; Groq ${policyFor('groq').dailyRequestCap} requests/day and ${policyFor('groq').perMinuteRequestCap}/min. Requests stop before any paid overage and queue until verified free capacity returns.`,
    },
    recentUsage: recent.map((entry) => ({
      id: entry.id,
      provider: entry.provider,
      model: entry.model,
      task: entry.task,
      status: entry.status,
      requestSent: entry.request_sent === 1,
      httpStatus: entry.http_status,
      errorKind: entry.error_kind,
      inputTokens: entry.input_tokens,
      outputTokens: entry.output_tokens,
      latencyMs: entry.latency_ms,
      createdAt: entry.created_at,
    })),
  }
}
