// Central Forkfast AI router. Every external AI call in the application goes
// through `runAiTask`. It selects the primary provider (Gemini) when verified
// free capacity exists, fails over to Groq automatically, enforces hard free
// caps before each request, persists usage and provider state, and throws
// `AiProvidersUnavailableError` when both are temporarily unavailable so the
// durable job queue can defer and resume the original workflow.
import type { Env } from '../env'
import type { AiProviderName, AiTaskKind } from '../../shared/ai'
import {
  AiProvidersUnavailableError,
  PROVIDER_ORDER,
  ProviderCallError,
  chooseModel,
  classifyHttpError,
  eligibleFreeModels,
  isAiProvidersUnavailable,
  nextMidnightIso,
  nextRetryDelaySeconds,
  policyFor,
  quotaDayKey,
  taskRequiresVision,
} from './policy'
import {
  generateWithProvider,
  listProviderModels,
  parseJsonText,
  providerErrorMessage,
  type AiImageInput,
} from './adapters'
import {
  clearExpiredBlocks,
  ensureAiProviderRows,
  getProviderRow,
  noteProviderFailure,
  noteProviderSuccess,
  parseModels,
  providerFreeTierConfirmed,
  providerKeyPresent,
  recordProviderUsage,
  refreshConfiguredFlags,
  setActiveProvider,
  updateProvider,
  usageSnapshot,
  type AiProviderRow,
} from './state'

export interface AiTaskRequest {
  task: AiTaskKind
  system: string
  prompt: string
  images?: AiImageInput[]
  jsonSchema?: Record<string, unknown>
  schemaName?: string
  maxOutputTokens?: number
  temperature?: number
  leadId?: string | null
  screenshotId?: string | null
  jobId?: string | null
  /** Optional model hint, still restricted to the provider's free allowlist. */
  preferredModel?: string | null
}

export interface AiTaskResult {
  text: string
  json: unknown
  provider: AiProviderName
  model: string
  inputTokens: number
  outputTokens: number
  totalTokens: number
  latencyMs: number
  httpStatus: number
  providerRequestId: string | null
}

const MODEL_REFRESH_MS = 6 * 60 * 60 * 1000

function canCallProvider(env: Env, row: AiProviderRow | null, provider: AiProviderName): { ok: boolean; reason: string } {
  if (!providerKeyPresent(env, provider)) {
    return { ok: false, reason: `No API key configured (${provider === 'gemini' ? 'GOOGLE_GEMINI_KEY' : 'GROQ_API_KEY'}).` }
  }
  if (!providerFreeTierConfirmed(env, provider)) {
    return { ok: false, reason: 'Free-tier use has not been confirmed; requests are blocked to prevent unintended charges.' }
  }
  if (!row) return { ok: false, reason: 'Provider state has not been initialised.' }
  if (row.status === 'invalid_credentials') return { ok: false, reason: row.status_reason ?? 'Invalid credentials.' }
  if (row.status === 'insufficient_credits') return { ok: false, reason: row.status_reason ?? 'Billing or credits are required; paid usage is blocked.' }
  if (row.status === 'unapproved') return { ok: false, reason: row.status_reason ?? 'Free-tier status is not confirmed.' }
  if (row.status === 'unsupported_model') return { ok: false, reason: row.status_reason ?? 'No eligible free model is available.' }
  return { ok: true, reason: '' }
}

/**
 * Refreshes the actual model list from the provider's /models endpoint (a
 * free metadata call, no generation quota). Only runs when the list is missing
 * or stale, or when explicitly forced. Invalid credentials are remembered so
 * the provider is not called again.
 */
