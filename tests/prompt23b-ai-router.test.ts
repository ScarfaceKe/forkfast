import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createAdminRoutes } from '../src/server/routes/admin'
import { internalRoutes } from '../src/server/routes/internal'
import { runMigrations } from '../src/server/db/migrator'
import { all, first, run } from '../src/server/db/client'
import { runAiTask, isAiProvidersUnavailable } from '../src/server/ai'
import { getAiDashboard } from '../src/server/ai/dashboard'
import { createMemoryBucket, createTestEnv, executionContext, type TestEnv } from './helpers'

// Prompt 23B tests. ALL provider quota, rate-limit and credential failures in
// this file are SIMULATED with a controlled fetch stub against real D1 rows,
// real jobs and real HTTP routes. They prove router behaviour; they are not
// evidence of a provider's real quota response. Real API integration tests
// live in tests/live-ai-providers.test.ts and are opt-in.

let context: TestEnv
const origin = 'https://sales.example'
const tickSecret = 'p23b-tick-secret'
const bucket = createMemoryBucket() as unknown as R2Bucket
const owner = {
  id: 'admin-p23b-owner',
  authSubject: 'sub-p23b-owner',
  email: 'p23b-owner@example.com',
  displayName: 'P23B Owner',
  role: 'owner' as const,
  status: 'active' as const,
  lastSeenAt: null,
}
const viewer = { ...owner, id: 'admin-p23b-viewer', role: 'viewer' as const }

const baseEnv = () => ({
  ...context.env,
  APP_ORIGIN: origin,
  JOBS_TICK_SECRET: tickSecret,
  GOOGLE_GEMINI_KEY: 'test-gemini-key',
  GROQ_API_KEY: 'test-groq-key',
  GEMINI_FREE_TIER_CONFIRMED: 'true',
  GROQ_FREE_TIER_CONFIRMED: 'true',
  OPENAI_API_KEY: '',
  WHATSAPP_SERVICE_SECRET: 'test-wa-secret',
  FILES: bucket,
})

const db = () => context.env.DB!
const routesFor = (access: 'owner' | 'viewer' | 'anonymous') =>
  createAdminRoutes({
    resolve: async () => {
      if (access === 'anonymous') return { status: 'anonymous' }
      return { status: 'authorized', admin: access === 'viewer' ? viewer : owner }
    },
  })
const call = (access: 'owner' | 'viewer' | 'anonymous', path: string, init: RequestInit = {}) =>
  routesFor(access).fetch(new Request(`${origin}${path}`, init), baseEnv(), executionContext)

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
function pngFile(name: string): File {
  return new File([PNG_BYTES], name, { type: 'image/png' })
}

interface StubMode {
  gemini: 'ok' | 'daily' | 'rate' | 'invalid' | 'outage' | 'verify_daily'
  groq: 'ok' | 'daily' | 'rate' | 'invalid' | 'outage'
}
let mode: StubMode = { gemini: 'ok', groq: 'ok' }
let geminiCalls = 0
let groqCalls = 0
let fetchLog: { provider: string; method: string; path: string }[] = []
let fixture: { businessName?: string; phone?: string; category?: string } = {}

const geminiModels = [{ name: 'models/gemini-3.1-flash-lite', supportedGenerationMethods: ['generateContent'] }]
const groqModels = [{ id: 'qwen/qwen3.8-27b' }, { id: 'openai/gpt-oss-20b' }]
const jsonResponse = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
const textResponse = (body: string, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/plain' } })

function extractionFor(): Record<string, unknown> {
  return {
    ocrText: 'Visible fixture screenshot',
    businessName: fixture.businessName ?? 'Fixture Grill',
    brandName: fixture.businessName ?? 'Fixture Grill',
    category: fixture.category ?? 'restaurant',
    description: 'Fixture business',
    contacts: fixture.phone
      ? [{ phone: fixture.phone, whatsapp: true, branchName: '', town: '', county: '', estate: '', address: '', evidence: 'Visible phone' }]
      : [],
    emails: [],
    websites: [],
    socialProfiles: [],
    locations: [],
    products: [],
    openingHours: [],
    deliveryInfo: '',
    collectionInfo: '',
    promotions: [],
    evidence: [{ field: 'businessName', value: 'Visible heading' }],
    unclear: [],
  }
}

const geminiQuota = () =>
  jsonResponse(
    {
      error: {
        code: 429,
        message: "Quota exceeded for quota metric 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' and limit 'GenerateRequestsPerDayPerProjectPerModel-FreeTier'",
        status: 'RESOURCE_EXHAUSTED',
        details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '31s' }],
      },
    },
    429,
  )
