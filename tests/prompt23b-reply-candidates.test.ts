import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createTestEnv, type TestEnv } from './helpers'
import { runMigrations } from '../src/server/db/migrator'
import { run } from '../src/server/db/client'
import { generateReplyCandidates, generateReplyCandidatesWithAi } from '../src/server/whatsapp/service'
import { generateEmailReplyCandidatesWithAi, suggestReply } from '../src/server/email/service'

let context: TestEnv
const realFetch = globalThis.fetch

function stubFetch(candidateJson: unknown) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const url = new URL(raw)
    if (url.hostname === 'generativelanguage.googleapis.com' && url.pathname === '/v1beta/models') {
      return new Response(JSON.stringify({ models: [{ name: 'models/gemini-3.1-flash-lite', supportedGenerationMethods: ['generateContent'] }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.hostname === 'generativelanguage.googleapis.com' && url.pathname.endsWith(':generateContent')) {
      return new Response(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(candidateJson) }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10, totalTokenCount: 20 }, modelVersion: 'gemini-3.1-flash-lite' }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.hostname === 'api.groq.com' && url.pathname === '/openai/v1/models') {
      return new Response(JSON.stringify({ data: [{ id: 'qwen/qwen3.8-27b' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.hostname === 'api.groq.com' && url.pathname === '/openai/v1/chat/completions') {
      return new Response(JSON.stringify({ id: 'g', model: 'qwen/qwen3.8-27b', choices: [{ message: { role: 'assistant', content: JSON.stringify(candidateJson) }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }), { status: 200, headers: { 'content-type': 'application/json', 'x-ratelimit-limit-requests': '100', 'x-ratelimit-limit-tokens': '8000', 'x-ratelimit-remaining-requests': '99', 'x-ratelimit-remaining-tokens': '7900' } })
    }
    return new Response('not found', { status: 404 })
  }) as typeof fetch
}

beforeAll(async () => {
  context = await createTestEnv()
  await runMigrations(context.env.DB!)
})

afterAll(async () => {
  globalThis.fetch = realFetch
  await context.dispose()
})

beforeEach(async () => {
  await run(context.env.DB!, 'DELETE FROM ai_provider_usage')
  await run(context.env.DB!, "UPDATE ai_providers SET status = 'available', status_reason = NULL, blocked_until = NULL, quota_reset_at = NULL, last_error = NULL, last_error_at = NULL, models_json = '[]', last_model_refresh_at = NULL, consecutive_failures = 0")
})

const env = () => ({ ...context.env, GOOGLE_GEMINI_KEY: 'test-gemini-key', GROQ_API_KEY: 'test-groq-key', GEMINI_FREE_TIER_CONFIRMED: 'true', GROQ_FREE_TIER_CONFIRMED: 'true' })

describe('WhatsApp reply candidates', () => {
  it('successful AI candidate generation', async () => {
    const cand = { candidates: ['Hi there, here is your preview: https://x', 'Take a look: https://x', 'Concept: https://x'], selectedIndex: 1, reasoning: 'routine', risk: 'low' }
    stubFetch(cand)
    const result = await generateReplyCandidatesWithAi(env(), context.env.DB!, { inboundText: 'how much?', history: [], leadName: 'Shop', category: 'restaurant', previewUrl: 'https://x', stage: 'asking_price', classification: 'pricing' })
    expect(result.aiUsed).toBe(true)
    expect(result.candidates).toHaveLength(3)
    expect(result.selectedIndex).toBe(1)
  })

  it('multiple candidate generation (deterministic)', () => {
    const result = generateReplyCandidates({ inboundText: 'price?', history: [], leadName: 'Shop', category: 'restaurant', previewUrl: 'https://x', stage: 'asking_price', classification: 'pricing' })
    expect(result.candidates.length).toBeGreaterThanOrEqual(3)
    expect(result.candidates.length).toBeLessThanOrEqual(4)
  })

  it('deterministic fallback when Gemini fails', async () => {
    globalThis.fetch = (async () => new Response('boom', { status: 500 })) as typeof fetch
    const result = await generateReplyCandidatesWithAi(env(), context.env.DB!, { inboundText: 'hello', history: [], leadName: 'Shop', category: 'restaurant', previewUrl: 'https://x', stage: 'greet', classification: 'unclear' })
    expect(result.fallbackUsed).toBe(true)
    expect(result.aiUsed).toBe(false)
    expect(result.candidates.length).toBeGreaterThanOrEqual(3)
  })

  it('both providers unavailable', async () => {
    const e = { ...env(), GEMINI_FREE_TIER_CONFIRMED: '', GROQ_FREE_TIER_CONFIRMED: '' }
    const result = await generateReplyCandidatesWithAi(e, context.env.DB!, { inboundText: 'hello', history: [], leadName: 'Shop', category: 'restaurant', previewUrl: 'https://x', stage: 'greet', classification: 'unclear' })
    expect(result.fallbackUsed).toBe(true)
  })

  it('uncertain customer question escalates', () => {
    const result = generateReplyCandidates({ inboundText: 'maybe later', history: [], leadName: 'Shop', category: 'restaurant', previewUrl: 'https://x', stage: 'greet', classification: 'unclear' })
    expect(result.risk).toBe('high')
  })

  it('complaint escalation', () => {
    const result = generateReplyCandidates({ inboundText: 'I want a refund, terrible service', history: [], leadName: 'Shop', category: 'restaurant', previewUrl: 'https://x', stage: 'greet', classification: 'unclear' })
    expect(result.risk).toBe('high')
  })

  it('opt-out enforcement is handled by processInbound (smoke)', () => {
    // generateReplyCandidates still produces candidates; risk may be low but opt-out handled upstream
    const result = generateReplyCandidates({ inboundText: 'STOP', history: [], leadName: 'Shop', category: 'restaurant', previewUrl: 'https://x', stage: 'greet', classification: 'opt_out' })
    expect(result.candidates.length).toBeGreaterThanOrEqual(3)
  })

  it('no invented business information (deterministic uses preview only)', () => {
    const result = generateReplyCandidates({ inboundText: 'price?', history: [], leadName: 'Shop', category: 'restaurant', previewUrl: 'https://x', stage: 'asking_price', classification: 'pricing' })
    // candidates reference preview url, no prices
    expect(result.candidates.every((c) => !/KES \d/.test(c))).toBe(true)
  })
})

describe('Email reply candidates', () => {
  it('successful AI candidate generation', async () => {
    const cand = { candidates: ['Thanks for asking.', 'Happy to share details.', 'Here is more info.'], selectedIndex: 0, reasoning: 'routine', risk: 'low' }
    stubFetch(cand)
    const result = await generateEmailReplyCandidatesWithAi(env(), context.env.DB!, { inboundText: 'pricing?', businessName: 'Shop', classification: 'pricing' })
    expect(result.aiUsed).toBe(true)
    expect(result.candidates.length).toBe(3)
  })

  it('deterministic fallback when Groq fails (both fail)', async () => {
    globalThis.fetch = (async () => new Response('boom', { status: 500 })) as typeof fetch
    const result = await generateEmailReplyCandidatesWithAi(env(), context.env.DB!, { inboundText: 'pricing?', businessName: 'Shop', classification: 'pricing' })
    expect(result.fallbackUsed).toBe(true)
  })

  it('suggestReply deterministic', () => {
    expect(suggestReply({ classification: 'pricing', businessName: 'Shop' })).toContain('Shop')
  })

  it('complaint escalation sets high risk via AI override', async () => {
    const cand = { candidates: ['Sorry to hear.'], selectedIndex: 0, reasoning: 'complaint', risk: 'low' }
    stubFetch(cand)
    const result = await generateEmailReplyCandidatesWithAi(env(), context.env.DB!, { inboundText: 'I want a refund, terrible service', businessName: 'Shop', classification: 'unclear' })
    // risk overridden to high by keyword
    expect(result.risk).toBe('high')
  })
})
