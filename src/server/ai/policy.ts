// Zero-paid policy, conservative free-tier caps and provider error vocabulary.
// Caps are intentionally BELOW the documented free limits so My Restaurant stops
// before any billable overage is possible. Nothing in this file enables a
// paid model, billing, credits or an upgrade.
import type { AiProviderName, AiTaskKind } from '../../shared/ai'

export interface ProviderPolicy {
  provider: AiProviderName
  displayName: string
  /** Order in the free-only allowlist; only models known to be free-tier are eligible. */
  textModelPriority: string[]
  visionModelPriority: string[]
  dailyRequestCap: number
  perMinuteRequestCap: number
  tokensPerMinuteCap: number
  dailyTokenCap: number
  /** Conservative local monthly caps, below the free-tier daily cap times the month. */
  monthlyRequestCap: number
  monthlyTokenCap: number
  /** Maximum in-flight requests for this provider across all workers. */
  maxConcurrentRequests: number
  /** Per-request network timeout for this provider. */
  requestTimeoutMs: number
  /** Output cap for this provider so the token reservation stays below free limits. */
  maxOutputTokensCap: number
  /** Default cooldown after a temporary rate limit (used when no Retry-After exists). */
  rateLimitCooldownSeconds: number
  /** Default cooldown after a provider outage or network failure. */
  outageCooldownSeconds: number
  /** Bounded same-provider retries for fast transient failures (5xx / network). */
  maxTransientRetries: number
  /** Daily window timezone for local quota accounting. */
  quotaTimezone: 'America/Los_Angeles' | 'UTC'
}

// Gemini free tier: Flash-Lite class models are free of charge. Pro models are
// deliberately excluded even when the API key can list or call them.
// Conservative caps: 450 requests/day (below the documented 500/day free cap
// for the Flash-Lite free tier), 10 requests/minute (below 15 RPM).
const GEMINI_POLICY: ProviderPolicy = {
  provider: 'gemini',
  displayName: 'Google Gemini',
  textModelPriority: ['gemini-3.1-flash-lite', 'gemini-2.5-flash-lite', 'gemini-flash-lite-latest'],
  visionModelPriority: ['gemini-3.1-flash-lite', 'gemini-2.5-flash-lite', 'gemini-flash-lite-latest'],
  dailyRequestCap: 450,
  perMinuteRequestCap: 10,
  tokensPerMinuteCap: 180_000,
  dailyTokenCap: 3_000_000,
  monthlyRequestCap: 13_500,
  monthlyTokenCap: 90_000_000,
  maxConcurrentRequests: 2,
  // Vision requests with a large JSON schema can be slow. A 60s timeout
  // caused avoidable fallbacks, so Gemini gets 90s per request.
  requestTimeoutMs: 90_000,
  maxOutputTokensCap: 6000,
  rateLimitCooldownSeconds: 45,
  outageCooldownSeconds: 20,
  maxTransientRetries: 1,
  quotaTimezone: 'America/Los_Angeles',
}

// Groq free plan observed in live response headers: 100 requests/day,
// 8,000 tokens/minute (7,000 input tokens/minute for Qwen vision). Caps stay
// under all three limits. Only free-plan models are allowlisted.
const GROQ_POLICY: ProviderPolicy = {
  provider: 'groq',
  displayName: 'Groq',
  textModelPriority: ['openai/gpt-oss-20b', 'openai/gpt-oss-120b', 'qwen/qwen3.8-27b'],
  visionModelPriority: ['qwen/qwen3.8-27b'],
  dailyRequestCap: 90,
  perMinuteRequestCap: 8,
  tokensPerMinuteCap: 6_000,
  dailyTokenCap: 190_000,
  monthlyRequestCap: 2_700,
  monthlyTokenCap: 5_700_000,
  // Groq's free vision model has a 7,000 input-token/minute limit. One
  // vision request at a time keeps the reservation inside the free cap.
  maxConcurrentRequests: 1,
  requestTimeoutMs: 60_000,
  maxOutputTokensCap: 2048,
  rateLimitCooldownSeconds: 30,
  outageCooldownSeconds: 20,
  maxTransientRetries: 1,
  quotaTimezone: 'UTC',
}

export const PROVIDER_POLICIES: Record<AiProviderName, ProviderPolicy> = {
  gemini: GEMINI_POLICY,
  groq: GROQ_POLICY,
}

export const PROVIDER_ORDER: AiProviderName[] = ['gemini', 'groq']

export function policyFor(provider: AiProviderName): ProviderPolicy {
  return PROVIDER_POLICIES[provider]
}

export function taskRequiresVision(task: AiTaskKind): boolean {
  return task === 'screenshot_extract' || task === 'screenshot_verify'
}

