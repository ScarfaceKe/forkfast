// Database state for the central AI router: provider rows, usage records,
// switch history and router recovery state. All tables are created by
// migration 28. Usage is tracked per provider request, separate from the
// legacy research `ai_usage` table.
import { all, first, newId, nowIso, run } from '../db/client'
import type { Env } from '../env'
import type { AiProviderName, AiProviderStatus, AiTaskKind } from '../../shared/ai'
import {
  PROVIDER_ORDER,
  PROVIDER_POLICIES,
  monthlyCapKeys,
  nextMidnightIso,
  policyFor,
  quotaDayKey,
  type ProviderErrorKind,
} from './policy'

export interface AiProviderRow {
  provider: AiProviderName
  display_name: string
  status: AiProviderStatus
  status_reason: string | null
  free_tier_confirmed: number
  model: string | null
  vision_model: string | null
  models_json: string
  last_model_refresh_at: string | null
  last_checked_at: string | null
  last_success_at: string | null
  last_error_at: string | null
  last_error: string | null
  blocked_until: string | null
  quota_reset_at: string | null
  requests_processed: number
  requests_failed: number
  consecutive_failures: number
  updated_at: string
}

export interface AiUsageRow {
  id: string
  provider: AiProviderName
  model: string
  task: AiTaskKind
  day_key: string
  status: 'success' | 'failed' | 'blocked'
  request_sent: number
  http_status: number | null
  error_kind: string | null
  error_message: string | null
  input_tokens: number
  output_tokens: number
  total_tokens: number
  latency_ms: number | null
  lead_id: string | null
  screenshot_id: string | null
  job_id: string | null
  provider_request_id: string | null
  created_at: string
}

const DEFAULT_STATUS: Record<AiProviderName, AiProviderStatus> = {
  gemini: 'unknown',
  groq: 'unknown',
}

export function providerKey(env: Env, provider: AiProviderName): string {
  const key = provider === 'gemini' ? env.GOOGLE_GEMINI_KEY : env.GROQ_API_KEY
  return (key ?? '').trim()
}

export function providerKeyPresent(env: Env, provider: AiProviderName): boolean {
  return providerKey(env, provider).length > 0
}

/**
 * Free-tier status must be confirmed before requests are sent. Gemini cannot
 * report billing linkage through its API, so the owner explicitly confirmed
 * the AI Studio project is on the free tier (recorded as deployment config,
 * never a secret). Groq's live response headers showed the free plan limits;
 * the owner confirmation and observed headers are both represented here.
 */
export function providerFreeTierConfirmed(env: Env, provider: AiProviderName): boolean {
  const raw =
    provider === 'gemini'
      ? env.GEMINI_FREE_TIER_CONFIRMED
      : env.GROQ_FREE_TIER_CONFIRMED
  return (raw ?? '').trim().toLowerCase() === 'true'
}

export async function ensureAiProviderRows(env: Env, db: D1Database): Promise<void> {
  const now = nowIso()
  for (const provider of PROVIDER_ORDER) {
    const policy = policyFor(provider)
    const status: AiProviderStatus = !providerKeyPresent(env, provider)
      ? 'not_configured'
      : !providerFreeTierConfirmed(env, provider)
        ? 'unapproved'
        : DEFAULT_STATUS[provider]
    await run(
      db,
      `INSERT OR IGNORE INTO ai_providers (
         provider, display_name, status, status_reason, free_tier_confirmed, models_json, updated_at
       ) VALUES (?, ?, ?, ?, ?, '[]', ?)`,
      provider,
      policy.displayName,
      status,
      !providerKeyPresent(env, provider)
        ? `No API key configured. Add ${provider === 'gemini' ? 'GOOGLE_GEMINI_KEY' : 'GROQ_API_KEY'} as a server secret.`
        : !providerFreeTierConfirmed(env, provider)
          ? 'Free-tier use has not been confirmed; requests are blocked to prevent unintended charges.'
          : null,
      providerFreeTierConfirmed(env, provider) ? 1 : 0,
      now,
    )
  }
  await run(
    db,
    "INSERT OR IGNORE INTO ai_router_state (id, active_provider, last_recovery_at, last_recovery_detail, updated_at) VALUES ('default', 'none', NULL, NULL, ?)",
    now,
  )
}