export async function refreshProviderModels(
  env: Env,
  db: D1Database,
  options: { provider?: AiProviderName; force?: boolean } = {},
): Promise<void> {
  await ensureAiProviderRows(env, db)
  await refreshConfiguredFlags(env, db)
  const providers = options.provider ? [options.provider] : PROVIDER_ORDER
  const now = new Date()
  for (const provider of providers) {
    const row = await getProviderRow(db, provider)
    if (!row) continue
    const gate = canCallProvider(env, row, provider)
    if (!gate.ok) {
      if (row && row.status !== 'invalid_credentials' && row.status !== 'insufficient_credits' && row.status !== 'unsupported_model') {
        // Keep configuration/unapproved states but never overwrite a hard block.
        if (!providerKeyPresent(env, provider)) {
          await updateProvider(db, provider, { status: 'not_configured', status_reason: gate.reason, free_tier_confirmed: 0 })
        } else if (!providerFreeTierConfirmed(env, provider)) {
          await updateProvider(db, provider, { status: 'unapproved', status_reason: gate.reason, free_tier_confirmed: 0 })
        }
      }
      continue
    }
    const models = parseModels(row)
    const lastRefresh = row.last_model_refresh_at ? Date.parse(row.last_model_refresh_at) : 0
    const stale = !models.length || !lastRefresh || now.getTime() - lastRefresh > MODEL_REFRESH_MS
    if (!options.force && !stale) continue
    try {
      const result = await listProviderModels(env, provider)
      const visionModel = chooseModel(provider, result.models, true)
      const textModel = chooseModel(provider, result.models, false)
      const chosenVision = visionModel ?? row.vision_model
      const chosenText = textModel ?? row.model
      const hasAnyEligible = Boolean(visionModel || textModel)
      await updateProvider(db, provider, {
        models_json: JSON.stringify(result.models),
        model: chosenText,
        vision_model: chosenVision,
        last_model_refresh_at: now.toISOString(),
        last_checked_at: now.toISOString(),
        ...(hasAnyEligible
          ? {
              status: row.status === 'unknown' || row.status === 'outage' || row.status === 'unsupported_model' ? 'available' : row.status,
              status_reason: row.status === 'unsupported_model' ? null : row.status_reason,
              last_error: row.status === 'unsupported_model' ? null : row.last_error,
            }
          : {
              status: 'unsupported_model',
              status_reason: `${policyFor(provider).displayName} has no eligible free-tier model available for Forkfast's required tasks.`,
            }),
      })
    } catch (error) {
      const info = providerErrorMessage(error)
      await noteProviderFailure(db, provider, info.kind, info.message, info.retryAfterSeconds, row.model, now)
    }
  }
}

function localQuotaBlock(
  provider: AiProviderName,
  row: AiProviderRow,
  snapshot: Awaited<ReturnType<typeof usageSnapshot>>,
  now: Date,
): { blocked: boolean; status: 'rate_limited' | 'daily_quota_exhausted'; message: string; blockedUntil: string | null; quotaResetAt: string | null } {
  const policy = policyFor(provider)
  if (snapshot.requestsToday >= policy.dailyRequestCap || snapshot.tokensToday >= policy.dailyTokenCap) {
    const resetIso = nextMidnightIso(policy.quotaTimezone, now)
    const reason =
      snapshot.requestsToday >= policy.dailyRequestCap
        ? `${policy.displayName} reached Forkfast's conservative free daily request cap (${policy.dailyRequestCap}/${policy.dailyRequestCap}). Waiting for the free quota window to reset.`
        : `${policy.displayName} reached Forkfast's conservative free daily token cap (${policy.dailyTokenCap}). Waiting for the free quota window to reset.`
    return { blocked: true, status: 'daily_quota_exhausted', message: reason, blockedUntil: resetIso, quotaResetAt: resetIso }
  }
  if (snapshot.requestsLastMinute >= policy.perMinuteRequestCap) {
    return {
      blocked: true,
      status: 'rate_limited',
      message: `${policy.displayName} reached Forkfast's per-minute request cap (${policy.perMinuteRequestCap}/min). Backing off.`,
      blockedUntil: new Date(now.getTime() + 60_000).toISOString(),
      quotaResetAt: null,
    }
  }
  if (snapshot.tokensLastMinute >= policy.tokensPerMinuteCap) {
    return {
      blocked: true,
      status: 'rate_limited',
      message: `${policy.displayName} reached Forkfast's per-minute token cap (${policy.tokensPerMinuteCap}/min). Backing off.`,
      blockedUntil: new Date(now.getTime() + 60_000).toISOString(),
      quotaResetAt: null,
    }
  }
  void row
  return { blocked: false, status: 'rate_limited', message: '', blockedUntil: null, quotaResetAt: null }
}

