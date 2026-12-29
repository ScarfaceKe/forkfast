// Shared types for the central My Restaurant AI router and monitoring dashboard.
// No keys or provider payloads are ever included in these DTOs.

export type AiProviderName = 'gemini' | 'groq'

export type AiProviderStatus =
  | 'not_configured'
  | 'unapproved'
  | 'unknown'
  | 'available'
  | 'rate_limited'
  | 'daily_quota_exhausted'
  | 'invalid_credentials'
  | 'insufficient_credits'
  | 'outage'
  | 'unsupported_model'
  | 'network_error'

export type AiTaskKind =
  | 'screenshot_extract'
  | 'screenshot_verify'
  | 'research'
  | 'sales_message'
  | 'website_interpretation'
  | 'customer_reply'
  | 'generic'

export interface AiProviderMonitorDto {
  provider: AiProviderName
  displayName: string
  keyPresent: boolean
  configured: boolean
  freeTierConfirmed: boolean
  status: AiProviderStatus
  statusLabel: string
  available: boolean
  statusMessage: string
  model: string | null
  visionModel: string | null
  modelsAvailable: string[]
  eligibleModels: string[]
  quota: {
    dayKey: string
    dailyRequestCap: number
    requestsToday: number
    requestsPerMinuteCap: number
    requestsLastMinute: number
    tokensPerMinuteCap: number
    tokensLastMinute: number
    tokensToday: number
    resetsAt: string | null
    blockedUntil: string | null
    quotaStatus: 'available' | 'near_limit' | 'rate_limited' | 'daily_exhausted' | 'blocked' | 'unavailable'
  }
  lastCheckedAt: string | null
  lastSuccessAt: string | null
  lastErrorAt: string | null
  lastError: string | null
  requestsProcessed: number
  requestsFailed: number
}

export interface AiSwitchDto {
  id: string
  fromProvider: string | null
  toProvider: string | null
  reason: string
  detail: string | null
  task: string | null
  createdAt: string
}

export interface AiDashboardResponse {
  providers: AiProviderMonitorDto[]
  global: {
    currentProvider: AiProviderName | 'none'
    automaticSwitching: boolean
    bothUnavailable: boolean
    banner: string | null
    pendingJobs: number
    completedJobs: number
    failedJobs: number
    lastRecoveryAt: string | null
    lastRecoveryDetail: string | null
    paidApiSpendingMicros: number
    zeroPaidGuard: true
    switchHistory: AiSwitchDto[]
    lastError: string | null
  }
  queue: {
    waitingForAi: number
    queuedAiJobs: number
    runningAiJobs: number
  }
  policy: {
    primary: 'gemini'
    secondary: 'groq'
    freeOnly: true
    note: string
  }
  recentUsage: {
    id: string
    provider: string
    model: string
    task: string
    status: string
    requestSent: boolean
    httpStatus: number | null
    errorKind: string | null
    inputTokens: number
    outputTokens: number
    latencyMs: number | null
    createdAt: string
  }[]
}

export const AI_PROVIDER_LABELS: Record<string, string> = {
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

export const BOTH_AI_UNAVAILABLE_BANNER = 'BOTH AI PROVIDERS TEMPORARILY UNAVAILABLE'
export const AI_RESUME_MESSAGE = 'Processing will resume when verified free capacity becomes available.'