const geminiRate = () =>
  jsonResponse({ error: { code: 429, message: 'Resource exhausted: requests per minute limit reached. Retry after 20s.', status: 'RESOURCE_EXHAUSTED' } }, 429, { 'retry-after': '20' })
const groqQuota = () =>
  jsonResponse(
    {
      error: {
        message: 'Rate limit reached for model `qwen/qwen3.8-27b` in organization `test` on requests per day (RPD): Limit 100, Used 100. Please try again in 200ms. Need more tokens? Upgrade to Dev Tier today at https://console.groq.com/settings/billing',
        type: 'requests',
        code: 'rate_limit_exceeded',
      },
    },
    429,
    { 'x-ratelimit-limit-requests': '100', 'x-ratelimit-limit-tokens': '8000', 'x-ratelimit-remaining-requests': '0', 'x-ratelimit-remaining-tokens': '5000', 'x-ratelimit-reset-requests': '14m24s' },
  )
const groqRate = () =>
  jsonResponse(
    {
      error: {
        message: 'Rate limit reached for model `qwen/qwen3.8-27b` on input tokens per minute (ITPM): Limit 7000, Used 6900, Requested 2000. Please try again in 7.56s. Need more tokens? Upgrade to Dev Tier today at https://console.groq.com/settings/billing',
        type: 'tokens',
        code: 'rate_limit_exceeded',
      },
    },
    429,
    { 'x-ratelimit-limit-requests': '100', 'x-ratelimit-limit-tokens': '8000', 'x-ratelimit-remaining-requests': '99', 'x-ratelimit-remaining-tokens': '0', 'x-ratelimit-reset-tokens': '7.56s' },
  )

const realFetch = globalThis.fetch
beforeAll(async () => {
  context = await createTestEnv()
  await runMigrations(db())
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const url = new URL(raw)
    const method = init?.method ?? 'GET'
    if (url.hostname === 'generativelanguage.googleapis.com') {
      if (url.pathname === '/v1beta/models') {
        fetchLog.push({ provider: 'gemini', method, path: 'models' })
        return jsonResponse({ models: geminiModels })
      }
      if (url.pathname.endsWith(':generateContent')) {
        geminiCalls += 1
        fetchLog.push({ provider: 'gemini', method, path: 'generate' })
        const body = JSON.parse(String(init?.body ?? '{}')) as { contents?: { parts?: { text?: string }[] }[]; systemInstruction?: { parts?: { text?: string }[] } }
        const parts = (body.contents ?? []).flatMap((entry) => entry.parts ?? [])
        const prompt = parts.map((part) => part.text ?? '').join('\n')
        const isVerify = /^PASS:\s*verif/i.test(prompt)
        if (mode.gemini === 'daily' || (mode.gemini === 'verify_daily' && isVerify)) return geminiQuota()
        if (mode.gemini === 'rate') return geminiRate()
        if (mode.gemini === 'invalid') return jsonResponse({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } }, 400)
        if (mode.gemini === 'outage') return jsonResponse({ error: { message: 'Internal error' } }, 500)
        let output: unknown = { introText: '' }
        if (prompt.startsWith('PASS:')) output = extractionFor()
        else if (prompt.includes('RETURN_JSON_OK')) output = { ok: true, text: 'gemini simulated answer' }
        return jsonResponse({
          candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(output) }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 30, candidatesTokenCount: 20, totalTokenCount: 50 },
          modelVersion: 'gemini-3.1-flash-lite',
          responseId: `gemini-stub-${geminiCalls}`,
        })
      }
    }
    if (url.hostname === 'api.groq.com') {
      if (url.pathname === '/openai/v1/models') {
        fetchLog.push({ provider: 'groq', method, path: 'models' })
        return jsonResponse({ data: groqModels })
      }
      if (url.pathname === '/openai/v1/chat/completions') {
        groqCalls += 1
        fetchLog.push({ provider: 'groq', method, path: 'chat' })
        const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string; messages?: { role?: string; content?: string | { type?: string; text?: string }[] }[] }
        const userPrompt = (body.messages ?? [])
          .filter((entry) => entry.role === 'user')
          .map((entry) => (typeof entry.content === 'string' ? entry.content : (entry.content ?? []).filter((part) => part.type === 'text').map((part) => part.text ?? '').join('\n')))
          .join('\n')
        const isVerify = /^PASS:\s*verif/i.test(userPrompt)
        if (mode.groq === 'daily') return groqQuota()
        if (mode.groq === 'rate') return groqRate()
        if (mode.groq === 'invalid') return jsonResponse({ error: { message: 'Invalid API Key', type: 'invalid_request_error', code: 'invalid_api_key' } }, 401)
        if (mode.groq === 'outage') return jsonResponse({ error: { message: 'Service unavailable' } }, 503)
        let output: unknown = { introText: '' }
        if (userPrompt.startsWith('PASS:')) output = extractionFor()
        else if (userPrompt.includes('RETURN_JSON_OK')) output = { ok: true, text: 'groq simulated answer' }
        void isVerify
        return jsonResponse(
          {
            id: `groq-stub-${groqCalls}`,
            model: body.model ?? 'qwen/qwen3.8-27b',
            choices: [{ message: { role: 'assistant', content: JSON.stringify(output) }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 30, completion_tokens: 20, total_tokens: 50 },
          },
          200,
          { 'x-ratelimit-limit-requests': '100', 'x-ratelimit-limit-tokens': '8000', 'x-ratelimit-remaining-requests': '99', 'x-ratelimit-remaining-tokens': '7000' },
        )
      }
    }
    return textResponse('not found', 404)
  }) as typeof fetch
})

