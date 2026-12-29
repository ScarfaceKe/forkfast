// Central My Restaurant AI router. Every external AI call in the application goes
// through `runAiTask`. It selects the primary provider (Gemini) when verified
// free capacity exists, fails over to Groq automatically, enforces hard free
// caps, provider concurrency and token reservations before each request,
// persists usage and provider state, and throws `AiProvidersUnavailableError`
// when both are temporarily unavailable so the durable job queue can defer
// and resume the original workflow.
import type { Env } from '../env'
import type { AiProviderName, AiTaskKind } from '../../shared/ai'
import {
  AiProvidersUnavailableError,
  PROVIDER_ORDER,
  ProviderCallError,
  chooseModel,
  classifyHttpError,
  eligibleFreeModels,
  estimateInputTokens,
  isAiProvidersUnavailable,
  jitteredDelayMs,
  nextMidnightIso,
  nextMonthStartIso,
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
  type UsageSnapshot,
} from './state'
import { acquireProviderLease, releaseProviderLease } from './concurrency'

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
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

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
              status_reason: `${policyFor(provider).displayName} has no eligible free-tier model available for My Restaurant's required tasks.`,
            }),
      })
    } catch (error) {
      const info = providerErrorMessage(error)
      await noteProviderFailure(db, provider, info.kind, info.message, info.retryAfterSeconds, row.model, now)
    }
  }
}

/**
 * Local deployment override for the monthly cap. Tests use it to prove the
 * guard without seeding thousands of rows. Production always uses the fixed
 * policy cap.
 */
function localMonthlyCap(env: Env, provider: AiProviderName, key: 'AI_MONTHLY_REQUEST_CAP' | 'AI_MONTHLY_TOKEN_CAP', base: number): number {
  if ((env.APP_ENV ?? '') === 'production') return base
  const raw = (env as unknown as Record<string, unknown>)[`${key}_${provider.toUpperCase()}`]
  const value = Number(raw)
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : base
}