export async function getProviderRow(db: D1Database, provider: AiProviderName): Promise<AiProviderRow | null> {
  return first<AiProviderRow>(db, 'SELECT * FROM ai_providers WHERE provider = ?', provider)
}

export async function listProviderRows(db: D1Database): Promise<AiProviderRow[]> {
  const rows = await all<AiProviderRow>(db, 'SELECT * FROM ai_providers ORDER BY CASE provider WHEN \'gemini\' THEN 0 ELSE 1 END')
  return rows
}

export function parseModels(row: AiProviderRow): string[] {
  try {
    const parsed = JSON.parse(row.models_json) as unknown
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : []
  } catch {
    return []
  }
}

export async function updateProvider(
  db: D1Database,
  provider: AiProviderName,
  patch: Partial<{
    status: AiProviderStatus
    status_reason: string | null
    model: string | null
    vision_model: string | null
    models_json: string
    last_model_refresh_at: string | null
    last_checked_at: string | null
    last_success_at: string | null
    last_error_at: string | null
    last_error: string | null
    blocked_until: string | null
    quota_reset_at: string | null
    free_tier_confirmed: number
  }>,
): Promise<void> {
  const fields: string[] = []
  const params: unknown[] = []
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue
    fields.push(`${key} = ?`)
    params.push(value)
  }
  if (!fields.length) return
  fields.push('updated_at = ?')
  params.push(nowIso(), provider)
  await run(db, `UPDATE ai_providers SET ${fields.join(', ')} WHERE provider = ?`, ...params)
}

export async function refreshConfiguredFlags(env: Env, db: D1Database): Promise<void> {
  const now = nowIso()
  for (const provider of PROVIDER_ORDER) {
    const keyPresent = providerKeyPresent(env, provider)
    const confirmed = providerFreeTierConfirmed(env, provider)
    const row = await getProviderRow(db, provider)
    if (!row) continue
    if (!keyPresent) {
      await updateProvider(db, provider, {
        free_tier_confirmed: 0,
        status: 'not_configured',
        status_reason: `No API key configured. Add ${provider === 'gemini' ? 'GOOGLE_GEMINI_KEY' : 'GROQ_API_KEY'} as a server secret.`,
      })
    } else if (!confirmed) {
      await updateProvider(db, provider, {
        free_tier_confirmed: 0,
        status: 'unapproved',
        status_reason: 'Free-tier use has not been confirmed; requests are blocked to prevent unintended charges.',
        last_checked_at: row.last_checked_at ?? now,
      })
    } else if (row.status === 'not_configured' || row.status === 'unapproved' || row.free_tier_confirmed !== 1) {
      await updateProvider(db, provider, {
        free_tier_confirmed: 1,
        status: row.status === 'not_configured' || row.status === 'unapproved' ? 'unknown' : row.status,
        status_reason: row.status === 'not_configured' || row.status === 'unapproved' ? null : row.status_reason,
      })
    }
  }
}

export interface UsageSnapshot {
  dayKey: string
  requestsToday: number
  tokensToday: number
  requestsLastMinute: number
  tokensLastMinute: number
  requestsThisMonth: number
  tokensThisMonth: number
  oldestMinuteRequestAt: string | null
}