beforeEach(async () => {
  mode = { gemini: 'ok', groq: 'ok' }
  geminiCalls = 0
  groqCalls = 0
  fetchLog = []
  fixture = { businessName: 'Fixture Grill', phone: '0712345678', category: 'restaurant' }
  await run(db(), 'DELETE FROM ai_provider_usage')
  await run(db(), 'DELETE FROM ai_provider_switches')
  await run(db(), "UPDATE ai_providers SET status = 'available', status_reason = NULL, blocked_until = NULL, quota_reset_at = NULL, last_error = NULL, last_error_at = NULL, models_json = '[]', last_model_refresh_at = NULL, consecutive_failures = 0")
  await run(db(), "UPDATE ai_router_state SET active_provider = 'none', last_recovery_at = NULL, last_recovery_detail = NULL WHERE id = 'default'")
  // Clear queued/screenshot fixtures between scenarios.
  await run(db(), 'DELETE FROM jobs')
  await run(db(), 'DELETE FROM lead_screenshot_contacts')
  await run(db(), 'DELETE FROM lead_screenshots')
  await run(db(), 'DELETE FROM lead_attachments')
  await run(db(), 'DELETE FROM job_attempts')
})

afterAll(async () => {
  globalThis.fetch = realFetch
  await context.dispose()
})

const task = (overrides: Record<string, unknown> = {}) => ({
  task: 'generic' as const,
  system: 'Return JSON only.',
  prompt: 'RETURN_JSON_OK',
  jsonSchema: { type: 'object', additionalProperties: false, required: ['ok', 'text'], properties: { ok: { type: 'boolean' }, text: { type: 'string' } } },
  schemaName: 'forkfast_test',
  ...overrides,
})

async function tickOnce(env = baseEnv()): Promise<{ claimed: number; succeeded: number; failed: number; deferred: number }> {
  const response = await internalRoutes.fetch(
    new Request(`${origin}/tick`, { method: 'POST', headers: { Authorization: `Bearer ${tickSecret}` } }),
    env,
    executionContext,
  )
  expect(response.status).toBe(200)
  const payload = (await response.json()) as { ok: true; data: { claimed: number; succeeded: number; failed: number; deferred: number } }
  return payload.data
}

async function drain(maxTicks = 20, env = baseEnv()): Promise<void> {
  for (let i = 0; i < maxTicks; i += 1) {
    const summary = await tickOnce(env)
    if (summary.claimed === 0) return
  }
  throw new Error('Queue did not drain.')
}

async function uploadScreenshot(name = 'fixture.png'): Promise<{ leadId: string; screenshotId: string }> {
  const form = new FormData()
  form.append('files', pngFile(name))
  const response = await call('owner', '/leads/screenshot-intake', { method: 'POST', headers: { Origin: origin }, body: form })
  const payload = (await response.json()) as { ok: true; data: { leadId: string; screenshots: { id: string }[] } }
  expect(response.status, JSON.stringify(payload)).toBe(201)
  return { leadId: payload.data.leadId, screenshotId: payload.data.screenshots[0].id }
}

async function count(sql: string, ...params: unknown[]): Promise<number> {
  return (await first<{ n: number }>(db(), sql, ...params))?.n ?? 0
}

async function expireAllProviderBlocks(): Promise<void> {
  await run(db(), "UPDATE ai_providers SET status = 'available', status_reason = NULL, blocked_until = NULL, quota_reset_at = NULL")
}