/** Chooses a free-allowlisted model that is actually present in the provider's model list. */
export function chooseModel(
  provider: AiProviderName,
  availableModels: string[],
  requiresVision: boolean,
): string | null {
  const policy = policyFor(provider)
  const available = new Set(availableModels)
  const priority = requiresVision ? policy.visionModelPriority : policy.textModelPriority
  for (const candidate of priority) {
    if (available.has(candidate)) return candidate
  }
  // Text tasks may use a vision-capable free model when no text-only model is available.
  if (!requiresVision) {
    for (const candidate of policy.visionModelPriority) {
      if (available.has(candidate)) return candidate
    }
  }
  return null
}

export function eligibleFreeModels(provider: AiProviderName, requiresVision: boolean): string[] {
  const policy = policyFor(provider)
  return requiresVision ? [...policy.visionModelPriority] : [...policy.textModelPriority]
}

export type ProviderErrorKind =
  | 'rate_limited'
  | 'daily_quota_exhausted'
  | 'invalid_credentials'
  | 'insufficient_credits'
  | 'outage'
  | 'unsupported_model'
  | 'network_error'
  | 'invalid_response'
  | 'bad_request'

export class ProviderCallError extends Error {
  readonly kind: ProviderErrorKind
  readonly httpStatus: number | null
  readonly retryAfterSeconds: number | null
  readonly safeDetail: string
  constructor(kind: ProviderErrorKind, message: string, options: { httpStatus?: number | null; retryAfterSeconds?: number | null; safeDetail?: string } = {}) {
    super(message)
    this.name = 'ProviderCallError'
    this.kind = kind
    this.httpStatus = options.httpStatus ?? null
    this.retryAfterSeconds = options.retryAfterSeconds ?? null
    this.safeDetail = (options.safeDetail ?? message).slice(0, 400)
  }
}

export class AiProvidersUnavailableError extends Error {
  readonly code = 'ai_providers_unavailable'
  readonly retryAfterSeconds: number
  readonly attempts: { provider: AiProviderName; status: string; message: string }[]
  constructor(message: string, attempts: { provider: AiProviderName; status: string; message: string }[], retryAfterSeconds: number) {
    super(message)
    this.name = 'AiProvidersUnavailableError'
    this.attempts = attempts
    this.retryAfterSeconds = retryAfterSeconds
  }
}

export function isAiProvidersUnavailable(error: unknown): error is AiProvidersUnavailableError {
  return Boolean(error && typeof error === 'object' && (error as { code?: unknown }).code === 'ai_providers_unavailable')
}

/** Parses durations like "14m24s", "7.56s", "120ms", "2h" into seconds. */
export function parseDurationSeconds(value: string | null | undefined): number | null {
  if (!value) return null
  const trimmed = value.trim()
  if (!trimmed) return null
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.ceil(Number(trimmed))
  const units: Record<string, number> = { d: 86400, h: 3600, m: 60, s: 1, ms: 0.001 }
  let total = 0
  let matched = false
  const re = /(\d+(?:\.\d+)?)(ms|d|h|m|s)/gi
  let match: RegExpExecArray | null
  while ((match = re.exec(trimmed))) {
    matched = true
    total += Number(match[1]) * units[match[2].toLowerCase()]
  }
  return matched ? Math.max(1, Math.ceil(total)) : null
}

/**
 * Extracts a safe provider error code/message for classification and display.
 * Never includes request headers or credentials. Response bodies from these
 * providers do not echo the API key.
 */
export function safeProviderMessage(bodyText: string): string {
  let message = bodyText
  try {
    const parsed = JSON.parse(bodyText) as { error?: { message?: string; status?: string; code?: string | number; type?: string } }
    if (parsed?.error) {
      message = [parsed.error.status, parsed.error.type, parsed.error.message].filter(Boolean).join(' — ')
    }
  } catch {
    // Plain text body.
  }
  return message.replace(/\s+/g, ' ').slice(0, 400)
}