/** Minimum delay before a queued task is retried when both providers are unavailable. */
export function aiRetryDelaySeconds(attempts = 0): number {
  return nextRetryDelaySeconds(attempts, 20, 900)
}

function unavailableMessage(attempts: { provider: AiProviderName; status: string; message: string }[]): string {
  const lines = attempts.map((attempt) => `${attempt.provider}: ${attempt.message}`)
  return `BOTH AI PROVIDERS TEMPORARILY UNAVAILABLE — ${lines.join(' | ')} — Processing will resume when verified free capacity becomes available.`
}

/**
 * Runs one AI task through the free-only router. Gemini is tried first when
 * it can serve the task; Groq is the automatic alternative. Never attempts a
 * provider whose daily quota, credentials or free-tier status is blocked.
 */
export async function runAiTask(env: Env, db: D1Database, request: AiTaskRequest): Promise<AiTaskResult> {
  const started = Date.now()
  await ensureAiProviderRows(env, db)
  await refreshConfiguredFlags(env, db)
  await refreshProviderModels(env, db)

  const requiresVision = taskRequiresVision(request.task)
  const attempts: { provider: AiProviderName; status: string; message: string }[] = []
  let earliestRetry = Number.POSITIVE_INFINITY

  for (const provider of PROVIDER_ORDER) {
    const policy = policyFor(provider)
    let row = await getProviderRow(db, provider)
    if (!row) continue
    const configGate = canCallProvider(env, row, provider)
    if (!configGate.ok) {
      attempts.push({ provider, status: row.status, message: configGate.reason })
      continue
    }

    // Expired blocks become available again only after their reset time. This is
    // automatic recovery: no manual switch is needed.
    row = await clearExpiredBlocks(db, provider) ?? row
    const gate = canCallProvider(env, row, provider)
    if (!gate.ok) {
      attempts.push({ provider, status: row.status, message: gate.reason })
      continue
    }

    const now = new Date()
    if (row.blocked_until && Date.parse(row.blocked_until) > now.getTime()) {
      earliestRetry = Math.min(earliestRetry, Math.ceil((Date.parse(row.blocked_until) - now.getTime()) / 1000))
      attempts.push({
        provider,
        status: row.status,
        message: `${row.status_reason ?? 'Provider is backing off.'} Next check after ${row.blocked_until}.`,
      })
      continue
    }

    const models = parseModels(row)
    const chosenModel =
      request.preferredModel && eligibleFreeModels(provider, requiresVision).includes(request.preferredModel) && models.includes(request.preferredModel)
        ? request.preferredModel
        : chooseModel(provider, models, requiresVision)
    if (!chosenModel) {
      const message = requiresVision
        ? `${policy.displayName} has no verified free vision-capable model available for image tasks.`
        : `${policy.displayName} has no verified free text model available.`
      await updateProvider(db, provider, { status: 'unsupported_model', status_reason: message, last_checked_at: now.toISOString() })
      attempts.push({ provider, status: 'unsupported_model', message })
      continue
    }

    const snapshot = await usageSnapshot(db, provider, now)
    const localBlock = localQuotaBlock(provider, row, snapshot, now)
    if (localBlock.blocked) {
      await recordProviderUsage(db, {
        provider,
        model: chosenModel,
        task: request.task,
        status: 'blocked',
        requestSent: false,
        errorKind: localBlock.status,
        errorMessage: localBlock.message,
        leadId: request.leadId,
        screenshotId: request.screenshotId,
        jobId: request.jobId,
      }, now)
      await updateProvider(db, provider, {
        status: localBlock.status,
        status_reason: localBlock.message,
        blocked_until: localBlock.blockedUntil,
        quota_reset_at: localBlock.quotaResetAt,
        last_checked_at: now.toISOString(),
        last_error: localBlock.message,
        last_error_at: now.toISOString(),
      })
      if (localBlock.blockedUntil) {
        earliestRetry = Math.min(earliestRetry, Math.max(1, Math.ceil((Date.parse(localBlock.blockedUntil) - now.getTime()) / 1000)))
      } else {
        earliestRetry = Math.min(earliestRetry, 60)
      }
      attempts.push({ provider, status: localBlock.status, message: localBlock.message })
      continue
    }

    // A real request is about to be sent. Log it against the provider's quota
    // even if the network fails, which keeps local accounting conservative.
    try {
      const result = await generateWithProvider(env, provider, {
        model: chosenModel,
        system: request.system,
        prompt: request.prompt,
        images: request.images,
        jsonSchema: request.jsonSchema,
        schemaName: request.schemaName,
        maxOutputTokens: request.maxOutputTokens,
        temperature: request.temperature,
      })
      const latencyMs = Date.now() - started

      // Zero-paid guard: Groq free-plan headers must not indicate a paid tier.
      if (provider === 'groq') {
        const limitRequests = Number(result.headers.get('x-ratelimit-limit-requests') ?? '')
        const limitTokens = Number(result.headers.get('x-ratelimit-limit-tokens') ?? '')
        const paidTierSignal = (Number.isFinite(limitRequests) && limitRequests > 100) || (Number.isFinite(limitTokens) && limitTokens > 8000)
        if (paidTierSignal) {
          const message = 'Groq returned rate-limit headers above the free plan. The provider is blocked to prevent paid usage.'
          await recordProviderUsage(db, {
            provider,
            model: result.model,
            task: request.task,
            status: 'failed',
            requestSent: true,
            httpStatus: result.httpStatus,
            errorKind: 'insufficient_credits',
            errorMessage: message,
            inputTokens: result.inputTokens,
            outputTokens: result.outputTokens,
            totalTokens: result.totalTokens,
            latencyMs,
            leadId: request.leadId,
            screenshotId: request.screenshotId,
            jobId: request.jobId,
            providerRequestId: result.providerRequestId,
          }, new Date())
          await updateProvider(db, provider, {
            status: 'insufficient_credits',
            status_reason: message,
            last_error: message,
            last_error_at: new Date().toISOString(),
            blocked_until: null,
          })
          attempts.push({ provider, status: 'insufficient_credits', message })
          continue
        }
      }

      await recordProviderUsage(db, {
        provider,
        model: result.model,
        task: request.task,
        status: 'success',
        requestSent: true,
        httpStatus: result.httpStatus,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        totalTokens: result.totalTokens,
        latencyMs,
        leadId: request.leadId,
        screenshotId: request.screenshotId,
        jobId: request.jobId,
        providerRequestId: result.providerRequestId,
      }, new Date())
      await noteProviderSuccess(db, provider, result.model, request.task, new Date())

      let json: unknown = null
      if (request.jsonSchema) {
        try {
          json = parseJsonText(result.text)
        } catch (error) {
          const info = providerErrorMessage(error)
          await noteProviderFailure(db, provider, info.kind, info.message, info.retryAfterSeconds, result.model, new Date())
          attempts.push({ provider, status: 'invalid_response', message: info.message })
          continue
        }
      }

      await setActiveProvider(db, provider, attempts.length ? 'failover' : 'primary', attempts.length ? attempts[attempts.length - 1].message : 'Primary provider with verified free capacity.', request.task)
      return {
        text: result.text,
        json,
        provider,
        model: result.model,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        totalTokens: result.totalTokens,
        latencyMs,
        httpStatus: result.httpStatus,
        providerRequestId: result.providerRequestId,
      }
    } catch (error) {
      const info = providerErrorMessage(error)
      const latencyMs = Date.now() - started
      await recordProviderUsage(db, {
        provider,
        model: chosenModel,
        task: request.task,
        status: 'failed',
        requestSent: true,
        httpStatus: info.httpStatus,
        errorKind: info.kind,
        errorMessage: info.message,
        latencyMs,
        leadId: request.leadId,
        screenshotId: request.screenshotId,
        jobId: request.jobId,
      }, new Date())
      const failure = await noteProviderFailure(db, provider, info.kind, info.message, info.retryAfterSeconds, chosenModel, new Date())
      const wait = failure.blockedUntil
        ? Math.max(1, Math.ceil((Date.parse(failure.blockedUntil) - Date.now()) / 1000))
        : 30
      earliestRetry = Math.min(earliestRetry, wait)
      attempts.push({ provider, status: failure.status, message: info.message })
      // The active provider changes only when another provider actually succeeds
      // (or when both fail and routing moves to the queue), so switch history
      // records real transitions rather than an unconfirmed guess.
      continue
    }
  }

  // Both providers are unavailable within verified free capacity. Set the
  // active provider to none; the caller's durable job is deferred by the queue.
  await setActiveProvider(db, 'none', 'both_unavailable', unavailableMessage(attempts), request.task).catch(() => undefined)
  const both = attempts.filter((entry) => entry.provider === 'gemini' || entry.provider === 'groq')
  const retry = Number.isFinite(earliestRetry) ? Math.max(1, Math.min(earliestRetry, 900)) : 60
  throw new AiProvidersUnavailableError(unavailableMessage(both), both, retry)
}