describe('TEST A: both providers available', () => {
  it('selects Gemini as primary, records usage and reports zero paid spending', async () => {
    const result = await runAiTask(baseEnv(), db(), task())
    expect(result.provider).toBe('gemini')
    expect(result.model).toBe('gemini-3.1-flash-lite')
    expect(result.json).toEqual({ ok: true, text: 'gemini simulated answer' })
    expect(geminiCalls).toBe(1)
    expect(groqCalls).toBe(0)

    const dashboard = await getAiDashboard(baseEnv(), db())
    expect(dashboard.providers.find((p) => p.provider === 'gemini')?.status).toBe('available')
    expect(dashboard.providers.find((p) => p.provider === 'groq')?.status).toBe('available')
    expect(dashboard.global.currentProvider).toBe('gemini')
    expect(dashboard.global.automaticSwitching).toBe(true)
    expect(dashboard.global.paidApiSpendingMicros).toBe(0)
    expect(dashboard.global.zeroPaidGuard).toBe(true)
    expect(dashboard.global.switchHistory[0]?.toProvider).toBe('gemini')
    expect(dashboard.global.bothUnavailable).toBe(false)
    expect(groqCalls).toBe(0)
  })
})

describe('TEST B: Gemini reaches its free quota (simulated)', () => {
  it('detects daily quota exhaustion, stops calling Gemini and automatically switches to Groq', async () => {
    // Morning: Gemini is available and serves the task.
    const morning = await runAiTask(baseEnv(), db(), task())
    expect(morning.provider).toBe('gemini')
    expect(geminiCalls).toBe(1)

    // Later: Gemini reaches its simulated free daily quota.
    mode.gemini = 'daily'
    const onGroq = await runAiTask(baseEnv(), db(), task())
    expect(onGroq.provider).toBe('groq')
    expect(onGroq.json).toEqual({ ok: true, text: 'groq simulated answer' })
    expect(geminiCalls).toBe(2)
    expect(groqCalls).toBe(1)

    const gemini = await first<{ status: string; blocked_until: string | null; quota_reset_at: string | null }>(db(), "SELECT status, blocked_until, quota_reset_at FROM ai_providers WHERE provider = 'gemini'")
    expect(gemini?.status).toBe('daily_quota_exhausted')
    expect(gemini?.blocked_until).toBeTruthy()
    expect(gemini?.quota_reset_at).toBeTruthy()

    // The next task must not call Gemini again while its daily quota is blocked.
    const second = await runAiTask(baseEnv(), db(), task())
    expect(second.provider).toBe('groq')
    expect(geminiCalls).toBe(2)
    expect(groqCalls).toBe(2)

    const dashboard = await getAiDashboard(baseEnv(), db())
    expect(dashboard.global.currentProvider).toBe('groq')
    expect(dashboard.global.switchHistory.some((entry) => entry.fromProvider === 'gemini' && entry.toProvider === 'groq')).toBe(true)
    expect(dashboard.global.switchHistory.some((entry) => (entry.fromProvider === null || entry.fromProvider === 'none') && entry.toProvider === 'gemini')).toBe(true)
  })
})

describe('TEST C: Groq reaches its free quota, then Gemini becomes available (simulated)', () => {
  it('checks Gemini availability, queues when still exhausted, and switches back to Gemini when capacity returns', async () => {
    mode.gemini = 'daily'
    const onGroq = await runAiTask(baseEnv(), db(), task())
    expect(onGroq.provider).toBe('groq')
    expect(geminiCalls).toBe(1)

    // Groq now hits its daily quota while Gemini is still exhausted.
    mode.groq = 'daily'
    const error = await runAiTask(baseEnv(), db(), task()).catch((caught) => caught)
    expect(isAiProvidersUnavailable(error)).toBe(true)
    expect(geminiCalls).toBe(1) // exhausted Gemini was not called again
    expect(groqCalls).toBe(2)

    const groq = await first<{ status: string }>(db(), "SELECT status FROM ai_providers WHERE provider = 'groq'")
    expect(groq?.status).toBe('daily_quota_exhausted')
    const both = await getAiDashboard(baseEnv(), db())
    expect(both.global.bothUnavailable).toBe(true)
    expect(both.global.banner).toContain('BOTH AI PROVIDERS TEMPORARILY UNAVAILABLE')
    expect(both.global.currentProvider).toBe('none')

    // Simulate Gemini's quota window reset. No manual switch is invoked.
    await expireAllProviderBlocks()
    await run(db(), "UPDATE ai_providers SET status = 'available' WHERE provider = 'gemini'")
    mode.gemini = 'ok'
    const recovered = await runAiTask(baseEnv(), db(), task())
    expect(recovered.provider).toBe('gemini')
    expect(geminiCalls).toBe(2)
    const after = await getAiDashboard(baseEnv(), db())
    expect(after.global.currentProvider).toBe('gemini')
    expect(after.global.lastRecoveryAt).toBeTruthy()
    expect(after.global.switchHistory.some((entry) => (entry.fromProvider === null || entry.fromProvider === 'none') && entry.toProvider === 'gemini')).toBe(true)
  })
})

