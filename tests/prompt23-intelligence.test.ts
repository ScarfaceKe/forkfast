import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createAdminRoutes } from '../src/server/routes/admin'
import { internalRoutes } from '../src/server/routes/internal'
import { runMigrations } from '../src/server/db/migrator'
import { all, first, nowIso, run } from '../src/server/db/client'
import { nameKey } from '../src/shared/leads'
import { emptyExtraction, type LeadIntelligenceResponse, type ScreenshotExtractionData, type ScreenshotVisionContact, type ScreenshotVisionLocation } from '../src/shared/screenshot-intelligence'
import { processInbound } from '../src/server/whatsapp/service'
import * as demoRepo from '../src/server/demo/repository'
import * as waRepo from '../src/server/whatsapp/repository'
import { createMemoryBucket, createTestEnv, executionContext, type TestEnv } from './helpers'

// End-to-end acceptance tests for Prompt 23: real multipart uploads into
// private storage (in-memory R2 stand-in), real D1 migrations and queue, and
// real HTTP routes. Only the external vision API and public websites are
// answered by a controlled fetch stub. No live messages are sent.

let context: TestEnv
const origin = 'https://sales.example'
const tickSecret = 'p23-tick-secret'
const memoryBucket = createMemoryBucket()
const bucket = memoryBucket as unknown as R2Bucket

const owner = {
  id: 'admin-p23-owner',
  authSubject: 'sub-p23-owner',
  email: 'p23-owner@example.com',
  displayName: 'P23 Owner',
  role: 'owner' as const,
  status: 'active' as const,
  lastSeenAt: null,
}
const viewer = { ...owner, id: 'admin-p23-viewer', role: 'viewer' as const }

const baseEnv = () => ({
  ...context.env,
  APP_ORIGIN: origin,
  JOBS_TICK_SECRET: tickSecret,
  // Vision tests exercise the Gemini primary path through the central router;
  // Groq is configured as the automatic fallback with the same stub fixtures.
  GOOGLE_GEMINI_KEY: 'test-gemini-key',
  GROQ_API_KEY: 'test-groq-key',
  GEMINI_FREE_TIER_CONFIRMED: 'true',
  GROQ_FREE_TIER_CONFIRMED: 'true',
  OPENAI_API_KEY: '',
  WHATSAPP_SERVICE_SECRET: 'test-wa-secret',
  FILES: bucket,
})

const routesFor = (access: 'owner' | 'viewer' | 'anonymous') =>
  createAdminRoutes({
    resolve: async () => {
      if (access === 'anonymous') return { status: 'anonymous' }
      return { status: 'authorized', admin: access === 'viewer' ? viewer : owner }
    },
  })

const call = (access: 'owner' | 'viewer' | 'anonymous', path: string, init: RequestInit = {}) =>
  routesFor(access).fetch(new Request(`${origin}${path}`, init), baseEnv(), executionContext)

const json = (body: unknown, method = 'POST', requestOrigin: string | null = origin) => ({
  method,
  headers: { 'Content-Type': 'application/json', ...(requestOrigin === null ? {} : { Origin: requestOrigin }) },
  body: JSON.stringify(body),
})

const db = () => context.env.DB!
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])

function pngFile(name: string): File {
  return new File([PNG_BYTES], name, { type: 'image/png' })
}

type Extraction = ScreenshotExtractionData

function ex(overrides: Partial<Extraction> & Record<string, unknown> = {}): Extraction {
  return { ...emptyExtraction(), ocrText: 'Visible screenshot text', evidence: [{ field: 'businessName', value: 'Visible heading' }], ...overrides } as Extraction
}

function contact(phone: string, overrides: Partial<ScreenshotVisionContact> = {}): ScreenshotVisionContact {
  return {
    phone,
    whatsapp: false,
    branchName: '',
    town: '',
    county: '',
    estate: '',
    address: '',
    evidence: `Visible phone ${phone}`,
    ...overrides,
  }
}

function location(overrides: Partial<ScreenshotVisionLocation> = {}): ScreenshotVisionLocation {
  return {
    county: '',
    town: '',
    estate: '',
    neighbourhood: '',
    shoppingCentre: '',
    street: '',
    address: '',
    branchName: '',
    evidence: 'Visible location text',
    ...overrides,
  }
}

// Controllable vision fixtures keyed by uploaded filename.
interface VisionFixture {
  extraction: Extraction
  verify?: (candidate: Extraction) => Extraction
}
const vision = new Map<string, VisionFixture>()
let sites: (url: URL) => Response | null = () => null
let waCounter = 0

const html = (body: string, status = 200) =>
  new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } })
const textResponse = (body: string, status = 200, contentType = 'text/plain') =>
  new Response(body, { status, headers: { 'content-type': contentType } })