/**
 * Returns true when at least one configured, free-confirmed provider has an
 * eligible model and is not hard-blocked. Used by optional enhancements that
 * fall back to deterministic output instead of queueing.
 */
export async function aiCapacitySummary(env: Env, db: D1Database): Promise<{ available: boolean; providers: { provider: AiProviderName; available: boolean; reason: string }[] }> {
  await ensureAiProviderRows(env, db)
  await refreshConfiguredFlags(env, db)
  await refreshProviderModels(env, db)
  const providers: { provider: AiProviderName; available: boolean; reason: string }[] = []
  for (const provider of PROVIDER_ORDER) {
    const row = await getProviderRow(db, provider)
    const gate = canCallProvider(env, row, provider)
    if (!gate.ok) {
      providers.push({ provider, available: false, reason: gate.reason })
      continue
    }
    const checked = row ? await clearExpiredBlocks(db, provider) ?? row : null
    const secondGate = canCallProvider(env, checked, provider)
    if (!secondGate.ok) {
      providers.push({ provider, available: false, reason: secondGate.reason })
      continue
    }
    if (checked?.blocked_until && Date.parse(checked.blocked_until) > Date.now()) {
      providers.push({ provider, available: false, reason: checked.status_reason ?? 'Backing off.' })
      continue
    }
    const hasModel = Boolean(chooseModel(provider, parseModels(checked!), false))
    providers.push({ provider, available: hasModel, reason: hasModel ? 'Free capacity may be available.' : 'No eligible free model.' })
  }
  return { available: providers.some((entry) => entry.available), providers }
}

export function routerConfigured(env: Env): boolean {
  const gemini = providerKeyPresent(env, 'gemini') && providerFreeTierConfirmed(env, 'gemini')
  const groq = providerKeyPresent(env, 'groq') && providerFreeTierConfirmed(env, 'groq')
  return gemini || groq
}

export { isAiProvidersUnavailable, ProviderCallError, quotaDayKey, classifyHttpError, taskRequiresVision }