describe('TEST D: both providers exhausted (simulated)', () => {
  it('queues the screenshot task persistently, shows the exact banner, and makes no further provider requests', async () => {
    mode.gemini = 'daily'
    mode.groq = 'daily'
    const { screenshotId } = await uploadScreenshot()

    const firstTick = await tickOnce()
    expect(firstTick.claimed).toBe(1)
    expect(firstTick.deferred).toBe(1)
    expect(firstTick.failed).toBe(0)
    expect(firstTick.succeeded).toBe(0)

    const shot = await first<{ status: string; error: string | null; extraction_json: string }>(db(), 'SELECT status, error, extraction_json FROM lead_screenshots WHERE id = ?', screenshotId)
    expect(shot?.status).toBe('queued')
    expect(shot?.error).toContain('BOTH AI PROVIDERS TEMPORARILY UNAVAILABLE')
    expect(shot?.extraction_json).toBe('{}')

    const job = await first<{ status: string; attempts: number; max_attempts: number; run_at: string; last_error: string | null; payload: string }>(db(), "SELECT status, attempts, max_attempts, run_at, last_error, payload FROM jobs WHERE type = 'lead.screenshot.process'")
    expect(job?.status).toBe('queued')
    expect(job?.attempts).toBe(0) // deferral does not consume an attempt
    expect(job?.last_error).toContain('BOTH AI PROVIDERS TEMPORARILY UNAVAILABLE')
    expect(Date.parse(job!.run_at)).toBeGreaterThan(Date.now())
    expect(JSON.parse(job!.payload)).toEqual({ screenshotId })
    expect(await count("SELECT COUNT(*) AS n FROM leads WHERE primary_phone = '+254712345678'")).toBe(0)

    const geminiBefore = geminiCalls
    const groqBefore = groqCalls
    // Make the job due again while both are still exhausted. Blocked providers
    // must not be called again; the job is simply deferred again.
    await run(db(), "UPDATE jobs SET run_at = '2000-01-01T00:00:00.000Z' WHERE type = 'lead.screenshot.process'")
    const secondTick = await tickOnce()
    expect(secondTick.deferred).toBe(1)
    expect(geminiCalls).toBe(geminiBefore)
    expect(groqCalls).toBe(groqBefore)

    const dashboard = await getAiDashboard(baseEnv(), db())
    expect(dashboard.global.bothUnavailable).toBe(true)
    expect(dashboard.global.banner).toContain('BOTH AI PROVIDERS TEMPORARILY UNAVAILABLE')
    expect(dashboard.global.banner).toContain('Gemini: Daily free quota reached')
    expect(dashboard.global.banner).toContain('Groq: Daily free quota reached')
    expect(dashboard.global.banner).toContain('Pending tasks: 1')
    expect(dashboard.global.pendingJobs).toBe(1)
    expect(dashboard.global.paidApiSpendingMicros).toBe(0)
    // Every recorded provider use was a real unsuccessful attempt; none succeeded.
    expect(await count("SELECT COUNT(*) AS n FROM ai_provider_usage WHERE status = 'success'")).toBe(0)
    expect(await count("SELECT COUNT(*) AS n FROM ai_provider_usage WHERE request_sent = 1 AND status = 'failed'")).toBe(2)
    expect(await count("SELECT COUNT(*) AS n FROM ai_provider_usage WHERE model LIKE '%pro%'")).toBe(0)
  })
})