function localQuotaBlock(
  env: Env,
  provider: AiProviderName,
  snapshot: UsageSnapshot,
  now: Date,
): { blocked: boolean; status: 'rate_limited' | 'daily_quota_exhausted'; message: string; blockedUntil: string | null; quotaResetAt: string | null } {
  const policy = policyFor(provider)
  const monthlyRequestCap = localMonthlyCap(env, provider, 'AI_MONTHLY_REQUEST_CAP', policy.monthlyRequestCap)
  const monthlyTokenCap = localMonthlyCap(env, provider, 'AI_MONTHLY_TOKEN_CAP', policy.monthlyTokenCap)
  if (snapshot.requestsThisMonth >= monthlyRequestCap || snapshot.tokensThisMonth >= monthlyTokenCap) {
    const resetIso = nextMonthStartIso(policy.quotaTimezone, now)
    const reason =
      snapshot.requestsThisMonth >= monthlyRequestCap
        ? `${policy.displayName} reached My Restaurant's conservative free monthly request cap (${monthlyRequestCap}). Waiting for the next quota month.`
        : `${policy.displayName} reached My Restaurant's conservative free monthly token cap (${monthlyTokenCap}). Waiting for the next quota month.`
    return { blocked: true, status: 'daily_quota_exhausted', message: reason, blockedUntil: resetIso, quotaResetAt: resetIso }
  }
  if (snapshot.requestsToday >= policy.dailyRequestCap || snapshot.tokensToday >= policy.dailyTokenCap) {
    const resetIso = nextMidnightIso(policy.quotaTimezone, now)
    const reason =
      snapshot.requestsToday >= policy.dailyRequestCap
        ? `${policy.displayName} reached My Restaurant's conservative free daily request cap (${policy.dailyRequestCap}/${policy.dailyRequestCap}). Waiting for the free quota window to reset.`
        : `${policy.displayName} reached My Restaurant's conservative free daily token cap (${policy.dailyTokenCap}). Waiting for the free quota window to reset.`
    return { blocked: true, status: 'daily_quota_exhausted', message: reason, blockedUntil: resetIso, quotaResetAt: resetIso }
  }
  if (snapshot.requestsLastMinute >= policy.perMinuteRequestCap) {
    const oldest = snapshot.oldestMinuteRequestAt ? Date.parse(snapshot.oldestMinuteRequestAt) + 60_000 : now.getTime() + 60_000
    const blockedUntil = new Date(Math.max(now.getTime() + 1000, oldest)).toISOString()
    return {
      blocked: true,
      status: 'rate_limited',
      message: `${policy.displayName} reached My Restaurant's per-minute request cap (${policy.perMinuteRequestCap}/min). Backing off.`,
      blockedUntil,
      quotaResetAt: null,
    }
  }
  if (snapshot.tokensLastMinute >= policy.tokensPerMinuteCap) {
    const oldest = snapshot.oldestMinuteRequestAt ? Date.parse(snapshot.oldestMinuteRequestAt) + 60_000 : now.getTime() + 60_000
    const blockedUntil = new Date(Math.max(now.getTime() + 1000, oldest)).toISOString()
    return {
      blocked: true,
      status: 'rate_limited',
      message: `${policy.displayName} reached My Restaurant's per-minute token cap (${policy.tokensPerMinuteCap}/min). Backing off.`,
      blockedUntil,
      quotaResetAt: null,
    }
  }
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

interface RequestBudget {
  inputEstimate: number
  maxOutputTokens: number
  tokenReservation: number
}

function budgetFor(provider: AiProviderName, request: AiTaskRequest): RequestBudget {
  const policy = policyFor(provider)
  const schemaChars = request.jsonSchema ? JSON.stringify(request.jsonSchema).length : 0
  const inputEstimate = estimateInputTokens(provider, {
    systemChars: request.system.length,
    promptChars: request.prompt.length,
    schemaChars,
    imageCount: request.images?.length ?? 0,
  })
  const requestedOutput = request.maxOutputTokens ?? (request.jsonSchema ? 4096 : 1024)
  const maxOutputTokens = Math.max(128, Math.min(requestedOutput, policy.maxOutputTokensCap))
  return { inputEstimate, maxOutputTokens, tokenReservation: inputEstimate + maxOutputTokens }
}

type ProviderOutcome =
  | { ok: true; result: AiTaskResult }
  | { ok: false; status: string; message: string; retryAfterSeconds: number | null }

/**
 * Runs one AI task through the free-only router. Gemini is tried first when
 * it can serve the task; Groq is the automatic alternative. Before any request
 * (primary or fallback) the router checks classification, configuration,
 * block/cooldown state, model suitability, local daily/monthly/per-minute
 * limits, reserved in-flight tokens and the provider concurrency lease. Never
 * retries authentication, billing, daily-quota or rate-limit failures.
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
    row = (await clearExpiredBlocks(db, provider)) ?? row
    const gate = canCallProvider(env, row, provider)
    if (!gate.ok) {
      attempts.push({ provider, status: row.status, message: gate.reason })
      continue
    }

    const now = new Date()
    if (row.blocked_until && Date.parse(row.blocked_until) > now.getTime()) {
      const wait = Math.ceil((Date.parse(row.blocked_until) - now.getTime()) / 1000)
      earliestRetry = Math.min(earliestRetry, wait)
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
    const localBlock = localQuotaBlock(env, provider, snapshot, now)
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
        estimatedTokens: 0,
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
      const wait = localBlock.blockedUntil
        ? Math.max(1, Math.ceil((Date.parse(localBlock.blockedUntil) - now.getTime()) / 1000))
        : 60
      earliestRetry = Math.min(earliestRetry, wait)
      attempts.push({ provider, status: localBlock.status, message: localBlock.message })
      continue
    }

    const budget = budgetFor(provider, request)

    // Provider-specific queue and concurrency lease. A request must fit the
    // remaining per-minute request AND token allowance (including worst-case
    // output tokens) before it is sent.
    const lease = await acquireProviderLease(db, {
      provider,
      task: request.task,
      jobId: request.jobId ?? null,
      tokenReservation: budget.tokenReservation,
      tokensLastMinute: snapshot.tokensLastMinute,
      requestsLastMinute: snapshot.requestsLastMinute,
      maxWaitMs: 2500,
    })
    if (!lease.ok) {
      await recordProviderUsage(db, {
        provider,
        model: chosenModel,
        task: request.task,
        status: 'blocked',
        requestSent: false,
        errorKind: lease.reason,
        errorMessage: lease.message,
        leadId: request.leadId,
        screenshotId: request.screenshotId,
        jobId: request.jobId,
        estimatedTokens: 0,
      }, new Date())
      earliestRetry = Math.min(earliestRetry, lease.retryAfterSeconds)
      attempts.push({ provider, status: 'rate_limited', message: lease.message })
      continue
    }

    let outcome: ProviderOutcome
    try {
      outcome = await runProviderAttempts({
        env,
        db,
        provider,
        request,
        chosenModel,
        budget,
        started,
        priorAttempts: attempts,
        policy,
      })
    } finally {
      await releaseProviderLease(db, lease.leaseId)
    }

    if (outcome.ok) return outcome.result

    attempts.push({ provider, status: outcome.status, message: outcome.message })
    if (outcome.retryAfterSeconds !== null) {
      earliestRetry = Math.min(earliestRetry, Math.max(1, outcome.retryAfterSeconds))
    }
  }

  // Both providers are unavailable within verified free capacity. Set the
  // active provider to none; the caller's durable job is deferred by the queue.
  await setActiveProvider(db, 'none', 'both_unavailable', unavailableMessage(attempts), request.task).catch(() => undefined)
  const both = attempts.filter((entry) => entry.provider === 'gemini' || entry.provider === 'groq')
  const retry = Number.isFinite(earliestRetry) ? Math.max(1, Math.min(earliestRetry, 900)) : aiRetryDelaySeconds(1)
  throw new AiProvidersUnavailableError(unavailableMessage(both), both, retry)
}

interface AttemptContext {
  env: Env
  db: D1Database
  provider: AiProviderName
  request: AiTaskRequest
  chosenModel: string
  budget: RequestBudget
  started: number
  priorAttempts: { provider: AiProviderName; status: string; message: string }[]
  policy: ReturnType<typeof policyFor>
}

/**
 * Bounded provider attempts for one task. Transient fast failures (5xx /
 * network) get at most `maxTransientRetries` retries with jittered backoff.
 * Timeouts, rate limits, auth failures, billing blocks, daily quotas, bad
 * requests and malformed responses are never retried on the same provider in
 * this run; the router classifies them and moves to the fallback or queue.
 */
async function runProviderAttempts(ctx: AttemptContext): Promise<ProviderOutcome> {
  const { env, db, provider, request, chosenModel, budget, started, priorAttempts, policy } = ctx
  let lastOutcome: ProviderOutcome | null = null
  for (let attempt = 1; attempt <= policy.maxTransientRetries + 1; attempt += 1) {
    try {
      const result = await generateWithProvider(env, provider, {
        model: chosenModel,
        system: request.system,
        prompt: request.prompt,
        images: request.images,
        jsonSchema: request.jsonSchema,
        schemaName: request.schemaName,
        maxOutputTokens: budget.maxOutputTokens,
        temperature: request.temperature,
        timeoutMs: policy.requestTimeoutMs,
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
            estimatedTokens: budget.tokenReservation,
            attempt,
          }, new Date())
          await updateProvider(db, provider, {
            status: 'insufficient_credits',
            status_reason: message,
            last_error: message,
            last_error_at: new Date().toISOString(),
            blocked_until: null,
          })
          return { ok: false, status: 'insufficient_credits', message, retryAfterSeconds: null }
        }
      }

      let json: unknown = null
      if (request.jsonSchema) {
        try {
          json = parseJsonText(result.text)
        } catch (error) {
          const info = providerErrorMessage(error)
          await recordProviderUsage(db, {
            provider,
            model: result.model,
            task: request.task,
            status: 'failed',
            requestSent: true,
            httpStatus: result.httpStatus,
            errorKind: 'invalid_response',
            errorMessage: info.message,
            inputTokens: result.inputTokens,
            outputTokens: result.outputTokens,
            totalTokens: result.totalTokens,
            latencyMs,
            leadId: request.leadId,
            screenshotId: request.screenshotId,
            jobId: request.jobId,
            providerRequestId: result.providerRequestId,
            estimatedTokens: budget.tokenReservation,
            attempt,
          }, new Date())
          const failure = await noteProviderFailure(db, provider, 'invalid_response', info.message, info.retryAfterSeconds, result.model, new Date())
          return {
            ok: false,
            status: failure.status,
            message: info.message,
            retryAfterSeconds: failure.blockedUntil ? Math.max(1, Math.ceil((Date.parse(failure.blockedUntil) - Date.now()) / 1000)) : 30,
          }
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
        estimatedTokens: budget.tokenReservation,
        attempt,
      }, new Date())
      await noteProviderSuccess(db, provider, result.model, request.task, new Date())
      await setActiveProvider(
        db,
        provider,
        priorAttempts.length ? 'failover' : 'primary',
        priorAttempts.length ? priorAttempts[priorAttempts.length - 1].message : 'Primary provider with verified free capacity.',
        request.task,
      )
      return {
        ok: true,
        result: {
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
        },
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
        estimatedTokens: budget.tokenReservation,
        attempt,
      }, new Date())

      const transient = info.kind === 'outage' || info.kind === 'network_error'
      const timedOut = /timed out/i.test(info.message)
      if (transient && !timedOut && attempt <= policy.maxTransientRetries) {
        lastOutcome = { ok: false, status: 'outage', message: info.message, retryAfterSeconds: null }
        await sleep(jitteredDelayMs(300 * 2 ** (attempt - 1), 1500))
        continue
      }

      const failure = await noteProviderFailure(db, provider, info.kind, info.message, info.retryAfterSeconds, chosenModel, new Date())
      const wait = failure.blockedUntil ? Math.max(1, Math.ceil((Date.parse(failure.blockedUntil) - Date.now()) / 1000)) : 30
      return { ok: false, status: failure.status, message: info.message, retryAfterSeconds: wait }
    }
  }
  return lastOutcome ?? { ok: false, status: 'outage', message: `${provider} did not complete the request.`, retryAfterSeconds: 30 }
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
    const checked = row ? (await clearExpiredBlocks(db, provider)) ?? row : null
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