export async function usageSnapshot(db: D1Database, provider: AiProviderName, now = new Date()): Promise<UsageSnapshot> {
  const dayKey = quotaDayKey(provider, now)
  const { monthPrefix } = monthlyCapKeys(provider, now)
  const minuteAgo = new Date(now.getTime() - 60_000).toISOString()
  // Conservative token accounting: a failed request may still have consumed
  // tokens at the provider, so the larger of actual and estimated is counted.
  const today = await first<{ requests: number; tokens: number }>(
    db,
    `SELECT COALESCE(SUM(request_sent), 0) AS requests,
            COALESCE(SUM(CASE WHEN total_tokens > estimated_tokens THEN total_tokens ELSE estimated_tokens END), 0) AS tokens
       FROM ai_provider_usage WHERE provider = ? AND day_key = ?`,
    provider,
    dayKey,
  )
  const month = await first<{ requests: number; tokens: number }>(
    db,
    `SELECT COALESCE(SUM(request_sent), 0) AS requests,
            COALESCE(SUM(CASE WHEN total_tokens > estimated_tokens THEN total_tokens ELSE estimated_tokens END), 0) AS tokens
       FROM ai_provider_usage WHERE provider = ? AND day_key LIKE ?`,
    provider,
    `${monthPrefix}%`,
  )
  const minute = await first<{ requests: number; tokens: number; oldest: string | null }>(
    db,
    `SELECT COALESCE(SUM(request_sent), 0) AS requests,
            COALESCE(SUM(CASE WHEN total_tokens > estimated_tokens THEN total_tokens ELSE estimated_tokens END), 0) AS tokens,
            MIN(CASE WHEN request_sent = 1 THEN created_at ELSE NULL END) AS oldest
       FROM ai_provider_usage WHERE provider = ? AND created_at >= ?`,
    provider,
    minuteAgo,
  )
  return {
    dayKey,
    requestsToday: today?.requests ?? 0,
    tokensToday: today?.tokens ?? 0,
    requestsLastMinute: minute?.requests ?? 0,
    tokensLastMinute: minute?.tokens ?? 0,
    requestsThisMonth: month?.requests ?? 0,
    tokensThisMonth: month?.tokens ?? 0,
    oldestMinuteRequestAt: minute?.oldest ?? null,
  }
}