describe('TEST E: Gemini becomes available again (simulated)', () => {
  it('resumes the queued screenshot automatically, creates one lead set and records recovery', async () => {
    mode.gemini = 'daily'
    mode.groq = 'daily'
    const { screenshotId } = await uploadScreenshot('resume.png')
    await tickOnce()
    expect(await count("SELECT COUNT(*) AS n FROM jobs WHERE status = 'queued' AND last_error LIKE 'BOTH AI PROVIDERS TEMPORARILY UNAVAILABLE%'")).toBe(1)

    // Simulate the reset of Gemini's free quota and make the deferred job due.
    await run(db(), "UPDATE ai_providers SET status = 'available', status_reason = NULL, blocked_until = NULL, quota_reset_at = NULL WHERE provider = 'gemini'")
    mode.gemini = 'ok'
    await run(db(), "UPDATE jobs SET run_at = '2000-01-01T00:00:00.000Z' WHERE status = 'queued'")
    await drain()

    const shot = await first<{ status: string; error: string | null; processed_at: string | null }>(db(), 'SELECT status, error, processed_at FROM lead_screenshots WHERE id = ?', screenshotId)
    expect(shot?.status).toBe('completed')
    expect(shot?.error).toBeNull()
    expect(shot?.processed_at).toBeTruthy()
    expect(await count("SELECT COUNT(*) AS n FROM leads WHERE primary_phone = '+254712345678' AND archived_at IS NULL")).toBe(1)
    expect(await count('SELECT COUNT(*) AS n FROM lead_screenshot_contacts WHERE screenshot_id = ?', screenshotId)).toBe(1)
    expect(await count("SELECT COUNT(*) AS n FROM jobs WHERE type = 'lead.screenshot.process' AND status = 'succeeded'")).toBe(1)

    const dashboard = await getAiDashboard(baseEnv(), db())
    expect(dashboard.global.pendingJobs).toBe(0)
    expect(dashboard.global.lastRecoveryAt).toBeTruthy()
    expect(dashboard.global.lastRecoveryDetail).toContain('gemini')
    expect(dashboard.providers.find((p) => p.provider === 'gemini')?.requestsProcessed).toBeGreaterThanOrEqual(1)
    expect(geminiCalls).toBeGreaterThanOrEqual(2) // extraction + verification (plus optional sales polish)

    // Running the queue again must not duplicate the lead or contact link.
    await drain()
    expect(await count("SELECT COUNT(*) AS n FROM leads WHERE primary_phone = '+254712345678' AND archived_at IS NULL")).toBe(1)
    expect(await count('SELECT COUNT(*) AS n FROM lead_screenshot_contacts WHERE screenshot_id = ?', screenshotId)).toBe(1)
  })
})

describe('TEST F: Groq has invalid credentials (simulated)', () => {
  it('blocks Groq after one rejection, does not retry it, and continues on Gemini once available', async () => {
    mode.gemini = 'daily'
    mode.groq = 'invalid'
    const failed = await runAiTask(baseEnv(), db(), task()).catch((caught) => caught)
    expect(isAiProvidersUnavailable(failed)).toBe(true)
    expect(geminiCalls).toBe(1)
    expect(groqCalls).toBe(1)
    const groq = await first<{ status: string; last_error: string | null }>(db(), "SELECT status, last_error FROM ai_providers WHERE provider = 'groq'")
    expect(groq?.status).toBe('invalid_credentials')
    expect(groq?.last_error ?? '').not.toContain('test-groq-key')

    const again = await runAiTask(baseEnv(), db(), task()).catch((caught) => caught)
    expect(isAiProvidersUnavailable(again)).toBe(true)
    expect(groqCalls).toBe(1) // invalid credentials are never retried automatically

    await run(db(), "UPDATE ai_providers SET status = 'available', status_reason = NULL, blocked_until = NULL, quota_reset_at = NULL WHERE provider = 'gemini'")
    mode.gemini = 'ok'
    const result = await runAiTask(baseEnv(), db(), task())
    expect(result.provider).toBe('gemini')
    expect(geminiCalls).toBe(2)
    expect(groqCalls).toBe(1)
    const dashboard = await getAiDashboard(baseEnv(), db())
    const groqDto = dashboard.providers.find((p) => p.provider === 'groq')
    expect(groqDto?.status).toBe('invalid_credentials')
    expect(groqDto?.available).toBe(false)
    expect(JSON.stringify(dashboard)).not.toContain('test-groq-key')
    expect(JSON.stringify(dashboard)).not.toContain('test-gemini-key')
  })
})