export function classifyHttpError(
  provider: AiProviderName,
  status: number,
  bodyText: string,
  headers: Headers,
): ProviderCallError {
  const detail = safeProviderMessage(bodyText)
  const lower = detail.toLowerCase()
  const untilMidnight = secondsUntilNextMidnight(provider, new Date())
  const retryAfterHeader = headers.get('retry-after')
  const retryAfter = parseDurationSeconds(retryAfterHeader)
  const isAuth = status === 401 || status === 403 && /api key|permission|unauthenticated|unauthorized|invalid.*key|access denied/.test(lower)
  // Only explicit billing/credit requirements count. Provider rate-limit messages
  // often include marketing text such as "Upgrade to Dev Tier"; that must not
  // turn a temporary free-tier rate limit into a billing classification.
  const isCredits = /insufficient[_\s-]?credits|billing is required|payment required|purchase credits|credit balance|account.*suspend|quota exceeded.*billing|enable billing|add.*billing/.test(lower)
  const isModel = status === 404 || /model[_\s-]?not[_\s-]?found|unknown model|unsupported model|does not exist|decommissioned|model.*not supported|no such model/.test(lower)
  const isDaily =
    status === 429 &&
    /per day|rpd|daily|requests per day|generate_requests_per_day|perday|day quota|quota.*day/.test(lower)
  const isMinute =
    status === 429 &&
    /per minute|tpm|itpm|otpm|per second|rpm|tokens per minute|requests per minute|rate limit reached/.test(lower)

  if (isCredits && (status === 402 || status === 403 || status === 429)) {
    return new ProviderCallError('insufficient_credits', `${provider} refused the request: billing or credits are required. Paid usage is disabled.`, {
      httpStatus: status,
      safeDetail: detail,
    })
  }
  if (isAuth) {
    return new ProviderCallError('invalid_credentials', `${provider} rejected the configured credentials (HTTP ${status}). The provider is blocked until the key is corrected.`, {
      httpStatus: status,
      safeDetail: detail,
    })
  }
  if (isModel) {
    return new ProviderCallError('unsupported_model', `${provider} does not support the selected model (HTTP ${status}).`, {
      httpStatus: status,
      safeDetail: detail,
    })
  }
  if (status === 429) {
    // Gemini may return RetryInfo in the body; Groq states "try again in 7.56s".
    let retryFromBody: number | null = null
    const inMatch = /try again in ([\d.]+)\s*(ms|s)/i.exec(detail)
    if (inMatch) retryFromBody = Math.ceil(Number(inMatch[1]) / (inMatch[2].toLowerCase() === 'ms' ? 1000 : 1))
    const retryDelay = /"retryDelay"\s*:\s*"([^"]+)"/.exec(bodyText)?.[1]
    const retryDelaySeconds = parseDurationSeconds(retryDelay)
    const wait = retryAfter ?? retryFromBody ?? retryDelaySeconds
    // If a 429 reports a daily signal, block for the day; otherwise a short cooldown.
    if (isDaily || (provider === 'gemini' && /quota.*exhausted.*per day/i.test(lower))) {
      return new ProviderCallError('daily_quota_exhausted', `${provider} daily free quota is exhausted. The provider will not be called again until the quota resets.`, {
        httpStatus: status,
        // Daily exhaustion is never retried on a short "try again" hint; the
        // provider stays blocked until its next daily quota window.
        retryAfterSeconds: untilMidnight,
        safeDetail: detail,
      })
    }
    // Groq: if the requests-remaining header is zero, it is the daily request bucket.
    if (provider === 'groq') {
      const remainingRequests = headers.get('x-ratelimit-remaining-requests')
      const limitRequests = Number(headers.get('x-ratelimit-limit-requests') ?? '')
      const resetRequests = parseDurationSeconds(headers.get('x-ratelimit-reset-requests'))
      const remainingTokens = Number(headers.get('x-ratelimit-remaining-tokens') ?? '')
      if (remainingRequests === '0' && /requests|rpd|per day/i.test(detail + ' ' + (headers.get('x-ratelimit-limit-requests') ? 'requests' : '')) && !/token/i.test(detail)) {
        return new ProviderCallError('daily_quota_exhausted', `${provider} daily free request quota is exhausted. The provider will not be called again until the quota resets.`, {
          httpStatus: status,
          retryAfterSeconds: untilMidnight,
          safeDetail: detail,
        })
      }
      if (remainingTokens === 0 || isMinute || /tokens/i.test(detail)) {
        return new ProviderCallError('rate_limited', `${provider} temporary token/request rate limit reached. Backing off before retrying.`, {
          httpStatus: status,
          retryAfterSeconds: Math.max(1, Math.min(wait ?? resetRequests ?? 30, provider === 'groq' ? 60 : 120)),
          safeDetail: detail,
        })
      }
      if (remainingRequests === '0' && limitRequests <= 100) {
        return new ProviderCallError('daily_quota_exhausted', `${provider} daily free request quota is exhausted. The provider will not be called again until the quota resets.`, {
          httpStatus: status,
          retryAfterSeconds: untilMidnight,
          safeDetail: detail,
        })
      }
    }
    return new ProviderCallError('rate_limited', `${provider} temporary rate limit reached (HTTP 429). Backing off before retrying.`, {
      httpStatus: status,
      retryAfterSeconds: Math.max(1, Math.min(wait ?? 30, 120)),
      safeDetail: detail,
    })
  }
  if (status === 400 || status === 422) {
    return new ProviderCallError('bad_request', `${provider} rejected the request (HTTP ${status}): ${detail}`, {
      httpStatus: status,
      safeDetail: detail,
    })
  }
  if (status >= 500) {
    return new ProviderCallError('outage', `${provider} is unavailable (HTTP ${status}).`, {
      httpStatus: status,
      retryAfterSeconds: Math.max(5, Math.min(retryAfter ?? 30, 300)),
      safeDetail: detail,
    })
  }
  return new ProviderCallError('outage', `${provider} returned an unexpected HTTP ${status}.`, {
    httpStatus: status,
    retryAfterSeconds: 30,
    safeDetail: detail,
  })
}

