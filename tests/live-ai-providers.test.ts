import { readFileSync } from 'node:fs'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runMigrations } from '../src/server/db/migrator'
import { run } from '../src/server/db/client'
import { runAiTask, getAiDashboard } from '../src/server/ai'
import { extractScreenshotWithVision } from '../src/server/intelligence/screenshot-extraction'
import { createTestEnv, type TestEnv } from './helpers'

// REAL API integration tests. Opt-in only: RUN_LIVE_AI_TESTS=1 and real
// GOOGLE_GEMINI_KEY / GROQ_API_KEY values in the process environment.
// These tests make a small number of free-tier requests against the real
// providers. They never enable billing, buy credits or call paid models.
//
// Run with:
//   RUN_LIVE_AI_TESTS=1 npx vitest run tests/live-ai-providers.test.ts
//
// The screenshot is the repository's own demo-preview.png (a synthetic
// storefront preview); no customer screenshot is sent.

const enabled = process.env.RUN_LIVE_AI_TESTS === '1'
const hasGemini = Boolean((process.env.GOOGLE_GEMINI_KEY ?? '').trim())
const hasGroq = Boolean((process.env.GROQ_API_KEY ?? '').trim())

let context: TestEnv
const fixturePath = 'demo-preview.png'

const realFetch = globalThis.fetch
beforeAll(async () => {
  if (!enabled) return
  context = await createTestEnv({
    GOOGLE_GEMINI_KEY: process.env.GOOGLE_GEMINI_KEY ?? '',
    GROQ_API_KEY: process.env.GROQ_API_KEY ?? '',
    GEMINI_FREE_TIER_CONFIRMED: 'true',
    GROQ_FREE_TIER_CONFIRMED: 'true',
    OPENAI_API_KEY: '',
    FILES: undefined,
  })
  globalThis.fetch = realFetch
  await runMigrations(context.env.DB!)
})

afterAll(async () => {
  if (context) await context.dispose()
})

const db = () => context.env.DB!
const liveEnv = () => ({ ...context.env })

describe.skipIf(!enabled)('Prompt 23B live free-tier integration tests', () => {
  it('TEST I (real): Gemini screenshot analysis works through the central router', async () => {
    if (!hasGemini) {
      console.log('LIVE TEST I skipped: GOOGLE_GEMINI_KEY is not present in the process environment.')
      return
    }
    const started = Date.now()
    const bytes = readFileSync(fixturePath)
    const first = await extractScreenshotWithVision(liveEnv(), db(), {
      imageBase64: bytes.toString('base64'),
      contentType: 'image/png',
      filename: 'live-gemini-fixture.png',
      source: 'other',
      sourceUrl: null,
    })
    console.log('LIVE TEST I extraction duration ms:', Date.now() - started)
    expect(first.verification.passes).toBeGreaterThanOrEqual(1)
    expect(first.verification.providersUsed).toContain('gemini')
    const text = JSON.stringify(first.extraction)
    expect(text).toMatch(/Sunset|Shawarma|PREVIEW|Menu/i)
    const dashboard = await getAiDashboard(liveEnv(), db())
    const gemini = dashboard.providers.find((p) => p.provider === 'gemini')
    expect(gemini?.requestsProcessed).toBeGreaterThanOrEqual(1)
    expect(gemini?.model).toBe('gemini-3.1-flash-lite')
    expect(dashboard.global.paidApiSpendingMicros).toBe(0)
    console.log('LIVE TEST I passed:', {
      provider: gemini?.model,
      verification: { passes: first.verification.passes, providersUsed: first.verification.providersUsed, completed: first.verification.verificationCompleted },
      businessName: first.extraction.businessName,
      products: first.extraction.products.length,
      contacts: first.extraction.contacts.length,
    })
  }, 120_000)

  it('TEST J (real): Groq vision screenshot analysis works within its free capacity', async () => {
    if (!hasGroq) {
      console.log('LIVE TEST J skipped: GROQ_API_KEY is not present in the process environment.')
      return
    }
    // Disable Gemini for this live request so the router uses Groq as the
    // automatic alternative; this also proves the Groq screenshot path.
    const bytes = readFileSync(fixturePath)
    const result = await runAiTask({ ...liveEnv(), GEMINI_FREE_TIER_CONFIRMED: 'false' }, db(), {
      task: 'screenshot_extract',
      system: 'Read the business screenshot and return only the requested JSON. Only report text visible in the image; do not guess.',
      prompt: 'Read the visible text in this business screenshot. Return JSON with businessName, phone and ocrText. The image is a synthetic test card.',
      images: [{ mimeType: 'image/png', base64: bytes.toString('base64') }],
      jsonSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['businessName', 'phone', 'ocrText'],
        properties: { businessName: { type: 'string' }, phone: { type: 'string' }, ocrText: { type: 'string' } },
      },
      schemaName: 'forkfast_live_groq_screenshot',
      maxOutputTokens: 1200,
      temperature: 0,
    })
    expect(result.provider).toBe('groq')
    expect(result.model).toBe('qwen/qwen3.8-27b')
    const parsed = result.json as { businessName?: string; phone?: string; ocrText?: string } | null
    expect(parsed).toBeTruthy()
    const text = JSON.stringify(parsed)
    expect(text).toMatch(/Sunset|Shawarma|PREVIEW|Menu/i)
    const dashboard = await getAiDashboard(liveEnv(), db())
    const groq = dashboard.providers.find((p) => p.provider === 'groq')
    expect(groq?.status).toBe('available')
    expect(groq?.requestsProcessed).toBeGreaterThanOrEqual(1)
    expect(groq?.lastSuccessAt).toBeTruthy()
    expect(dashboard.global.paidApiSpendingMicros).toBe(0)
    console.log('LIVE TEST J passed:', {
      provider: result.provider,
      model: result.model,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      parsed,
      groqRequestsToday: groq?.quota.requestsToday,
      groqDailyCap: groq?.quota.dailyRequestCap,
    })
  })

  it('records that no paid credits or billing were touched', async () => {
    if (!enabled) return
    const usage = await db().prepare("SELECT provider, model, status, request_sent FROM ai_provider_usage WHERE model LIKE '%pro%'").all()
    expect(usage.results ?? []).toHaveLength(0)
    await run(db(), "UPDATE ai_providers SET status = status WHERE provider IN ('gemini', 'groq')")
  })
})