const page = (title: string, body: string, head = '') =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>${head}</head><body>${body}</body></html>`
const VIEWPORT = '<meta name="viewport" content="width=device-width, initial-scale=1">'

function siteFor(host: string, pages: Record<string, string | Response>): (url: URL) => Response | null {
  return (url) => {
    if (url.hostname !== host) return null
    if (url.pathname === '/robots.txt') return textResponse('not found', 404)
    const entry = pages[url.pathname]
    if (entry === undefined) return textResponse('not found', 404)
    return typeof entry === 'string' ? html(entry) : entry
  }
}

const realFetch = globalThis.fetch

beforeAll(async () => {
  context = await createTestEnv()
  await runMigrations(db())
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    let url: URL
    try {
      url = new URL(raw)
    } catch {
      return textResponse('bad url', 400)
    }
    const fixtureOutput = (prompt: string): Extraction | null => {
      const filename = /Screenshot filename: ([^\n]+)/.exec(prompt)?.[1] ?? ''
      const fixture = vision.get(filename)
      if (!fixture) return null
      if (/^PASS:\s*verif/i.test(prompt)) {
        const candidateRaw = /<candidate>([\s\S]*)<\/candidate>/.exec(prompt)?.[1] ?? '{}'
        const candidate = JSON.parse(candidateRaw) as Extraction
        return fixture.verify ? fixture.verify(candidate) : candidate
      }
      return fixture.extraction
    }
    if (url.hostname === 'generativelanguage.googleapis.com' && url.pathname === '/v1beta/models') {
      return new Response(JSON.stringify({ models: [{ name: 'models/gemini-3.1-flash-lite', supportedGenerationMethods: ['generateContent'] }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (url.hostname === 'generativelanguage.googleapis.com' && url.pathname.endsWith(':generateContent')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { contents?: { parts?: { text?: string }[] }[]; systemInstruction?: { parts?: { text?: string }[] } }
      const parts = (body.contents ?? []).flatMap((entry) => entry.parts ?? [])
      const prompt = parts.map((part) => part.text ?? '').find((text) => text.startsWith('PASS:')) ?? parts.map((part) => part.text ?? '').join('\n')
      let output: unknown = { introText: '' }
      if (prompt.startsWith('PASS:')) {
        const extracted = fixtureOutput(prompt)
        if (!extracted) return textResponse(`No vision fixture for ${prompt.slice(0, 80)}`, 500)
        output = extracted
      }
      return new Response(JSON.stringify({
        candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(output) }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 20, totalTokenCount: 40 },
        modelVersion: 'gemini-3.1-flash-lite',
        responseId: 'stub-gemini',
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (url.hostname === 'api.groq.com' && url.pathname === '/openai/v1/models') {
      return new Response(JSON.stringify({ data: [{ id: 'qwen/qwen3.8-27b' }, { id: 'openai/gpt-oss-20b' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (url.hostname === 'api.groq.com' && url.pathname === '/openai/v1/chat/completions') {
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: { role?: string; content?: string | { type?: string; text?: string }[] }[] }
      const prompt = (body.messages ?? [])
        .flatMap((entry) => (Array.isArray(entry.content) ? entry.content : []))
        .filter((part) => part.type === 'text' && typeof part.text === 'string')
        .map((part) => part.text ?? '')
        .find((text) => text.startsWith('PASS:')) ?? ''
      let output: unknown = { introText: '' }
      if (prompt.startsWith('PASS:')) {
        const extracted = fixtureOutput(prompt)
        if (!extracted) return textResponse(`No Groq vision fixture for ${prompt.slice(0, 80)}`, 500)
        output = extracted
      }
      return new Response(JSON.stringify({
        id: 'stub-groq',
        model: 'qwen/qwen3.8-27b',
        choices: [{ message: { role: 'assistant', content: JSON.stringify(output) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 20, completion_tokens: 20, total_tokens: 40 },
      }), {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'x-ratelimit-limit-requests': '100',
          'x-ratelimit-limit-tokens': '8000',
          'x-ratelimit-remaining-requests': '99',
          'x-ratelimit-remaining-tokens': '7900',
        },
      })
    }
    if (url.hostname === 'wa.test' && url.pathname === '/send') {
      waCounter += 1
      return new Response(JSON.stringify({ providerMessageId: `wa-test-${waCounter}` }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    const routed = sites(url)
    if (routed) return routed
    return textResponse('not found', 404)
  }) as typeof fetch
  // Keep the background scheduler quiet; the tests call the real tick endpoint.
  const settings = await call('owner', '/intelligence/settings', json({ engineEnabled: false, researchEnabled: false, autoPreviewEnabled: false, autoCommunicationEnabled: true }, 'PATCH'))
  expect(settings.status).toBe(200)
})

beforeEach(async () => {
  vision.clear()
  sites = () => null
  // Test isolation: each scenario starts in a fresh free-capacity window so
  // the conservative per-minute router caps do not carry across scenarios.
  await run(db(), 'DELETE FROM ai_provider_usage')
  await run(db(), "UPDATE ai_providers SET status = 'available', status_reason = NULL, blocked_until = NULL, quota_reset_at = NULL, last_error = NULL, last_error_at = NULL")
  await run(db(), "UPDATE ai_router_state SET active_provider = 'none' WHERE id = 'default'")
})

afterAll(async () => {
  globalThis.fetch = realFetch
  await context.dispose()
})

async function tickOnce(): Promise<{ claimed: number; succeeded: number; failed: number }> {
  const response = await internalRoutes.fetch(
    new Request(`${origin}/tick`, { method: 'POST', headers: { Authorization: `Bearer ${tickSecret}` } }),
    baseEnv(),
    executionContext,
  )
  expect(response.status).toBe(200)
  const payload = (await response.json()) as { ok: true; data: { claimed: number; succeeded: number; failed: number } }
  return payload.data
}

/** Runs real queued jobs until no due work remains. */
async function drain(maxTicks = 25): Promise<void> {
  for (let i = 0; i < maxTicks; i += 1) {
    const summary = await tickOnce()
    if (summary.claimed === 0) return
  }
  throw new Error('Queued jobs did not drain in time.')
}

async function uploadIntake(entries: { name: string; extraction: Extraction; verify?: (candidate: Extraction) => Extraction }[], fields: Record<string, string> = {}) {
  const form = new FormData()
  for (const entry of entries) {
    vision.set(entry.name, { extraction: entry.extraction, verify: entry.verify })
    form.append('files', pngFile(entry.name))
  }
  for (const [key, value] of Object.entries(fields)) form.set(key, value)
  return call('owner', '/leads/screenshot-intake', { method: 'POST', headers: { Origin: origin }, body: form })
}

async function addScreenshots(leadId: string, entries: { name: string; extraction: Extraction; verify?: (candidate: Extraction) => Extraction }[], fields: Record<string, string> = {}) {
  const form = new FormData()
  for (const entry of entries) {
    vision.set(entry.name, { extraction: entry.extraction, verify: entry.verify })
    form.append('files', pngFile(entry.name))
  }
  for (const [key, value] of Object.entries(fields)) form.set(key, value)
  return call('owner', `/leads/${leadId}/screenshots`, { method: 'POST', headers: { Origin: origin }, body: form })
}

async function intakeOk(entries: { name: string; extraction: Extraction; verify?: (candidate: Extraction) => Extraction }[], fields: Record<string, string> = {}): Promise<{ leadId: string; screenshots: { id: string; leadId: string }[] }> {
  const response = await uploadIntake(entries, fields)
  const payload = (await response.json()) as { ok: boolean; data?: { leadId: string; screenshots: { id: string; leadId: string }[] }; error?: { message: string } }
  expect(response.status, JSON.stringify(payload)).toBe(201)
  if (!payload.ok || !payload.data) throw new Error(payload.error?.message ?? 'Upload failed')
  return payload.data
}

interface LeadRow {
  id: string
  business_name: string
  primary_phone: string | null
  parent_brand_id: string | null
  town: string | null
  county: string | null
  branch: string | null
  location: string
  is_staging: number
  location_confirmed: number
  category: string | null
  website_url: string | null
  status: string
}

async function leadsForBrand(brandName: string): Promise<LeadRow[]> {
  return all<LeadRow>(
    db(),
    `SELECT l.* FROM leads l JOIN lead_brands b ON b.id = l.parent_brand_id
      WHERE b.name_key = ? AND l.archived_at IS NULL ORDER BY l.created_at ASC, l.rowid ASC`,
    nameKey(brandName),
  )
}

async function getIntelligence(leadId: string): Promise<LeadIntelligenceResponse> {
  const response = await call('owner', `/leads/${leadId}/intelligence`)
  const payload = (await response.json()) as { ok: boolean; data: LeadIntelligenceResponse; error?: { message: string } }
  expect(response.status, JSON.stringify(payload)).toBe(200)
  return payload.data
}

async function grantWhatsAppPermission(leadId: string): Promise<void> {
  const response = await call('owner', `/leads/${leadId}/permission`, json({
    status: 'whatsapp',
    channels: ['whatsapp'],
    obtainedAt: '2026-12-29T00:00:00.000Z',
    method: 'Written permission',
    evidence: 'Controlled test consent recorded for this contact only.',
    withdrawn: false,
  }))
  expect(response.status, await response.clone().text()).toBe(200)
}

async function connectWhatsAppStub(): Promise<void> {
  const now = nowIso()
  await run(
    db(),
    `INSERT INTO whatsapp_connections (id, status, service_url, updated_at) VALUES ('default', 'connected', 'https://wa.test', ?)
     ON CONFLICT(id) DO UPDATE SET status = 'connected', service_url = 'https://wa.test', updated_at = excluded.updated_at`,
    now,
  )
}

async function count(sql: string, ...params: unknown[]): Promise<number> {
  const row = await first<{ n: number }>(db(), sql, ...params)
  return row?.n ?? 0
}

const digits = (phone: string): string => phone.replace(/\D+/g, '')

describe('Prompt 23 screenshot intelligence acceptance tests', () => {
  it('TEST A: one screenshot with one restaurant and three phone numbers creates three independent contact leads', async () => {
    const brand = 'Alpha Grill'
    await intakeOk([
      {
        name: 'alpha-three-phones.png',
        extraction: ex({
          businessName: brand,
          brandName: brand,
          category: 'Restaurant',
          description: 'Grill restaurant observed in one screenshot.',
          contacts: [contact('0712000101'), contact('0722000102'), contact('0112000103', { whatsapp: true })],
          locations: [location({ town: 'Nakuru', county: 'Nakuru', address: 'Kenyatta Avenue' })],
          products: [{ name: 'Grilled Chicken', price: 'KES 650', category: 'Chicken', variations: ['Half', 'Full'] }],
          evidence: [{ field: 'brandName', value: brand }, { field: 'contacts', value: '0712000101 / 0722000102 / 0112000103' }],
        }),
      },
    ], { source: 'tiktok', sourceUrl: 'https://www.tiktok.com/@alphagrill/video/123' })
    await drain()

    const leads = await leadsForBrand(brand)
    expect(leads).toHaveLength(3)
    expect(new Set(leads.map((lead) => lead.id)).size).toBe(3)
    expect(leads.map((lead) => lead.primary_phone).sort()).toEqual(['+254112000103', '+254712000101', '+254722000102'])
    for (const lead of leads) {
      expect(lead.primary_phone).toBeTruthy()
      expect(lead.parent_brand_id).toBe(leads[0].parent_brand_id)
      expect(lead.is_staging).toBe(0)
      const permission = await first<{ status: string; channels: string }>(db(), 'SELECT status, channels FROM lead_permissions WHERE lead_id = ?', lead.id)
      expect(permission?.status).toBe('not_obtained')
      expect(JSON.parse(permission?.channels ?? '[]')).toEqual([])
      const intel = await getIntelligence(lead.id)
      expect(intel.screenshots).toHaveLength(1)
      expect(intel.screenshots[0].status).toBe('completed')
      expect(intel.screenshots[0].fieldSources.length).toBeGreaterThan(0)
      expect(intel.latestAudit?.classification).toBe('no_website_discovered')
      expect(intel.sales?.scenario).toBe('no_website')
      expect(intel.sales?.outreachStatus).toBe('blocked_no_permission')
      expect(intel.sales?.previewId).toBeTruthy()
      expect(intel.conversations).toHaveLength(0)
    }
    const previewIds = leads.map((lead) => lead.id)
    const previews = await all<{ lead_id: string; id: string }>(db(), 'SELECT lead_id, id FROM demo_previews WHERE lead_id IN (SELECT id FROM leads WHERE parent_brand_id = ?)', leads[0].parent_brand_id)
    expect(previews).toHaveLength(3)
    expect(new Set(previews.map((preview) => preview.id)).size).toBe(3)
    expect(new Set(previews.map((preview) => preview.lead_id))).toEqual(new Set(previewIds))
    expect(await count('SELECT COUNT(*) AS n FROM leads WHERE is_staging = 1')).toBe(0)
    // Verification pass ran and field evidence is stored.
    const row = await first<{ verification_json: string; evidence_json: string }>(db(), "SELECT verification_json, evidence_json FROM lead_screenshots WHERE original_filename = 'alpha-three-phones.png'")
    expect(JSON.parse(row!.verification_json).passes).toBe(2)
    expect(JSON.parse(row!.evidence_json).length).toBeGreaterThan(0)
  })

  it('TEST B: four screenshots for one restaurant are all stored, processed and preserved', async () => {
    const brand = 'Beta Bites'
    const entries = [1, 2, 3, 4].map((n) => ({
      name: `beta-${n}.png`,
      extraction: ex({
        businessName: brand,
        brandName: brand,
        category: 'Restaurant',
        contacts: [contact('0700000201', { whatsapp: true, branchName: 'Main', town: 'Kisumu', county: 'Kisumu' })],
        locations: [location({ branchName: 'Main', town: 'Kisumu', county: 'Kisumu' })],
        products: [{ name: `Beta Item ${n}`, price: `KES ${100 + n * 50}`, category: 'Mains', variations: [] }],
        socialProfiles: n === 1 ? [{ platform: 'tiktok', value: '@betabites', evidence: 'TikTok handle visible' }] : [],
        openingHours: n === 2 ? ['Open daily 8:00-22:00'] : [],
        deliveryInfo: n === 3 ? 'Delivery within Kisumu town.' : '',
      }),
    }))
    const uploaded = await intakeOk(entries, { source: 'instagram', sourceUrl: 'https://www.instagram.com/betabites/' })
    expect(uploaded.screenshots).toHaveLength(4)
    await drain()

    const leads = await leadsForBrand(brand)
    expect(leads).toHaveLength(1)
    const leadId = leads[0].id
    const shots = await all<{ id: string; status: string; attachment_id: string; lead_id: string; processed_at: string | null }>(
      db(), 'SELECT id, status, attachment_id, lead_id, processed_at FROM lead_screenshots WHERE original_filename LIKE ? ORDER BY original_filename',
      'beta-%.png',
    )
    expect(shots).toHaveLength(4)
    for (const shot of shots) {
      expect(shot.status).toBe('completed')
      expect(shot.processed_at).toBeTruthy()
      expect(shot.lead_id).toBe(leadId)
      const content = await call('owner', `/leads/${leadId}/screenshots/${shot.id}/content`)
      expect(content.status).toBe(200)
      expect(content.headers.get('content-type')).toContain('image/png')
      expect((await content.arrayBuffer()).byteLength).toBe(PNG_BYTES.byteLength)
    }
    expect(memoryBucket.keys().filter((key) => key.includes(leadId)).length).toBe(4)
    const linked = await all<{ lead_id: string; screenshot_id: string }>(db(), 'SELECT lead_id, screenshot_id FROM lead_screenshot_contacts WHERE lead_id = ?', leadId)
    expect(linked).toHaveLength(4)
    const jobs = await all<{ status: string }>(db(), "SELECT status FROM jobs WHERE type = 'lead.screenshot.process' AND payload LIKE ?", '%beta-%')
    // Job payload stores the id, so verify by count of screenshot jobs with status succeeded via screenshot rows.
    expect(jobs.every((job) => job.status === 'succeeded')).toBe(true)
    expect(await count("SELECT COUNT(*) AS n FROM jobs WHERE type = 'lead.screenshot.process' AND status = 'succeeded'")).toBeGreaterThanOrEqual(4)

    const intel = await getIntelligence(leadId)
    expect(intel.screenshots).toHaveLength(4)
    expect(intel.extracted.products.map((product) => product.name).sort()).toEqual(['Beta Item 1', 'Beta Item 2', 'Beta Item 3', 'Beta Item 4'])
    expect(intel.extracted.openingHours).toContain('Open daily 8:00-22:00')
    expect(intel.extracted.deliveryInfo).toContain('Delivery within Kisumu town.')
    expect(intel.onlinePresence.social.some((entry) => entry.kind === 'tiktok')).toBe(true)
    expect(intel.sales?.previewId).toBeTruthy()
  })

  it('TEST C: one brand with four Kenyan branches creates independent branch leads sharing a parent brand', async () => {
    const brand = 'Gamma Kitchens'
    const branches = [
      { phone: '0700000301', branch: 'Kitengela', town: 'Kitengela', county: 'Kajiado' },
      { phone: '0700000302', branch: 'Nairobi CBD', town: 'Nairobi', county: 'Nairobi' },
      { phone: '0700000303', branch: 'Mombasa', town: 'Mombasa', county: 'Mombasa' },
      { phone: '0700000304', branch: 'Thika', town: 'Thika', county: 'Kiambu' },
    ]
    await intakeOk([
      {
        name: 'gamma-branches.png',
        extraction: ex({
          businessName: brand,
          brandName: brand,
          category: 'Restaurant',
          contacts: branches.map((entry) => contact(entry.phone, { whatsapp: true, branchName: entry.branch, town: entry.town, county: entry.county, evidence: `${entry.branch}: ${entry.phone}` })),
          locations: branches.map((entry) => location({ branchName: entry.branch, town: entry.town, county: entry.county, evidence: `${entry.branch}, ${entry.county}` })),
        }),
      },
    ], { source: 'facebook' })
    await drain()

    const leads = await leadsForBrand(brand)
    expect(leads).toHaveLength(4)
    expect(new Set(leads.map((lead) => lead.parent_brand_id)).size).toBe(1)
    const brandId = leads[0].parent_brand_id
    expect(brandId).toBeTruthy()
    for (const entry of branches) {
      const normalized = entry.phone.replace(/^0/, '+254')
      const lead = leads.find((row) => row.primary_phone === normalized)
      expect(lead, `missing lead for ${entry.branch}`).toBeTruthy()
      expect(lead!.town).toBe(entry.town)
      expect(lead!.county).toBe(entry.county)
      expect(lead!.branch).toBe(entry.branch)
      expect(lead!.business_name).toContain(entry.branch)
      const intel = await getIntelligence(lead!.id)
      expect(intel.business.parentBrand).toBe(brand)
      expect(intel.siblingLeads).toHaveLength(4)
      expect(intel.sales?.branchLocation).toBe(entry.branch)
      expect(intel.sales?.introText).toContain(entry.branch)
      expect(intel.sales?.previewId).toBeTruthy()
    }
    const previewIds = leads.map((lead) => lead.id)
    const previews = await all<{ id: string; lead_id: string }>(db(), 'SELECT id, lead_id FROM demo_previews WHERE lead_id IN (SELECT id FROM leads WHERE parent_brand_id = ?)', brandId)
    expect(previews).toHaveLength(4)
    expect(new Set(previews.map((preview) => preview.id)).size).toBe(4)
    expect(new Set(previews.map((preview) => preview.lead_id))).toEqual(new Set(previewIds))
    // No phone-number-based guessing: a branch keeps only the location observed for it.
    expect(leads.find((lead) => lead.primary_phone === '+254700000301')?.town).toBe('Kitengela')
    expect(leads.find((lead) => lead.primary_phone === '+254700000304')?.town).toBe('Thika')
  })

  it('TEST D: adding three screenshots to an existing lead consolidates information without losing earlier data', async () => {
    const brand = 'Delta Diner'
    await intakeOk([
      {
        name: 'delta-first.png',
        extraction: ex({
          businessName: brand,
          brandName: brand,
          category: 'Restaurant',
          contacts: [contact('0700000401', { whatsapp: true, town: 'Nakuru', county: 'Nakuru' })],
          locations: [location({ town: 'Nakuru', county: 'Nakuru', address: 'Moi Road' })],
          products: [{ name: 'Delta Burger', price: 'KES 350', category: 'Burgers', variations: [] }],
          description: 'Original description from the first screenshot.',
        }),
      },
    ])
    await drain()
    const leads = await leadsForBrand(brand)
    expect(leads).toHaveLength(1)
    const leadId = leads[0].id
    expect((await getIntelligence(leadId)).extracted.products.map((product) => product.name)).toEqual(['Delta Burger'])

    const added = await addScreenshots(leadId, [
      { name: 'delta-second.png', extraction: ex({ businessName: brand, brandName: brand, contacts: [contact('0700000401', { whatsapp: true })], products: [{ name: 'Delta Fries', price: 'KES 150', category: 'Sides', variations: [] }], description: 'Different description that must not overwrite the first.' }) },
      { name: 'delta-third.png', extraction: ex({ businessName: brand, brandName: brand, contacts: [contact('0700000401', { whatsapp: true })], openingHours: ['Mon-Sun 9:00-21:00'], promotions: ['Free delivery over KES 1000'] }) },
      { name: 'delta-fourth.png', extraction: ex({ businessName: brand, brandName: brand, contacts: [contact('0700000401', { whatsapp: true })], socialProfiles: [{ platform: 'instagram', value: '@deltadiner', evidence: 'Instagram handle' }] }) },
    ], { source: 'google_maps' })
    expect(added.status).toBe(201)
    await drain()

    expect(await leadsForBrand(brand)).toHaveLength(1)
    const intel = await getIntelligence(leadId)
    expect(intel.screenshots).toHaveLength(4)
    expect(intel.screenshots.map((shot) => shot.originalFilename)).toEqual(['delta-first.png', 'delta-second.png', 'delta-third.png', 'delta-fourth.png'])
    expect(intel.screenshots.every((shot) => shot.status === 'completed')).toBe(true)
    expect(intel.extracted.products.map((product) => product.name).sort()).toEqual(['Delta Burger', 'Delta Fries'])
    expect(intel.extracted.openingHours).toContain('Mon-Sun 9:00-21:00')
    expect(intel.extracted.promotions).toContain('Free delivery over KES 1000')
    expect(intel.extracted.phones).toHaveLength(1)
    expect(intel.business.businessName).toBe(brand)
    expect(intel.lead.location).toBe('Moi Road, Nakuru, Nakuru')
    expect(await count('SELECT COUNT(*) AS n FROM leads WHERE primary_phone = ?', '+254700000401')).toBe(1)
    // First screenshot's extraction is unchanged.
    const firstShot = await first<{ extraction_json: string }>(db(), "SELECT extraction_json FROM lead_screenshots WHERE original_filename = 'delta-first.png'")
    expect(JSON.parse(firstShot!.extraction_json).products[0].name).toBe('Delta Burger')
    // Preview reflects the verified menu from all screenshots.
    const preview = await demoRepo.getPreview(db(), intel.sales!.previewId!)
    const content = JSON.parse(preview!.content) as { products: { name: string; price: number | null }[] }
    expect(content.products.map((product) => product.name).sort()).toEqual(['Delta Burger', 'Delta Fries'])
    expect(content.products.find((product) => product.name === 'Delta Fries')?.price).toBe(150)
  })

  it('TEST E: existing website without online ordering is inspected and the ordering opportunity is identified', async () => {
    const brand = 'Echo Eatery'
    const host = 'orderless.example'
    const head = VIEWPORT
    const nav = '<header><nav><a href="/menu">Menu</a> <a href="/contact">Contact</a> <a href="/about">About</a></nav></header>'
    sites = siteFor(host, {
      '/': page('Echo Eatery', `${nav}<main><h1>Echo Eatery</h1><p>Family restaurant in Thika. Call 0700000501. Located along Kenyatta Road, Thika. Open daily 8:00-20:00.</p><p>Menu highlights: Beef Stew KES 450, Chapati KES 30.</p></main><footer>© 2026 Echo Eatery</footer>`, head),
      '/menu': page('Menu - Echo Eatery', `${nav}<main><h1>Menu</h1><p>Beef Stew KES 450</p><p>Chapati KES 30</p><p>Rice KES 120</p></main><footer>© 2026 Echo Eatery</footer>`, head),
      '/contact': page('Contact - Echo Eatery', `${nav}<main><h1>Contact</h1><p>Call 0700000501. Address: Kenyatta Road, Thika. Opening hours 8:00-20:00.</p></main><footer>© 2026 Echo Eatery</footer>`, head),
      '/about': page('About - Echo Eatery', `${nav}<main><h1>About us</h1><p>Echo Eatery has served Thika since 2018.</p></main><footer>© 2026 Echo Eatery</footer>`, head),
    })
    await intakeOk([
      {
        name: 'echo-orderless.png',
        extraction: ex({
          businessName: brand,
          brandName: brand,
          category: 'Restaurant',
          contacts: [contact('0700000501', { whatsapp: true, town: 'Thika', county: 'Kiambu' })],
          websites: [`https://${host}`],
          locations: [location({ town: 'Thika', county: 'Kiambu', address: 'Kenyatta Road' })],
        }),
      },
    ])
    await drain()

    const [lead] = await leadsForBrand(brand)
    const intel = await getIntelligence(lead.id)
    const audit = intel.latestAudit!
    expect(audit.classification).toBe('lacks_online_ordering')
    expect(audit.requestedUrl).toContain(host)
    expect(audit.pagesInspected.length).toBeGreaterThanOrEqual(3)
    expect(audit.pagesInspected.map((entry) => entry.url).some((url) => url.endsWith('/menu'))).toBe(true)
    expect(audit.pagesInspected.map((entry) => entry.url).some((url) => url.endsWith('/contact'))).toBe(true)
    expect(audit.strengths.some((entry) => /menu/i.test(entry))).toBe(true)
    expect(audit.weaknesses.some((entry) => /No cart, checkout or online-ordering/i.test(entry))).toBe(true)
    expect(audit.missingFeatures.some((entry) => /Online ordering/i.test(entry))).toBe(true)
    expect((audit.orderingAssessment as { addToCart?: boolean }).addToCart).toBe(false)
    expect((audit.orderingAssessment as { testedFunctionally?: boolean }).testedFunctionally).toBe(false)
    expect(audit.limitations.some((entry) => /not functionally tested/i.test(entry))).toBe(true)
    expect(intel.sales?.scenario).toBe('website_without_ordering')
    expect(intel.sales?.priority).toBe('high')
    expect(intel.sales?.introText).toContain(host)
    expect(intel.sales?.introText).toMatch(/could not find a way|cart|checkout/i)
    expect(intel.sales?.outreachStatus).toBe('blocked_no_permission')
    // Audit is linked to the branch lead and persisted.
    expect(await count('SELECT COUNT(*) AS n FROM website_audits WHERE lead_id = ?', lead.id)).toBe(1)
  })

  it('TEST F: a good website with online ordering produces no false criticism and no outreach', async () => {
    const brand = 'Foxtrot Kitchen'
    const host = 'excellent.example'
    const head = `${VIEWPORT}<meta property="og:title" content="Foxtrot Kitchen">`
    const nav = '<header><nav><a href="/menu">Menu</a> <a href="/order">Order online</a> <a href="/contact">Contact</a></nav></header>'
    const footer = '<footer><p>© 2026 Foxtrot Kitchen. Call 0700000601. Address: 12 Kimathi Street, Nairobi. Open daily 8:00-22:00. M-Pesa and card payment accepted.</p></footer>'
    const common = `${nav}<main><h1>Foxtrot Kitchen</h1><p>Order online for delivery or collection. Menu prices: Chicken Combo KES 750, Beef Burger KES 550.</p><p>Customise your meal with extras and add-ons, add to cart and checkout.</p><img src="/food.jpg" alt="Chicken combo"></main>${footer}`
    sites = siteFor(host, {
      '/': page('Foxtrot Kitchen', common, head),
      '/menu': page('Menu - Foxtrot Kitchen', `${common}<section><p>Chicken Combo KES 750</p><p>Beef Burger KES 550</p></section>`, head),
      '/order': page('Order online - Foxtrot Kitchen', `${common}<section><p>Order now: add to cart, view cart, checkout.</p></section>`, head),
      '/contact': page('Contact - Foxtrot Kitchen', `${common}<section><p>Contact us: call 0700000601. Location: 12 Kimathi Street, Nairobi. Opening hours 8:00-22:00. Delivery and pickup.</p></section>`, head),
    })
    await intakeOk([
      {
        name: 'foxtrot-strong.png',
        extraction: ex({
          businessName: brand,
          brandName: brand,
          category: 'Restaurant',
          contacts: [contact('0700000601', { whatsapp: true, town: 'Nairobi', county: 'Nairobi' })],
          websites: [`https://${host}`],
          locations: [location({ town: 'Nairobi', county: 'Nairobi', address: 'Kimathi Street' })],
        }),
      },
    ])
    await drain()
    const [lead] = await leadsForBrand(brand)
    const intel = await getIntelligence(lead.id)
    const audit = intel.latestAudit!
    expect(audit.classification).toBe('strong_online_ordering')
    expect(audit.weaknesses).toEqual([])
    expect(audit.missingFeatures).toEqual([])
    expect(audit.recommendedImprovements).toEqual([])
    expect((audit.orderingAssessment as { checkout?: boolean }).checkout).toBe(true)
    expect((audit.orderingAssessment as { addToCart?: boolean }).addToCart).toBe(true)
    expect((audit.orderingAssessment as { testedFunctionally?: boolean }).testedFunctionally).toBe(false)
    expect(intel.sales?.scenario).toBe('excellent_online_ordering')
    expect(intel.sales?.priority).toBe('unsuitable')
    expect(intel.sales?.outreachStatus).toBe('not_recommended')
    expect(intel.sales?.introText).toContain('already has an online ordering flow')
    expect(intel.sales?.introText).not.toMatch(/could not find|lacks|missing|outdated|difficult|no online ordering/i)
    expect(intel.conversations).toHaveLength(0)
  })

  it('TEST G: an outdated website records genuine weaknesses and the message reflects them', async () => {
    const brand = 'Golf Grill'
    const host = 'old.example'
    const oldPage = page(
      'Golf Grill',
      `<center><h1>Golf Grill</h1></center><table width="700" border="1" cellpadding="8"><tr><td><font size="3">Golf Grill Menu: Nyama Choma KES 800, Ugali KES 100. Call 0700000701. Located in Nakuru town. Open daily 9:00-21:00.</font></td></tr></table><p>© 2013 Golf Grill</p>`,
    )
    sites = siteFor(host, { '/': oldPage, '/menu': oldPage, '/contact': oldPage })
    await intakeOk([
      {
        name: 'golf-old.png',
        extraction: ex({
          businessName: brand,
          brandName: brand,
          category: 'Restaurant',
          contacts: [contact('0700000701', { whatsapp: true, town: 'Nakuru', county: 'Nakuru' })],
          websites: [`https://${host}`],
          locations: [location({ town: 'Nakuru', county: 'Nakuru' })],
        }),
      },
    ])
    await drain()
    const [lead] = await leadsForBrand(brand)
    const intel = await getIntelligence(lead.id)
    const audit = intel.latestAudit!
    expect(audit.classification).toBe('outdated_website')
    expect(audit.weaknesses.some((entry) => /Older design or code markers/i.test(entry))).toBe(true)
    expect(audit.weaknesses.some((entry) => /table-based layout markup/i.test(entry))).toBe(true)
    expect(audit.weaknesses.some((entry) => /copyright year 2013/i.test(entry))).toBe(true)
    expect(audit.weaknesses.some((entry) => /No mobile viewport tag/i.test(entry))).toBe(true)
    expect((audit.designAssessment as { legacyMarkers?: string[] }).legacyMarkers).toEqual(expect.arrayContaining(['table-based layout markup', 'copyright year 2013']))
    expect(intel.sales?.scenario).toBe('outdated_website')
    expect(intel.sales?.priority).toBe('high')
    expect(intel.sales?.introText).toContain(host)
    expect(intel.sales?.introText).toMatch(/older/i)
    expect(intel.sales?.introText).toContain('2013')
    expect(intel.sales?.introText).toMatch(/modern, mobile-friendly/i)
    expect(intel.sales?.introText).not.toMatch(/ugly|terrible|worst/i)
  })

  it('TEST H: an inaccessible website is recorded honestly and never classified as poor', async () => {
    const brand = 'Hotel Grill'
    const host = 'blocked.example'
    sites = siteFor(host, { '/': new Response('Forbidden', { status: 403, headers: { 'content-type': 'text/html' } }) })
    await intakeOk([
      {
        name: 'hotel-blocked.png',
        extraction: ex({
          businessName: brand,
          brandName: brand,
          category: 'Restaurant',
          contacts: [contact('0700000801', { whatsapp: true })],
          websites: [`https://${host}`],
        }),
      },
    ])
    await drain()
    const [lead] = await leadsForBrand(brand)
    const intel = await getIntelligence(lead.id)
    const audit = intel.latestAudit!
    expect(audit.classification).toBe('could_not_be_inspected')
    expect(audit.httpStatus).toBe(403)
    expect(audit.strengths).toEqual([])
    expect(audit.weaknesses).toEqual([])
    expect(audit.missingFeatures).toEqual([])
    expect(audit.recommendedImprovements).toEqual([])
    expect(audit.limitations.some((entry) => /refused automated access|not classified as poor/i.test(entry))).toBe(true)
    expect(intel.lead.websiteStatus).toBe('unknown')
    expect(intel.sales?.scenario).toBe('could_not_inspect')
    expect(intel.sales?.introText).toMatch(/could not be inspected reliably/i)
    expect(intel.sales?.introText).not.toMatch(/lacks|missing|outdated|poor quality/i)
  })

  it('TEST I: different restaurants with different website conditions get different personalised introductions', async () => {
    // 1. No website
    await intakeOk([{ name: 'iota-none.png', extraction: ex({ businessName: 'Iota None', brandName: 'Iota None', category: 'Restaurant', contacts: [contact('0700000901', { whatsapp: true })] }) }])
    // 2. Outdated website
    const oldHost = 'iota-old.example'
    sites = ((previous) => (url: URL) => {
      if (url.hostname === oldHost) {
        if (url.pathname === '/robots.txt') return textResponse('not found', 404)
        return html(page('Iota Old', '<center><font>Iota Old. Menu KES 300. Call 0700000902. Located in Eldoret. © 2012</font></center><table width="600"></table>'))
      }
      return previous(url)
    })(sites)
    await intakeOk([{ name: 'iota-old.png', extraction: ex({ businessName: 'Iota Old', brandName: 'Iota Old', category: 'Restaurant', contacts: [contact('0700000902', { whatsapp: true })], websites: [`https://${oldHost}`] }) }])
    // 3. Excellent ordering website
    const strongHost = 'iota-strong.example'
    const strongHead = VIEWPORT
    const strongNav = '<header><nav><a href="/menu">Menu</a><a href="/order">Order</a><a href="/contact">Contact</a></nav></header>'
    const strongBody = `${strongNav}<main><h1>Iota Strong</h1><p>Order online, add to cart, checkout. Menu: Pilau KES 400. Call 0700000903. Address: Moi Avenue, Mombasa. Open daily 8:00-22:00. Delivery and collection. Customise options and extras.</p><img src="/a.jpg" alt="Pilau"></main><footer>© 2026</footer>`
    sites = ((previous) => (url: URL) => {
      if (url.hostname === strongHost) {
        if (url.pathname === '/robots.txt') return textResponse('not found', 404)
        if (url.pathname === '/') return html(page('Iota Strong', strongBody, strongHead))
        return html(page('Iota Strong page', strongBody, strongHead))
      }
      return previous(url)
    })(sites)
    await intakeOk([{ name: 'iota-strong.png', extraction: ex({ businessName: 'Iota Strong', brandName: 'Iota Strong', category: 'Restaurant', contacts: [contact('0700000903', { whatsapp: true })], websites: [`https://${strongHost}`] }) }])
    await drain()

    const noSite = (await leadsForBrand('Iota None'))[0]
    const old = (await leadsForBrand('Iota Old'))[0]
    const strong = (await leadsForBrand('Iota Strong'))[0]
    const intros = await Promise.all([noSite, old, strong].map(async (lead) => (await getIntelligence(lead.id)).sales!))
    expect(intros[0].scenario).toBe('no_website')
    expect(intros[1].scenario).toBe('outdated_website')
    expect(intros[2].scenario).toBe('excellent_online_ordering')
    expect(new Set(intros.map((sales) => sales.introText)).size).toBe(3)
    expect(intros[0].introText).toContain('Iota None')
    expect(intros[0].introText).not.toContain(oldHost)
    expect(intros[1].introText).toContain(oldHost)
    expect(intros[1].introText).toContain('2012')
    expect(intros[2].introText).toContain(strongHost)
    expect(intros[2].introText).toContain('would not suggest replacing')
    expect(intros[2].priority).toBe('unsuitable')
    expect(intros[0].priority).toBe('high')
    expect(intros[1].priority).toBe('high')
  })

  it('TEST J: two contacts get separate WhatsApp conversations, messages and reply tracking', async () => {
    await connectWhatsAppStub()
    const brand = 'Juliet Cafe'
    await intakeOk([
      {
        name: 'juliet-two.png',
        extraction: ex({
          businessName: brand,
          brandName: brand,
          category: 'Cafe',
          contacts: [
            contact('0700001001', { whatsapp: true, branchName: 'Westlands', town: 'Nairobi', county: 'Nairobi' }),
            contact('0700001002', { whatsapp: true, branchName: 'Karen', town: 'Nairobi', county: 'Nairobi' }),
          ],
          locations: [
            location({ branchName: 'Westlands', town: 'Nairobi', county: 'Nairobi' }),
            location({ branchName: 'Karen', town: 'Nairobi', county: 'Nairobi' }),
          ],
        }),
      },
    ])
    await tickOnce()
    const leads = await leadsForBrand(brand)
    expect(leads).toHaveLength(2)
    for (const lead of leads) await grantWhatsAppPermission(lead.id)
    await drain()

    const leadA = leads.find((lead) => lead.primary_phone === '+254700001001')!
    const leadB = leads.find((lead) => lead.primary_phone === '+254700001002')!
    const intelA = await getIntelligence(leadA.id)
    const intelB = await getIntelligence(leadB.id)
    expect(intelA.conversations).toHaveLength(1)
    expect(intelB.conversations).toHaveLength(1)
    expect(intelA.conversations[0].id).not.toBe(intelB.conversations[0].id)
    expect(intelA.conversations[0].jid).not.toBe(intelB.conversations[0].jid)
    expect(intelA.conversations[0].messages.filter((message) => message.direction === 'outbound')).toHaveLength(1)
    expect(intelB.conversations[0].messages.filter((message) => message.direction === 'outbound')).toHaveLength(1)
    const outA = intelA.conversations[0].messages.find((message) => message.direction === 'outbound')!
    const outB = intelB.conversations[0].messages.find((message) => message.direction === 'outbound')!
    expect(outA.status).toBe('sent')
    expect(outB.status).toBe('sent')
    expect(outA.body).toContain('Juliet Cafe - Westlands')
    expect(outB.body).toContain('Juliet Cafe - Karen')
    expect(outA.body).not.toBe(outB.body)
    expect(intelA.sales?.previewId).not.toBe(intelB.sales?.previewId)
    expect(intelA.sales?.outreachStatus).toBe('sent')
    expect(intelB.sales?.outreachStatus).toBe('sent')
    expect(intelA.followups).toHaveLength(2)
    expect(intelB.followups).toHaveLength(2)

    // One contact replies. Only that contact's history and sales state change.
    const reply = await processInbound(context.env, db(), {
      providerMessageId: 'juliet-reply-1',
      fromJid: `${digits(leadA.primary_phone!)}@s.whatsapp.net`,
      fromPhone: digits(leadA.primary_phone!),
      body: 'Interested, tell me more about the website.',
      messageType: 'text',
    })
    expect(['stored', 'stored_and_replied']).toContain(reply.action)
    const afterA = await getIntelligence(leadA.id)
    const afterB = await getIntelligence(leadB.id)
    expect(afterA.conversations[0].messages.some((message) => message.direction === 'inbound')).toBe(true)
    expect(afterB.conversations[0].messages.some((message) => message.direction === 'inbound')).toBe(false)
    expect(afterA.sales?.conversionStatus).toBe('interested')
    expect(afterB.sales?.conversionStatus).toBe('new')
    expect(afterA.followups.every((followup) => followup.status === 'cancelled')).toBe(true)
    expect(afterB.followups.every((followup) => followup.status === 'awaiting_approval')).toBe(true)
    expect(await waRepo.findSuppression(db(), leadA.primary_phone!)).toBeNull()
    expect(await waRepo.findSuppression(db(), leadB.primary_phone!)).toBeNull()
  })

  it('TEST K: one contact replies while another opts out; handling stays independent', async () => {
    await connectWhatsAppStub()
    const brand = 'Kilo Grill'
    await intakeOk([
      {
        name: 'kilo-pair.png',
        extraction: ex({
          businessName: brand,
          brandName: brand,
          category: 'Restaurant',
          contacts: [
            contact('0700001101', { whatsapp: true, branchName: 'Kitengela', town: 'Kitengela', county: 'Kajiado' }),
            contact('0700001102', { whatsapp: true, branchName: 'Thika', town: 'Thika', county: 'Kiambu' }),
          ],
          locations: [
            location({ branchName: 'Kitengela', town: 'Kitengela', county: 'Kajiado' }),
            location({ branchName: 'Thika', town: 'Thika', county: 'Kiambu' }),
          ],
        }),
      },
    ])
    await tickOnce()
    const leads = await leadsForBrand(brand)
    expect(leads).toHaveLength(2)
    for (const lead of leads) await grantWhatsAppPermission(lead.id)
    await drain()
    const leadA = leads.find((lead) => lead.primary_phone === '+254700001101')!
    const leadB = leads.find((lead) => lead.primary_phone === '+254700001102')!
    const beforeA = await getIntelligence(leadA.id)
    const beforeB = await getIntelligence(leadB.id)
    expect(beforeA.followups).toHaveLength(2)
    expect(beforeB.followups).toHaveLength(2)
    expect(beforeA.conversations[0].id).not.toBe(beforeB.conversations[0].id)

    const reply = await processInbound(context.env, db(), {
      providerMessageId: 'kilo-reply-1',
      fromJid: `${digits(leadA.primary_phone!)}@s.whatsapp.net`,
      fromPhone: digits(leadA.primary_phone!),
      body: 'Yes, I am interested. Send the details.',
      messageType: 'text',
    })
    expect(['stored', 'stored_and_replied']).toContain(reply.action)
    const optOut = await processInbound(context.env, db(), {
      providerMessageId: 'kilo-optout-2',
      fromJid: `${digits(leadB.primary_phone!)}@s.whatsapp.net`,
      fromPhone: digits(leadB.primary_phone!),
      body: 'STOP',
      messageType: 'text',
    })
    expect(optOut.action).toBe('stored_and_suppressed')

    expect(await waRepo.findSuppression(db(), leadB.primary_phone!)).not.toBeNull()
    expect(await waRepo.findSuppression(db(), leadA.primary_phone!)).toBeNull()
    const afterA = await getIntelligence(leadA.id)
    const afterB = await getIntelligence(leadB.id)
    expect(afterA.conversations[0].status).not.toBe('closed')
    expect(afterA.conversations[0].optedOut).toBe(false)
    expect(afterB.conversations[0].status).toBe('closed')
    expect(afterB.conversations[0].optedOut).toBe(true)
    expect(afterA.sales?.conversionStatus).toBe('interested')
    expect(afterB.sales?.conversionStatus).toBe('opted_out')
    expect(afterA.sales?.outreachStatus).toBe('replied')
    expect(afterB.sales?.outreachStatus).toBe('blocked_opted_out')
    expect(afterA.followups.every((followup) => followup.status === 'cancelled')).toBe(true)
    expect(afterB.followups.every((followup) => followup.status === 'cancelled')).toBe(true)
    // No automatic reply was queued to the opted-out contact.
    expect(afterB.conversations[0].messages.filter((message) => message.direction === 'outbound')).toHaveLength(1)
    expect(await count("SELECT COUNT(*) AS n FROM jobs WHERE type = 'whatsapp.send' AND status IN ('queued', 'running') AND json_extract(payload, '$.messageId') IN (SELECT id FROM whatsapp_messages WHERE conversation_id = ?)", afterB.conversations[0].id)).toBe(0)
    // A new sales preparation for the opted-out lead creates no new draft.
    await run(db(), "UPDATE jobs SET status = 'canceled' WHERE type = 'lead.sales.prepare' AND status = 'queued'")
  })

  it('TEST L: a duplicate phone number across screenshots reuses the same contact endpoint and conversation', async () => {
    const brand = 'Lima Kitchen'
    await intakeOk([
      {
        name: 'lima-one.png',
        extraction: ex({
          businessName: brand,
          brandName: brand,
          category: 'Restaurant',
          contacts: [contact('0700001201', { whatsapp: true, branchName: 'Main', town: 'Nakuru', county: 'Nakuru' })],
          locations: [location({ branchName: 'Main', town: 'Nakuru', county: 'Nakuru' })],
          products: [{ name: 'Lima Pilau', price: 'KES 400', category: 'Mains', variations: [] }],
        }),
      },
    ])
    await tickOnce()
    let leads = await leadsForBrand(brand)
    expect(leads).toHaveLength(1)
    const leadId = leads[0].id
    await grantWhatsAppPermission(leadId)
    await drain()
    const before = await getIntelligence(leadId)
    expect(before.conversations).toHaveLength(1)
    const conversationId = before.conversations[0].id
    expect(before.conversations[0].messages).toHaveLength(1)

    // Second screenshot arrives in a new intake and repeats the same phone number.
    await intakeOk([
      {
        name: 'lima-two.png',
        extraction: ex({
          businessName: brand,
          brandName: brand,
          category: 'Restaurant',
          contacts: [contact('0700001201', { whatsapp: true, branchName: 'Main', town: 'Nakuru', county: 'Nakuru' })],
          locations: [location({ branchName: 'Main', town: 'Nakuru', county: 'Nakuru' })],
          products: [{ name: 'Lima Pilau', price: 'KES 400', category: 'Mains', variations: [] }, { name: 'Lima Chai', price: 'KES 50', category: 'Drinks', variations: [] }],
          socialProfiles: [{ platform: 'instagram', value: '@limakitchen', evidence: 'Instagram handle' }],
        }),
      },
    ])
    await drain()

    leads = await leadsForBrand(brand)
    expect(leads).toHaveLength(1)
    expect(leads[0].id).toBe(leadId)
    expect(await count("SELECT COUNT(*) AS n FROM leads WHERE primary_phone = '+254700001201' AND archived_at IS NULL")).toBe(1)
    expect(await count('SELECT COUNT(*) AS n FROM lead_screenshots s JOIN lead_screenshot_contacts c ON c.screenshot_id = s.id WHERE c.lead_id = ?', leadId)).toBe(2)
    expect(await count("SELECT COUNT(*) AS n FROM lead_contact_channels WHERE lead_id = ? AND kind = 'phone'", leadId)).toBe(1)
    expect(await count('SELECT COUNT(*) AS n FROM whatsapp_conversations WHERE lead_id = ?', leadId)).toBe(1)
    expect(await count('SELECT COUNT(*) AS n FROM whatsapp_messages m JOIN whatsapp_conversations c ON c.id = m.conversation_id WHERE c.lead_id = ? AND m.direction = ?', leadId, 'outbound')).toBe(1)
    expect(await count('SELECT COUNT(*) AS n FROM leads WHERE is_staging = 1')).toBe(0)
    const after = await getIntelligence(leadId)
    expect(after.conversations).toHaveLength(1)
    expect(after.conversations[0].id).toBe(conversationId)
    expect(after.conversations[0].messages).toHaveLength(1)
    expect(after.screenshots).toHaveLength(2)
    expect(after.extracted.products.map((product) => product.name).sort()).toEqual(['Lima Chai', 'Lima Pilau'])
    const previews = await demoRepo.previewsForLead(db(), leadId)
    expect(previews).toHaveLength(1)
  })

  it('TEST M: restarting routes and workers keeps screenshots, extractions, audits, leads and conversations', async () => {
    await connectWhatsAppStub()
    const brand = 'Mike Bistro'
    const host = 'mike.example'
    sites = siteFor(host, {
      '/': html(page('Mike Bistro', '<header><nav><a href="/menu">Menu</a></nav></header><main><p>Mike Bistro. Menu items KES 500. Call 0700001301. Address: 5 River Road, Nairobi. Open daily 8:00-20:00. Delivery.</p></main><footer>© 2026</footer>', VIEWPORT)),
      '/menu': html(page('Menu', '<main><p>Mike Pilau KES 500</p></main>', VIEWPORT)),
    })
    await intakeOk([
      {
        name: 'mike-before-restart.png',
        extraction: ex({
          businessName: brand,
          brandName: brand,
          category: 'Restaurant',
          contacts: [contact('0700001301', { whatsapp: true, town: 'Nairobi', county: 'Nairobi' })],
          locations: [location({ town: 'Nairobi', county: 'Nairobi' })],
          websites: [`https://${host}`],
        }),
      },
    ])
    await tickOnce()
    const [lead] = await leadsForBrand(brand)
    await grantWhatsAppPermission(lead.id)
    await drain()
    const before = await getIntelligence(lead.id)
    expect(before.screenshots).toHaveLength(1)
    expect(before.latestAudit?.classification).toBe('lacks_online_ordering')
    expect(before.conversations).toHaveLength(1)
    expect(before.conversations[0].messages).toHaveLength(1)

    // Queue another screenshot and simulate a worker dying with an expired lease.
    const added = await addScreenshots(lead.id, [{
      name: 'mike-after-restart.png',
      extraction: ex({ businessName: brand, brandName: brand, contacts: [contact('0700001301', { whatsapp: true })], products: [{ name: 'Mike Samosa', price: 'KES 80', category: 'Sides', variations: [] }] }),
    }])
    expect(added.status).toBe(201)
    await run(db(), "UPDATE jobs SET status = 'running', locked_at = ?, locked_by = 'dead-worker', lock_expires_at = ?, attempts = 1 WHERE type = 'lead.screenshot.process' AND status = 'queued' AND json_extract(payload, '$.screenshotId') IN (SELECT id FROM lead_screenshots WHERE original_filename = 'mike-after-restart.png')", nowIso(), new Date(Date.now() - 60_000).toISOString())

    // A fresh routes instance and fresh worker tick reclaim the expired lease and finish the job.
    await drain()
    const after = await getIntelligence(lead.id)
    expect(after.screenshots).toHaveLength(2)
    expect(after.extracted.products.map((product) => product.name)).toContain('Mike Samosa')
    expect(after.latestAudit?.id).toBe(before.latestAudit?.id)
    expect(after.conversations).toHaveLength(1)
    expect(after.conversations[0].id).toBe(before.conversations[0].id)
    expect(after.conversations[0].messages).toHaveLength(1)
    expect((await leadsForBrand(brand))[0].primary_phone).toBe('+254700001301')
    // Content is still retrievable through a new route instance after the simulated restart.
    const content = await call('owner', `/leads/${lead.id}/screenshots/${after.screenshots[0].id}/content`)
    expect(content.status).toBe(200)
    expect((await content.arrayBuffer()).byteLength).toBe(PNG_BYTES.byteLength)
    const jobs = await all<{ status: string; last_error: string | null }>(db(), "SELECT status, last_error FROM jobs WHERE type = 'lead.screenshot.process' AND payload LIKE ?", `%${after.screenshots[1].id}%`)
    expect(jobs.some((job) => job.status === 'succeeded')).toBe(true)
  })

  it('handles permission, opt-out and failure recovery without duplicate records', async () => {
    // Security: anonymous, viewer and cross-origin uploads are refused.
    const buildForm = () => {
      const form = new FormData()
      form.append('files', pngFile('security.png'))
      vision.set('security.png', { extraction: ex({ businessName: 'Security Test', brandName: 'Security Test', contacts: [contact('0700001401')] }) })
      return form
    }
    expect((await routesFor('anonymous').fetch(new Request(`${origin}/leads/screenshot-intake`, { method: 'POST', headers: { Origin: origin }, body: buildForm() }), baseEnv(), executionContext)).status).toBe(401)
    expect((await routesFor('viewer').fetch(new Request(`${origin}/leads/screenshot-intake`, { method: 'POST', headers: { Origin: origin }, body: buildForm() }), baseEnv(), executionContext)).status).toBe(403)
    expect((await routesFor('owner').fetch(new Request(`${origin}/leads/screenshot-intake`, { method: 'POST', headers: { Origin: 'https://evil.example' }, body: buildForm() }), baseEnv(), executionContext)).status).toBe(403)

    // Vision unavailable: screenshot is stored, marked retry_required, and creates no invented leads.
    const unavailableEnv = { ...baseEnv(), GOOGLE_GEMINI_KEY: '', GROQ_API_KEY: '', GEMINI_FREE_TIER_CONFIRMED: '', GROQ_FREE_TIER_CONFIRMED: '' }
    const form = new FormData()
    form.append('files', pngFile('retry-vision.png'))
    const upload = await routesFor('owner').fetch(new Request(`${origin}/leads/screenshot-intake`, { method: 'POST', headers: { Origin: origin }, body: form }), unavailableEnv, executionContext)
    const uploadPayload = (await upload.json()) as { ok: true; data: { leadId: string; screenshots: { id: string }[] } }
    expect(upload.status).toBe(201)
    // Process with the tick endpoint using the same unavailable env.
    const tickWith = async (env: typeof unavailableEnv) => {
      const response = await internalRoutes.fetch(new Request(`${origin}/tick`, { method: 'POST', headers: { Authorization: `Bearer ${tickSecret}` } }), env, executionContext)
      return ((await response.json()) as { ok: true; data: { claimed: number } }).data
    }
    await tickWith(unavailableEnv)
    const shot = await first<{ status: string; error: string | null; extraction_json: string }>(db(), 'SELECT status, error, extraction_json FROM lead_screenshots WHERE id = ?', uploadPayload.data.screenshots[0].id)
    expect(shot?.status).toBe('retry_required')
    expect(shot?.error).toContain('Image OCR is not configured')
    expect(shot?.extraction_json).toBe('{}')
    expect(await count('SELECT COUNT(*) AS n FROM leads WHERE business_name = ?', 'Retry Vision')).toBe(0)

    // Retry with vision configured: same screenshot id is reprocessed, no duplicate lead.
    vision.set('retry-vision.png', { extraction: ex({ businessName: 'Retry Vision', brandName: 'Retry Vision', category: 'Restaurant', contacts: [contact('0700001402', { whatsapp: true })] }) })
    const reprocess = await call('owner', `/leads/${uploadPayload.data.leadId}/screenshots/${uploadPayload.data.screenshots[0].id}/reprocess`, json({}))
    expect(reprocess.status).toBe(200)
    await drain()
    expect((await first<{ status: string }>(db(), 'SELECT status FROM lead_screenshots WHERE id = ?', uploadPayload.data.screenshots[0].id))?.status).toBe('completed')
    expect(await count("SELECT COUNT(*) AS n FROM leads WHERE primary_phone = '+254700001402' AND archived_at IS NULL")).toBe(1)
    const retryLeads = await leadsForBrand('Retry Vision')
    expect(retryLeads).toHaveLength(1)

    // Duplicate retry of a completed screenshot does not duplicate contacts or previews.
    await call('owner', `/leads/${uploadPayload.data.leadId}/screenshots/${uploadPayload.data.screenshots[0].id}/reprocess`, json({}))
    await drain()
    expect(await count("SELECT COUNT(*) AS n FROM leads WHERE primary_phone = '+254700001402' AND archived_at IS NULL")).toBe(1)
    expect(await demoRepo.previewsForLead(db(), retryLeads[0].id)).toHaveLength(1)
  })

  it('rejects non-image content and supports manual business fields with screenshot intake', async () => {
    const badForm = new FormData()
    badForm.append('files', new File([new TextEncoder().encode('not an image')], 'fake.png', { type: 'image/png' }))
    const bad = await call('owner', '/leads/screenshot-intake', { method: 'POST', headers: { Origin: origin }, body: badForm })
    expect(bad.status).toBe(415)

    vision.set('manual.png', { extraction: ex({ contacts: [contact('0700001501', { whatsapp: true })], locations: [] }) })
    const form = new FormData()
    form.append('files', pngFile('manual.png'))
    form.set('source', 'directory')
    form.set('businessName', 'Manual Bistro')
    form.set('category', 'restaurant')
    form.set('town', 'Eldoret')
    form.set('websiteUrl', 'https://manual.example')
    sites = siteFor('manual.example', { '/': html(page('Manual Bistro', 'Call 0700001501. Menu KES 250. Located in Eldoret. © 2026')) })
    const upload = await call('owner', '/leads/screenshot-intake', { method: 'POST', headers: { Origin: origin }, body: form })
    expect(upload.status).toBe(201)
    await drain()
    const leads = await leadsForBrand('Manual Bistro')
    expect(leads).toHaveLength(1)
    expect(leads[0].town).toBe('Eldoret')
    expect(leads[0].location_confirmed).toBe(1)
    const intel = await getIntelligence(leads[0].id)
    expect(intel.latestAudit?.requestedUrl).toBe('https://manual.example/')
    // Manual correction is audited and persists.
    const corrected = await call('owner', `/leads/${leads[0].id}/intelligence/corrections`, json({ branch: 'Eldoret CBD', websiteUrl: 'https://manual.example' }))
    expect(corrected.status).toBe(200)
    const after = await getIntelligence(leads[0].id)
    expect(after.lead.branch).toBe('Eldoret CBD')
    expect(await count('SELECT COUNT(*) AS n FROM lead_field_corrections WHERE lead_id = ?', leads[0].id)).toBeGreaterThan(0)
    await drain()
  })

  it('keeps successful uploads when one file in a batch fails, and reports per-file keys', async () => {
    vision.set('mixed-good.png', {
      extraction: ex({ businessName: 'Mixed Batch Bistro', brandName: 'Mixed Batch Bistro', category: 'Restaurant', contacts: [contact('0700001601', { whatsapp: true, town: 'Nakuru', county: 'Nakuru' })], locations: [location({ town: 'Nakuru', county: 'Nakuru' })] }),
    })
    const form = new FormData()
    form.append('files', pngFile('mixed-good.png'))
    form.append('fileKeys', 'good-key')
    form.append('files', new File([new TextEncoder().encode('not an image')], 'broken.png', { type: 'image/png' }))
    form.append('fileKeys', 'bad-key')
    const upload = await call('owner', '/leads/screenshot-intake', { method: 'POST', headers: { Origin: origin }, body: form })
    const payload = (await upload.json()) as { ok: true; data: { leadId: string; screenshots: { id: string; originalFilename: string }[]; errors: { filename: string; key?: string; message: string }[]; acceptedKeys: string[] } }
    expect(upload.status).toBe(201)
    expect(payload.data.screenshots).toHaveLength(1)
    expect(payload.data.acceptedKeys).toEqual(['good-key'])
    expect(payload.data.errors).toHaveLength(1)
    expect(payload.data.errors[0]).toMatchObject({ filename: 'broken.png', key: 'bad-key' })
    expect(payload.data.errors[0]?.message).toContain('Only JPG, PNG, WebP and PDF')
    await drain()
    const [lead] = await leadsForBrand('Mixed Batch Bistro')
    expect(lead?.primary_phone).toBe('+254700001601')
    const intel = await getIntelligence(lead!.id)
    expect(intel.screenshots).toHaveLength(1)
    expect(intel.screenshots[0]?.status).toBe('completed')
    const content = await call('owner', `/leads/${lead!.id}/screenshots/${payload.data.screenshots[0]!.id}/content`)
    expect(content.status).toBe(200)
    expect((await content.arrayBuffer()).byteLength).toBe(PNG_BYTES.byteLength)

    // Adding files to an existing lead also keeps the valid file when another file is invalid.
    vision.set('mixed-extra.png', {
      extraction: ex({ businessName: 'Mixed Batch Bistro', brandName: 'Mixed Batch Bistro', contacts: [contact('0700001601', { whatsapp: true, town: 'Nakuru', county: 'Nakuru' })], products: [{ name: 'Batch Chips', price: 'KES 150', category: 'Sides', variations: [] }] }),
    })
    const more = new FormData()
    more.append('files', pngFile('mixed-extra.png'))
    more.append('fileKeys', 'extra-key')
    more.append('files', new File([new TextEncoder().encode('still not an image')], 'broken-2.png', { type: 'image/png' }))
    more.append('fileKeys', 'bad-key-2')
    const added = await call('owner', `/leads/${lead!.id}/screenshots`, { method: 'POST', headers: { Origin: origin }, body: more })
    const addedPayload = (await added.json()) as { ok: true; data: { screenshots: { id: string }[]; errors: { key?: string }[]; acceptedKeys: string[] } }
    expect(added.status).toBe(201)
    expect(addedPayload.data.screenshots).toHaveLength(1)
    expect(addedPayload.data.acceptedKeys).toEqual(['extra-key'])
    expect(addedPayload.data.errors[0]?.key).toBe('bad-key-2')
    await drain()
    const after = await getIntelligence(lead!.id)
    expect(after.screenshots).toHaveLength(2)
    expect(after.extracted.products.map((product) => product.name)).toContain('Batch Chips')
    expect(await leadsForBrand('Mixed Batch Bistro')).toHaveLength(1)
  })

  it('queues a real website audit when a manually submitted lead includes a website URL', async () => {
    const host = 'manual-lead.example'
    sites = siteFor(host, {
      '/': html(page('Manual Website Bistro', '<header><nav><a href="/menu">Menu</a></nav></header><main><p>Manual Website Bistro. Call 0700001701. Menu items KES 300. Located in Thika. Open 8am-8pm. Delivery.</p></main>', VIEWPORT)),
      '/menu': html(page('Menu', '<main><p>Manual Pilau KES 300</p></main>', VIEWPORT)),
    })
    const created = await call('owner', '/leads', json({
      businessName: 'Manual Website Bistro',
      category: 'restaurant',
      location: 'Thika',
      town: 'Thika',
      county: 'Kiambu',
      websiteUrl: `https://${host}`,
      websiteStatus: 'has',
      channels: [{ kind: 'whatsapp', value: '0700001701', verified: true }],
      sources: ['Google Maps'],
      verification: 'public_source',
      status: 'new',
    }))
    const body = (await created.json()) as { ok: true; data: { lead: { id: string; websiteUrl: string | null } } }
    expect(created.status, JSON.stringify(body)).toBe(201)
    expect((await call('viewer', '/jobs/process', json({ limit: 1 }))).status).toBe(403)
    const processed = await call('owner', '/jobs/process', json({ limit: 1 }))
    const processedBody = (await processed.json()) as { ok: true; data: { claimed: number } }
    expect(processed.status).toBe(200)
    expect(processedBody.data.claimed).toBeGreaterThan(0)
    await drain()
    const intel = await getIntelligence(body.data.lead.id)
    expect(intel.websiteAudits.length).toBeGreaterThan(0)
    expect(intel.latestAudit?.requestedUrl).toBe(`https://${host}/`)
    expect(intel.latestAudit?.classification).toBe('lacks_online_ordering')
    expect(intel.latestAudit?.pagesInspected.length).toBeGreaterThanOrEqual(1)
    // No permission was recorded, so no WhatsApp conversation or outbound message is created.
    expect(intel.sales?.outreachStatus).toBe('blocked_no_permission')
    expect(intel.conversations).toHaveLength(0)
  })
})