/** Next midnight in a provider's quota timezone, as a UTC ISO string. */
export function nextMidnightIso(timeZone: 'America/Los_Angeles' | 'UTC', now = new Date()): string {
  if (timeZone === 'UTC') {
    const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0))
    return next.toISOString()
  }
  // Find the local date in the target zone, then advance to its next midnight.
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now)
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0)
  const y = get('year')
  const m = get('month')
  const d = get('day')
  // Determine the zone offset at the candidate midnight by iterating a UTC guess.
  const target = new Date(Date.UTC(y, m - 1, d + 1, 0, 0, 0))
  let guess = new Date(target.getTime())
  for (let i = 0; i < 3; i += 1) {
    const zoned = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(guess)
    const val = (type: string) => Number(zoned.find((part) => part.type === type)?.value ?? 0)
    const delta = target.getTime() - Date.UTC(val('year'), val('month') - 1, val('day'), val('hour'), val('minute'), val('second'))
    if (delta === 0) break
    guess = new Date(guess.getTime() + delta)
  }
  return guess.toISOString()
}

export function quotaDayKey(provider: AiProviderName, now = new Date()): string {
  const zone = policyFor(provider).quotaTimezone
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}`
}

export function secondsUntilNextMidnight(provider: AiProviderName, now = new Date()): number {
  return Math.max(1, Math.ceil((Date.parse(nextMidnightIso(policyFor(provider).quotaTimezone, now)) - now.getTime()) / 1000))
}

/**
 * Exponential backoff with jitter. Jitter spreads retries so several queued
 * jobs do not hit a recovered provider at the same moment.
 */
export function nextRetryDelaySeconds(attempt: number, base = 30, max = 900): number {
  const exponential = Math.min(max, Math.max(base, base * 2 ** Math.max(0, attempt)))
  const jitter = Math.floor(Math.random() * Math.min(10, Math.max(1, exponential * 0.2)))
  return Math.min(max, exponential + jitter)
}

/** Conservative input-token estimate for preflight reservations. */
export function estimateInputTokens(
  provider: AiProviderName,
  parts: { systemChars: number; promptChars: number; schemaChars: number; imageCount: number },
): number {
  const textTokens = Math.ceil((parts.systemChars + parts.promptChars + parts.schemaChars) / 4)
  // Images are charged a flat conservative allowance rather than the base64
  // byte length, which is not proportional to vision tokens.
  const imageTokens = parts.imageCount * (provider === 'groq' ? 1500 : 1200)
  return textTokens + imageTokens
}

export function monthlyCapKeys(provider: AiProviderName, now = new Date()): { monthPrefix: string } {
  const zone = policyFor(provider).quotaTimezone
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(now)
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? ''
  return { monthPrefix: `${get('year')}-${get('month')}-` }
}

/** First moment of the next month in the provider's quota timezone. */
export function nextMonthStartIso(timeZone: 'America/Los_Angeles' | 'UTC', now = new Date()): string {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })
  const parts = fmt.formatToParts(now)
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0)
  const target = new Date(Date.UTC(get('year'), get('month'), 1, 0, 0, 0))
  let guess = new Date(target.getTime())
  for (let i = 0; i < 3; i += 1) {
    const zoned = fmt.formatToParts(guess)
    const val = (type: string) => Number(zoned.find((part) => part.type === type)?.value ?? 0)
    const delta = target.getTime() - Date.UTC(val('year'), val('month') - 1, val('day'), val('hour'), val('minute'), val('second'))
    if (delta === 0) break
    guess = new Date(guess.getTime() + delta)
  }
  return guess.toISOString()
}

export function jitteredDelayMs(baseMs: number, capMs: number): number {
  const bounded = Math.max(0, Math.min(baseMs, capMs))
  return Math.round(bounded + Math.random() * Math.min(400, Math.max(50, bounded * 0.3)))
}