describe('TEST G: screenshot task interrupted during provider switching (simulated)', () => {
  it('keeps the first-pass extraction without duplicates when the verification pass hits both quotas', async () => {
    mode.gemini = 'verify_daily'
    mode.groq = 'daily'
    const { screenshotId } = await uploadScreenshot('interrupted.png')

    await tickOnce()
    // The first pass succeeded on Gemini; the second pass could not run. The
    // workflow keeps the first extraction and flags it for review.
    expect(geminiCalls).toBe(2) // extraction succeeded, then verification hit the simulated daily quota
    expect(groqCalls).toBe(1)
    const shot = await first<{ status: string; extraction_json: string; verification_json: string; error: string | null }>(db(), 'SELECT status, extraction_json, verification_json, error FROM lead_screenshots WHERE id = ?', screenshotId)
    expect(shot?.status).toBe('completed_with_warnings')
    expect(JSON.parse(shot!.extraction_json).businessName).toBe('Fixture Grill')
    const verification = JSON.parse(shot!.verification_json) as { passes: number; verificationCompleted: boolean; providersUsed: string[]; limitations: string[] }
    expect(verification.passes).toBe(1)
    expect(verification.verificationCompleted).toBe(false)
    expect(verification.providersUsed).toEqual(['gemini'])
    expect(verification.limitations.join(' ')).toContain('both AI providers reached their free capacity')
    expect(await count("SELECT COUNT(*) AS n FROM lead_screenshots WHERE id = ?", screenshotId)).toBe(1)
    expect(await count("SELECT COUNT(*) AS n FROM leads WHERE primary_phone = '+254712345678' AND archived_at IS NULL")).toBe(1)

    // Sales preparation may still run deterministically; draining must not
    // duplicate the contact, screenshot link or lead.
    await drain()
    expect(await count("SELECT COUNT(*) AS n FROM leads WHERE primary_phone = '+254712345678' AND archived_at IS NULL")).toBe(1)
    expect(await count("SELECT COUNT(*) AS n FROM lead_screenshots WHERE id = ?", screenshotId)).toBe(1)
  })
})

describe('TEST H: restart while tasks are queued', () => {
  it('keeps pending jobs, screenshot links and job inputs after a fresh app instance starts', async () => {
    mode.gemini = 'daily'
    mode.groq = 'daily'
    const { screenshotId, leadId } = await uploadScreenshot('restart.png')
    await tickOnce()
    const jobBefore = await first<{ id: string; payload: string; run_at: string; status: string }>(db(), "SELECT id, payload, run_at, status FROM jobs WHERE type = 'lead.screenshot.process'")
    expect(jobBefore?.status).toBe('queued')

    // "Restart": brand-new route objects and a brand-new worker call. Nothing
    // is kept in module memory; state comes only from D1.
    const restartedDashboard = await routesFor('owner').fetch(new Request(`${origin}/ai/dashboard`), baseEnv(), executionContext)
    expect(restartedDashboard.status).toBe(200)
    const restartedBody = (await restartedDashboard.json()) as { ok: true; data: Awaited<ReturnType<typeof getAiDashboard>> }
    expect(restartedBody.data.global.pendingJobs).toBe(1)
    expect(restartedBody.data.global.bothUnavailable).toBe(true)

    const restartedJobs = await routesFor('owner').fetch(new Request(`${origin}/jobs`), baseEnv(), executionContext)
    const jobsBody = (await restartedJobs.json()) as { ok: true; data: { jobs: { id: string; status: string; lastError: string | null }[] } }
    const pending = jobsBody.data.jobs.find((job) => job.id === jobBefore!.id)
    expect(pending?.status).toBe('queued')
    expect(pending?.lastError).toContain('BOTH AI PROVIDERS TEMPORARILY UNAVAILABLE')

    const shot = await first<{ id: string; lead_id: string; status: string; extraction_json: string }>(db(), 'SELECT id, lead_id, status, extraction_json FROM lead_screenshots WHERE id = ?', screenshotId)
    expect(shot?.status).toBe('queued')
    expect(shot?.lead_id).toBe(leadId)
    expect(shot?.extraction_json).toBe('{}')
    expect(await count('SELECT COUNT(*) AS n FROM lead_attachments WHERE lead_id = ?', leadId)).toBe(1)

    // The stored job still runs after restart once free capacity returns.
    await run(db(), "UPDATE ai_providers SET status = 'available', status_reason = NULL, blocked_until = NULL, quota_reset_at = NULL")
    mode = { gemini: 'ok', groq: 'ok' }
    await run(db(), "UPDATE jobs SET run_at = '2000-01-01T00:00:00.000Z'")
    await drain()
    expect((await first<{ status: string }>(db(), 'SELECT status FROM lead_screenshots WHERE id = ?', screenshotId))?.status).toBe('completed')
    expect(await count("SELECT COUNT(*) AS n FROM leads WHERE primary_phone = '+254712345678' AND archived_at IS NULL")).toBe(1)
  })
})