export async function recordProviderUsage(
  db: D1Database,
  input: {
    provider: AiProviderName
    model: string
    task: AiTaskKind
    status: 'success' | 'failed' | 'blocked'
    requestSent: boolean
    httpStatus?: number | null
    errorKind?: ProviderErrorKind | string | null
    errorMessage?: string | null
    inputTokens?: number
    outputTokens?: number
    totalTokens?: number
    latencyMs?: number | null
    leadId?: string | null
    screenshotId?: string | null
    jobId?: string | null
    providerRequestId?: string | null
    dayKey?: string
    estimatedTokens?: number
    attempt?: number
  },
  now = new Date(),
): Promise<void> {
  const created = now.toISOString()
  const dayKey = input.dayKey ?? quotaDayKey(input.provider, now)
  const status = input.status
  await db.batch([
    db
      .prepare(
        `INSERT INTO ai_provider_usage (
           id, provider, model, task, day_key, status, request_sent, http_status, error_kind, error_message,
           input_tokens, output_tokens, total_tokens, latency_ms, lead_id, screenshot_id, job_id, provider_request_id, created_at,
           estimated_tokens, attempt
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        newId(),
        input.provider,
        input.model,
        input.task,
        dayKey,
        status,
        input.requestSent ? 1 : 0,
        input.httpStatus ?? null,
        input.errorKind ?? null,
        input.errorMessage ? input.errorMessage.slice(0, 500) : null,
        input.inputTokens ?? 0,
        input.outputTokens ?? 0,
        input.totalTokens ?? (input.inputTokens ?? 0) + (input.outputTokens ?? 0),
        input.latencyMs ?? null,
        input.leadId ?? null,
        input.screenshotId ?? null,
        input.jobId ?? null,
        input.providerRequestId ?? null,
        created,
        input.estimatedTokens ?? 0,
        input.attempt ?? 1,
      ),
    ...(status === 'success'
      ? [
          db
            .prepare('UPDATE ai_providers SET requests_processed = requests_processed + 1, updated_at = ? WHERE provider = ?')
            .bind(created, input.provider),
        ]
      : status === 'failed' && input.requestSent
        ? [
            db
              .prepare('UPDATE ai_providers SET requests_failed = requests_failed + 1, updated_at = ? WHERE provider = ?')
              .bind(created, input.provider),
          ]
        : []),
  ])
}

export interface RouterStateRow {
  id: string
  active_provider: string | null
  last_recovery_at: string | null
  last_recovery_detail: string | null
  updated_at: string
}

export async function getRouterState(db: D1Database): Promise<RouterStateRow | null> {
  return first<RouterStateRow>(db, "SELECT * FROM ai_router_state WHERE id = 'default'")
}

/**
 * Records an actual provider transition and returns the new active provider.
 * A switch from 'none' to a provider is also recorded so the dashboard shows
 * when routing began. Re-selecting the same provider does not create a row.
 */
export async function setActiveProvider(
  db: D1Database,
  toProvider: AiProviderName | 'none',
  reason: string,
  detail: string | null,
  task: string | null,
): Promise<{ switched: boolean; recovered: boolean }> {
  const now = nowIso()
  const state = await getRouterState(db)
  const previous = (state?.active_provider ?? 'none') as AiProviderName | 'none'
  if (previous === toProvider) return { switched: false, recovered: false }
  await run(
    db,
    `INSERT INTO ai_provider_switches (id, from_provider, to_provider, reason, detail, task, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    newId(),
    previous === 'none' ? null : previous,
    toProvider === 'none' ? null : toProvider,
    reason,
    detail ? detail.slice(0, 400) : null,
    task,
    now,
  )
  const recovered = previous === 'none' && toProvider !== 'none'
  await run(
    db,
    `UPDATE ai_router_state
        SET active_provider = ?, last_recovery_at = CASE WHEN ? = 1 THEN ? ELSE last_recovery_at END,
            last_recovery_detail = CASE WHEN ? = 1 THEN ? ELSE last_recovery_detail END, updated_at = ?
      WHERE id = 'default'`,
    toProvider,
    recovered ? 1 : 0,
    now,
    recovered ? 1 : 0,
    recovered ? `${toProvider} resumed processing with verified free capacity.` : null,
    now,
  )
  return { switched: true, recovered }
}

export async function patchRouterState(db: D1Database, patch: { lastRecoveryDetail?: string | null; activeProvider?: AiProviderName | 'none' }): Promise<void> {
  const fields: string[] = []
  const params: unknown[] = []
  if (patch.activeProvider !== undefined) {
    fields.push('active_provider = ?')
    params.push(patch.activeProvider)
  }
  if (patch.lastRecoveryDetail !== undefined) {
    fields.push('last_recovery_detail = ?')
    params.push(patch.lastRecoveryDetail ? patch.lastRecoveryDetail.slice(0, 400) : null)
  }
  if (!fields.length) return
  fields.push('updated_at = ?')
  params.push(nowIso())
  await run(db, `UPDATE ai_router_state SET ${fields.join(', ')} WHERE id = 'default'`, ...params)
}

export async function listSwitches(db: D1Database, limit = 20): Promise<{
  id: string
  from_provider: string | null
  to_provider: string | null
  reason: string
  detail: string | null
  task: string | null
  created_at: string
}[]> {
  return all(
    db,
    'SELECT id, from_provider, to_provider, reason, detail, task, created_at FROM ai_provider_switches ORDER BY created_at DESC, rowid DESC LIMIT ?',
    limit,
  )
}

/** Daily reset of stale exhaustion flags when the provider's quota day rolls over. */
export async function clearExpiredBlocks(db: D1Database, provider: AiProviderName, now = new Date()): Promise<AiProviderRow | null> {
  const row = await getProviderRow(db, provider)
  if (!row) return null
  const nowIsoString = now.toISOString()
  const blockedExpired = row.blocked_until !== null && Date.parse(row.blocked_until) <= now.getTime()
  const quotaDayChanged =
    (row.status === 'daily_quota_exhausted' || row.quota_reset_at !== null) &&
    row.last_success_at !== null &&
    row.quota_reset_at !== null &&
    Date.parse(row.quota_reset_at) <= now.getTime()
  if (!blockedExpired && !quotaDayChanged) return row
  // Invalid credentials, insufficient credits, unapproved, not_configured and
  // unsupported model are not time-based: they stay blocked until checked.
  if (['invalid_credentials', 'insufficient_credits', 'unapproved', 'not_configured', 'unsupported_model'].includes(row.status)) return row
  await updateProvider(db, provider, {
    status: 'available',
    status_reason: null,
    blocked_until: null,
    quota_reset_at: null,
    last_checked_at: nowIsoString,
  })
  return getProviderRow(db, provider)
}

export function providerStatusLabel(status: AiProviderStatus, freeTierConfirmed: boolean, keyPresent: boolean): string {
  if (!keyPresent) return 'Not configured'
  if (!freeTierConfirmed) return 'Free tier not confirmed — blocked'
  const labels: Record<AiProviderStatus, string> = {
    not_configured: 'Not configured',
    unapproved: 'Free tier not confirmed — blocked',
    unknown: 'Not checked yet',
    available: 'Available',
    rate_limited: 'Temporary rate limit — backing off',
    daily_quota_exhausted: 'Daily free quota reached',
    invalid_credentials: 'Invalid credentials — blocked',
    insufficient_credits: 'Insufficient credits / billing required — blocked',
    outage: 'Provider outage',
    unsupported_model: 'No supported free model available',
    network_error: 'Network failure',
  }
  return labels[status] ?? status
}

export const AI_JOB_TYPES = ['lead.screenshot.process', 'research.run', 'lead.sales.prepare', 'ai.task'] as const

export async function aiJobCounts(db: D1Database): Promise<{ pending: number; waitingForAi: number; queued: number; running: number; completed: number; failed: number }> {
  const row = await first<{
    waiting: number
    queued: number
    running: number
    completed: number
    failed: number
  }>(
    db,
    `SELECT
       COALESCE(SUM(CASE WHEN status = 'queued' AND last_error LIKE 'BOTH AI PROVIDERS TEMPORARILY UNAVAILABLE%' THEN 1 ELSE 0 END), 0) AS waiting,
       COALESCE(SUM(CASE WHEN status = 'queued' THEN 1 ELSE 0 END), 0) AS queued,
       COALESCE(SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END), 0) AS running,
       COALESCE(SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END), 0) AS completed,
       COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed
     FROM jobs
     WHERE type IN ('lead.screenshot.process', 'research.run', 'lead.sales.prepare', 'ai.task')`,
  )
  const waiting = row?.waiting ?? 0
  return {
    pending: waiting,
    waitingForAi: waiting,
    queued: row?.queued ?? 0,
    running: row?.running ?? 0,
    completed: row?.completed ?? 0,
    failed: row?.failed ?? 0,
  }
}

export async function recentProviderUsage(db: D1Database, limit = 20): Promise<AiUsageRow[]> {
  return all<AiUsageRow>(
    db,
    'SELECT * FROM ai_provider_usage ORDER BY created_at DESC, rowid DESC LIMIT ?',
    Math.max(1, Math.min(limit, 100)),
  )
}

export interface FailoverBackoff {
  lastErrorAt: string | null
  blockedUntil: string | null
  status: AiProviderStatus
  requiredCapability: 'vision' | 'text'
}

/**
 * Tracks consecutive provider failures so a recovery probe backs off instead
 * of hammering an unavailable provider. Retry delays are 30s, 60s, 120s ...
 * capped at 15 minutes, never shorter than a provider-supplied reset window.
 */
export async function noteProviderFailure(
  db: D1Database,
  provider: AiProviderName,
  kind: ProviderErrorKind | 'invalid_response' | 'bad_request',
  message: string,
  retryAfterSeconds: number | null,
  model: string | null,
  now = new Date(),
): Promise<{ status: AiProviderStatus; blockedUntil: string | null; quotaResetAt: string | null }> {
  const statusMap: Record<string, AiProviderStatus> = {
    rate_limited: 'rate_limited',
    daily_quota_exhausted: 'daily_quota_exhausted',
    invalid_credentials: 'invalid_credentials',
    insufficient_credits: 'insufficient_credits',
    outage: 'outage',
    network_error: 'network_error',
    unsupported_model: 'unsupported_model',
    invalid_response: 'outage',
    bad_request: 'outage',
  }
  const status = statusMap[kind] ?? 'outage'
  const permanent = ['invalid_credentials', 'insufficient_credits', 'unsupported_model'].includes(status)
  const policy = policyFor(provider)
  const current = await getProviderRow(db, provider)
  const failures = (current?.consecutive_failures ?? 0) + 1
  let blockedUntil: string | null = null
  let quotaResetAt: string | null = null
  if (!permanent) {
    if (status === 'daily_quota_exhausted') {
      const resetIso = nextMidnightIso(policy.quotaTimezone, now)
      quotaResetAt = resetIso
      blockedUntil = new Date(Math.max(now.getTime() + (retryAfterSeconds ?? 0) * 1000, Date.parse(resetIso))).toISOString()
    } else {
      // Provider-specific cooldown: Retry-After (when supplied) is respected
      // as the minimum wait; otherwise exponential backoff with jitter grows
      // from the provider's base cooldown. Capped at 15 minutes.
      const base = status === 'rate_limited' ? policy.rateLimitCooldownSeconds : policy.outageCooldownSeconds
      const backoff = base * 2 ** Math.max(0, failures - 1)
      const baseSeconds = retryAfterSeconds !== null && retryAfterSeconds !== undefined ? Math.max(5, retryAfterSeconds) : backoff
      const jitter = Math.floor(Math.random() * Math.min(10, Math.max(1, baseSeconds * 0.2)))
      const seconds = Math.max(5, Math.min(900, Math.max(baseSeconds, Math.min(backoff, 900)) + jitter))
      blockedUntil = new Date(now.getTime() + seconds * 1000).toISOString()
    }
  }
  await updateProvider(db, provider, {
    status,
    status_reason: message.slice(0, 400),
    last_error: message.slice(0, 400),
    last_error_at: now.toISOString(),
    last_checked_at: now.toISOString(),
    blocked_until: blockedUntil,
    quota_reset_at: quotaResetAt,
    ...(model ? { model } : {}),
  })
  // consecutive_failures is not part of updateProvider's patch type; write it
  // directly so a successful call resets the backoff level.
  await run(db, 'UPDATE ai_providers SET consecutive_failures = ? WHERE provider = ?', permanent ? 1 : failures, provider)
  return { status, blockedUntil, quotaResetAt }
}

export async function noteProviderSuccess(
  db: D1Database,
  provider: AiProviderName,
  model: string,
  task: AiTaskKind,
  now = new Date(),
): Promise<void> {
  const row = await getProviderRow(db, provider)
  if (!row) return
  await updateProvider(db, provider, {
    status: 'available',
    status_reason: null,
    last_success_at: now.toISOString(),
    last_error_at: null,
    last_error: null,
    blocked_until: null,
    quota_reset_at: null,
    last_checked_at: now.toISOString(),
    ...(task === 'screenshot_extract' || task === 'screenshot_verify'
      ? { vision_model: model, model: row.model ?? model }
      : { model }),
  })
  await run(db, 'UPDATE ai_providers SET consecutive_failures = 0 WHERE provider = ?', provider)
}

export {
  PROVIDER_POLICIES,
  providerKey as rawProviderKey,
  policyFor as rawPolicyFor,
}
