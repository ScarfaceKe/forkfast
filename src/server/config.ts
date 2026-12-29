import type { Env } from './env'

export type AppEnv = 'development' | 'preview' | 'production'

export interface AppConfig {
  appEnv: AppEnv
  /** Canonical origin used for same-origin checks. */
  origin: string | null
  /** Business timezone for the sales platform (not the demo storefront). */
  timezone: string
  /** Currency for quotations and subscriptions. Minor units in the database. */
  currency: string
  adminEmails: string[]
  jobsTickSecret: string | null
  authConfigured: boolean
  ai: {
    provider: 'rules' | 'openai'
    model: string | null
    configured: boolean
    /** Reason shown to administrators when the configured engine cannot run. */
    note: string
    inputUsdPerMTok: number
    outputUsdPerMTok: number
  }
}

const list = (value: string | undefined): string[] =>
  (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

function inferEnv(env: Env): AppEnv {
  const explicit = (env.APP_ENV ?? '').trim().toLowerCase()
  if (explicit === 'development' || explicit === 'preview' || explicit === 'production') return explicit
  const origin = (env.APP_ORIGIN ?? '').trim()
  if (!origin) return 'development'
  return /-preview\./.test(new URL(origin).hostname) ? 'preview' : 'production'
}

/**
 * Configuration is read per request from bindings; nothing is baked into the
 * client bundle. Domain-independent: APP_ORIGIN is the only place a hostname
 * appears, so connecting a custom domain later is a configuration change.
 */
export function readConfig(env: Env): AppConfig {
  const origin = (env.APP_ORIGIN ?? '').trim() || null
  const requested = (env.AI_PROVIDER ?? '').trim().toLowerCase()
  const provider = requested === 'openai' ? 'openai' : 'rules'
  const key = (env.OPENAI_API_KEY ?? '').trim()
  const model = (env.AI_MODEL ?? '').trim() || (provider === 'openai' ? 'gpt-6.2-astra' : null)
  const configured = provider === 'rules' ? true : Boolean(key)
  const routerKeysPresent = Boolean((env.GOOGLE_GEMINI_KEY ?? '').trim() || (env.GROQ_API_KEY ?? '').trim())
  const note =
    provider === 'rules'
      ? routerKeysPresent
        ? 'Rules-based base analysis, plus optional evidence-only enhancement through the central free-only Gemini/Groq AI router. No paid provider is called.'
        : 'Rules-based research engine: it reads recorded lead data and the supplied website, and never calls an external AI. Every inference is labelled.'
      : configured
        ? `Legacy AI_PROVIDER=openai is set. If Gemini/Groq keys are configured, calls route through the free-only central router; no OpenAI request is made.`
        : 'AI_PROVIDER=openai is set but OPENAI_API_KEY is missing, so research jobs will fail with a configuration error until the key is added.'
  return {
    appEnv: inferEnv(env),
    origin,
    timezone: (env.BUSINESS_TIMEZONE ?? '').trim() || 'Africa/Nairobi',
    currency: ((env.SALES_CURRENCY ?? '').trim() || 'KES').toUpperCase(),
    adminEmails: list(env.ADMIN_EMAILS).map((e) => e.toLowerCase()),
    jobsTickSecret: (env.JOBS_TICK_SECRET ?? '').trim() || null,
    authConfigured: Boolean((env.ADMIN_PASSWORD ?? '').trim()),
    ai: {
      provider,
      model,
      configured,
      note,
      inputUsdPerMTok: Number((env.AI_INPUT_USD_PER_MTOK ?? '').trim()) || 0,
      outputUsdPerMTok: Number((env.AI_OUTPUT_USD_PER_MTOK ?? '').trim()) || 0,
    },
  }
}