describe('Quota classification and zero-paid guards', () => {
  it('classifies a Groq token-per-minute 429 as temporary rate limit when Gemini is unavailable', async () => {
    // Use a fresh test env with only Groq confirmed, so no Gemini candidate exists.
    const env = { ...baseEnv(), GEMINI_FREE_TIER_CONFIRMED: 'false' }
    mode.groq = 'rate'
    const error = await runAiTask(env, db(), task()).catch((caught) => caught)
    expect(isAiProvidersUnavailable(error)).toBe(true)
    expect(groqCalls).toBe(1)
    const groq = await first<{ status: string; blocked_until: string | null; last_error: string | null }>(db(), "SELECT status, blocked_until, last_error FROM ai_providers WHERE provider = 'groq'")
    expect(groq?.status).toBe('rate_limited')
    expect(groq?.last_error ?? '').not.toMatch(/billing or credits/i)
    const blockedUntil = Date.parse(groq!.blocked_until ?? '')
    expect(blockedUntil).toBeGreaterThan(Date.now())
    expect(blockedUntil).toBeLessThan(Date.now() + 120_000)
    const gemini = await getAiDashboard(env, db()).then((d) => d.providers.find((p) => p.provider === 'gemini'))
    expect(gemini?.freeTierConfirmed).toBe(false)
  })

  it('blocks any provider whose free-tier status is not confirmed and sends no network request', async () => {
    const env = { ...baseEnv(), GEMINI_FREE_TIER_CONFIRMED: '', GROQ_FREE_TIER_CONFIRMED: '' }
    const error = await runAiTask(env, db(), task()).catch((caught) => caught)
    expect(isAiProvidersUnavailable(error)).toBe(true)
    expect(geminiCalls).toBe(0)
    expect(groqCalls).toBe(0)
    expect(fetchLog.some((entry) => entry.path === 'generate' || entry.path === 'chat')).toBe(false)
  })

  it('stops before the local free daily cap and never sends a billable request', async () => {
    // Force a tiny local cap by filling usage rows to the policy cap.
    const dayKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
    const earlier = new Date(Date.now() - 10 * 60_000).toISOString()
    const statements = Array.from({ length: 450 }, (_, i) =>
      db()
        .prepare("INSERT INTO ai_provider_usage (id, provider, model, task, day_key, status, request_sent, http_status, input_tokens, output_tokens, total_tokens, created_at) VALUES (?, 'gemini', 'gemini-3.1-flash-lite', 'generic', ?, 'success', 1, 200, 1, 1, 2, ?)")
        .bind(`seed-cap-${i}`, dayKey, earlier),
    )
    for (let i = 0; i < statements.length; i += 150) await db().batch(statements.slice(i, i + 150))
    const result = await runAiTask(baseEnv(), db(), task())
    expect(result.provider).toBe('groq') // Gemini was skipped locally, no request sent
    expect(geminiCalls).toBe(0)
    expect(groqCalls).toBe(1)
    const gemini = await first<{ status: string }>(db(), "SELECT status FROM ai_providers WHERE provider = 'gemini'")
    expect(gemini?.status).toBe('daily_quota_exhausted')
    expect(await count("SELECT COUNT(*) AS n FROM ai_provider_usage WHERE provider = 'gemini' AND request_sent = 0 AND status = 'blocked' AND error_kind = 'daily_quota_exhausted'")).toBe(1)
  })

  it('protects the AI dashboard behind admin auth and write permission on refresh', async () => {
    expect((await routesFor('anonymous').fetch(new Request(`${origin}/ai/dashboard`), baseEnv(), executionContext)).status).toBe(401)
    const viewerRead = await routesFor('viewer').fetch(new Request(`${origin}/ai/dashboard`), baseEnv(), executionContext)
    expect(viewerRead.status).toBe(200)
    const viewerRefresh = await routesFor('viewer').fetch(new Request(`${origin}/ai/refresh`, { method: 'POST', headers: { Origin: origin } }), baseEnv(), executionContext)
    expect(viewerRefresh.status).toBe(403)
    const ownerRefresh = await routesFor('owner').fetch(new Request(`${origin}/ai/refresh`, { method: 'POST', headers: { Origin: origin } }), baseEnv(), executionContext)
    expect(ownerRefresh.status).toBe(200)
    const refreshBody = (await ownerRefresh.json()) as { ok: true; data: { probes: { provider: string; ok: boolean }[]; dashboard: Awaited<ReturnType<typeof getAiDashboard>> } }
    expect(refreshBody.data.probes.map((probe) => probe.provider).sort()).toEqual(['gemini', 'groq'])
    expect(refreshBody.data.dashboard.global.paidApiSpendingMicros).toBe(0)
    // Refresh only uses the free model-list metadata endpoint.
    expect(fetchLog.filter((entry) => entry.path === 'generate' || entry.path === 'chat')).toHaveLength(0)
    const models = await all<{ model: string }>(db(), "SELECT model FROM ai_providers WHERE provider = 'gemini'")
    expect(models[0]?.model).toBe('gemini-3.1-flash-lite')
  })
})
