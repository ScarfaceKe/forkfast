import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { all, first, run } from '../src/server/db/client'
import { runMigrations } from '../src/server/db/migrator'
import { internalRoutes } from '../src/server/routes/internal'
import { createAdminRoutes } from '../src/server/routes/admin'
import { getBusinessProfile } from '../src/server/intelligence/repository'
import { runPreviewQualityChecks } from '../src/server/intelligence/quality'
import { getLead } from '../src/server/leads/repository'
import { getResearchJob, reportsForLead } from '../src/server/research/repository'
import { enqueueJob } from '../src/server/jobs/queue'
import * as demoRepo from '../src/server/demo/repository'
import type {
  BusinessProfileDto,
  IntelligenceDashboardResponse,
  IntakeResponse,
} from '../src/shared/intelligence'
import type { DemoContent, DemoCategoryKey } from '../src/shared/demo'
import { nowIso } from '../src/server/db/client'
import { createTestEnv, executionContext, type TestEnv } from './helpers'

// Focused acceptance tests for the autonomous business intelligence engine.
// Every test drives the real HTTP routes and the durable D1 job queue. Public
// sources are answered by a controlled fetch stub with realistic HTML/JSON-LD.

let context: TestEnv
const origin = 'https://sales.example'
const tickSecret = 'intelligence-tick-secret'

const owner = {
  id: 'admin-intel-owner',
  authSubject: 'sub-intel-owner',
  email: 'intel-owner@example.com',
  displayName: 'Intel Owner',
  role: 'owner' as const,
  status: 'active' as const,
  lastSeenAt: null,
}
const viewer = { ...owner, id: 'admin-intel-viewer', role: 'viewer' as const }

const baseEnv = () => ({ ...context.env, APP_ORIGIN: origin, JOBS_TICK_SECRET: tickSecret })

const routesFor = (access: 'owner' | 'viewer' | 'anonymous') =>
  createAdminRoutes({
    resolve: async () => {
      if (access === 'anonymous') return { status: 'anonymous' }
      return { status: 'authorized', admin: access === 'viewer' ? viewer : owner }
    },
  })

const call = (
  access: 'owner' | 'viewer' | 'anonymous',
  path: string,
  init: RequestInit = {},
  overrides: Record<string, unknown> = {},
) => routesFor(access).fetch(new Request(`${origin}${path}`, init), { ...baseEnv(), ...overrides }, executionContext)

const json = (body: unknown, method = 'POST', requestOrigin: string | null = origin) => ({
  method,
  headers: { 'Content-Type': 'application/json', ...(requestOrigin === null ? {} : { Origin: requestOrigin }) },
  body: JSON.stringify(body),
})

const tick = () =>
  internalRoutes.fetch(
    new Request(`${origin}/tick`, { method: 'POST', headers: { Authorization: `Bearer ${tickSecret}` } }),
    baseEnv(),
    executionContext,
  )

const db = () => context.env.DB!

const intake = async (body: Record<string, unknown>) => {
  const response = await call('owner', '/intelligence/intake', json(body))
  const payload = (await response.json().catch(() => null)) as
    | { ok: true; data: IntakeResponse }
    | { ok: false; error: { code: string; message: string } }
    | null
  return { response, payload }
}

const intakeOk = async (body: Record<string, unknown>): Promise<IntakeResponse> => {
  const { response, payload } = await intake(body)
  expect(response.status, JSON.stringify(payload)).toBe(201)
  if (!payload || !payload.ok) throw new Error('Intake did not return a lead.')
  return payload.data
}

const htmlResponse = (body: string, status = 200, contentType = 'text/html; charset=utf-8') =>
  new Response(body, { status, headers: { 'content-type': contentType } })

// Controllable public web used by the fetch stub.
let siteRouter: (url: URL) => Response | null = () => null

const htmlPage = (title: string, body: string, head = '') =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>${head}</head><body>${body}</body></html>`

const TIKTOK_HTML = htmlPage(
  'Mama Shawarma Kitengela (@mamashawarma) | TikTok',
  `<p>Mama Shawarma Kitengela. Shawarma and burgers, freshly made. Located in Kitengela. Delivery available. WhatsApp 254722111222 or call 0733111222.</p>
   <a href="https://wa.me/254722111222">WhatsApp us</a>
   <a href="tel:+254733111222">Call us</a>
   <img src="https://cdn.tiktok.example/mama-shawarma.jpg" alt="Shawarma wrap" />`,
  '<meta property="og:title" content="Mama Shawarma Kitengela (@mamashawarma)" /><meta property="og:description" content="Shawarma and burgers in Kitengela." />',
)

const INSTAGRAM_HTML = htmlPage(
  'Mama Cake Studio (@mamacakes) • Instagram photos and videos',
  `<p>Mama Cake Studio. Birthday cakes, cupcakes and custom cakes. Located in Kilimani. Call 0733444555.</p>
   <img src="https://cdn.instagram.example/cake.jpg" alt="Cake" />`,
)

const MAPS_HTML = htmlPage(
  "Njeri's Nyama Choma - Google Maps",
  `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Restaurant","name":"Njeri's Nyama Choma","servesCuisine":"Nyama choma","telephone":"+254 722 333 444","address":{"@type":"PostalAddress","streetAddress":"Kenyatta Avenue","addressLocality":"Nakuru","addressCountry":"KE"},"geo":{"latitude":-0.3031,"longitude":36.08},"openingHours":"Mo-Su 10:00-22:00"}</script>
   <p>Nyama choma grilled over charcoal. Located in Nakuru.</p>`,
)

const realFetch = globalThis.fetch

beforeAll(async () => {
  context = await createTestEnv()
  await runMigrations(db())
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    let url: URL
    try {
      url = new URL(raw)
    } catch {
      return htmlResponse('bad url', 400, 'text/plain')
    }
    const routed = siteRouter(url)
    if (routed) return routed
    if (url.hostname.endsWith('duckduckgo.com')) return htmlResponse('{}', 200, 'application/json')
    return htmlResponse('not found', 404, 'text/plain')
  }) as typeof fetch
  // Generous limits for the test run; the defaults stay conservative in production.
  const settings = await call('owner', '/intelligence/settings', json({ dailyResearchLimit: 100, maxJobsPerTick: 10 }, 'PATCH'))
  expect(settings.status).toBe(200)
})

beforeEach(() => {
  siteRouter = () => null
})

afterAll(async () => {
  globalThis.fetch = realFetch
  await context.dispose()
})

const makeSchedulerDue = () =>
  run(
    db(),
    "UPDATE jobs SET run_at = ? WHERE type = 'intelligence.scheduler' AND status = 'queued'",
    new Date(Date.now() - 5_000).toISOString(),
  )

const countRows = async (sql: string, ...params: unknown[]): Promise<number> => {
  const row = await first<{ n: number }>(db(), sql, ...params)
  return row?.n ?? 0
}

describe('intelligent intake: one flexible entry point', () => {
  it('refuses anonymous, read-only and cross-site submissions, and requires one starting point', async () => {
    expect((await call('anonymous', '/intelligence/intake', json({ tiktok: 'x' }))).status).toBe(401)
    expect((await call('viewer', '/intelligence/intake', json({ tiktok: 'x' }))).status).toBe(403)
    expect((await call('owner', '/intelligence/intake', json({ tiktok: 'x' }, 'POST', 'https://evil.example'))).status).toBe(403)

    const empty = await intake({})
    expect(empty.response.status).toBe(422)
    expect(empty.payload && !empty.payload.ok && empty.payload.error.code).toBe('starting_point_required')
  })

  it('accepts a TikTok-only lead and investigates it independently', async () => {
    siteRouter = (url) => (url.hostname.endsWith('tiktok.com') ? htmlResponse(TIKTOK_HTML) : null)
    const created = await intakeOk({ tiktok: 'https://www.tiktok.com/@mamashawarma' })
    expect(created.merged).toBe(false)
    expect(created.researchQueued).toBe(true)
    expect(created.startingPoint).toContain('TikTok profile')

    await makeSchedulerDue()
    const tickResponse = await tick()
    expect(tickResponse.status).toBe(200)

    const profile = await getBusinessProfile(db(), created.leadId)
    expect(profile).not.toBeNull()
    expect(profile!.qualification).toBe('qualified')
    expect(profile!.identityName).toBe('Mama Shawarma Kitengela')
    expect(profile!.confirmedProducts.map((p) => p.name)).toEqual(expect.arrayContaining(['Shawarma', 'Burgers']))
    expect(profile!.location.town?.value).toBe('Kitengela')
    expect(profile!.contacts.some((c) => c.kind === 'whatsapp' && c.normalized === '+254722111222')).toBe(true)
    expect(profile!.contacts.some((c) => c.kind === 'phone' && c.normalized === '+254733111222')).toBe(true)
    expect(profile!.brand.images.length).toBeGreaterThan(0)

    // Evidence is recorded with source, date, value and verification status.
    const reports = await reportsForLead(db(), created.leadId)
    expect(reports).toHaveLength(1)
    const report = reports[0]
    expect(report.findings.some((f) => f.key === 'product_shawarma' && f.value === 'Shawarma' && f.verificationStatus === 'strongly_supported')).toBe(true)
    expect(report.sources.some((s) => s.sourceType === 'social_media' && s.url?.includes('tiktok.com') && s.evidence.includes('HTTP 200'))).toBe(true)
    expect(report.findings.every((f) => Boolean(f.researchDate))).toBe(true)
    const fetchLog = await all<{ status: string; host: string; source_type: string }>(
      db(),
      'SELECT status, host, source_type FROM source_fetches WHERE lead_id = ?',
      created.leadId,
    )
    expect(fetchLog.some((row) => row.status === 'ok' && row.source_type === 'social_media' && row.host.includes('tiktok'))).toBe(true)

    // A shawarma-focused preview is generated automatically and passes QC.
    const previews = await demoRepo.previewsForLead(db(), created.leadId)
    expect(previews).toHaveLength(1)
    const preview = previews[0]
    expect(preview.source).toBe('intelligence')
    expect(preview.status).toBe('pending_review')
    expect(preview.quality_status).toBe('passed')
    expect(preview.category).toBe('shawarma')
    expect(preview.preview_url).toMatch(/^\/demo\/[a-zA-Z0-9-]+$/)
    const content = JSON.parse(preview.content) as DemoContent
    expect(content.businessName).toBe('Mama Shawarma Kitengela')
    expect(content.products.map((p) => p.name)).toEqual(expect.arrayContaining(['Shawarma', 'Burgers']))
    expect(content.location).toContain('Kitengela')
    expect(content.contactPhone).toBe('+254722111222')
    const qc = await countRows('SELECT COUNT(*) AS n FROM preview_quality_checks WHERE preview_id = ? AND passed = 1', preview.id)
    expect(qc).toBe(1)
  })

  it('accepts an Instagram-only cake studio and chooses the cake template and enquiry form', async () => {
    siteRouter = (url) => (url.hostname.endsWith('instagram.com') ? htmlResponse(INSTAGRAM_HTML) : null)
    const created = await intakeOk({ instagram: 'https://www.instagram.com/mamacakes/' })
    await makeSchedulerDue()
    expect((await tick()).status).toBe(200)

    const profile = await getBusinessProfile(db(), created.leadId)
    expect(profile!.qualification).toBe('qualified')
    expect(profile!.identityName).toBe('Mama Cake Studio')
    expect(profile!.demoCategory).toBe('cake-studio')
    expect(profile!.confirmedProducts.map((p) => p.name)).toEqual(expect.arrayContaining(['Cakes', 'Cupcakes']))
    expect(profile!.location.town?.value).toBe('Kilimani')

    const previews = await demoRepo.previewsForLead(db(), created.leadId)
    expect(previews).toHaveLength(1)
    expect(previews[0].category).toBe('cake-studio')
    expect(previews[0].status).toBe('pending_review')
    expect((JSON.parse(previews[0].content) as DemoContent).customCakeForm).toBe(true)
  })

  it('accepts a Google Maps-only listing and reads structured location and contact data', async () => {
    siteRouter = (url) => (url.hostname.includes('google.com') ? htmlResponse(MAPS_HTML) : null)
    const created = await intakeOk({ mapsUrl: 'https://maps.google.com/?cid=1234567890' })
    expect(created.startingPoint).toContain('Google Maps link')
    await makeSchedulerDue()
    expect((await tick()).status).toBe(200)

    const profile = await getBusinessProfile(db(), created.leadId)
    expect(profile!.qualification).toBe('qualified')
    expect(profile!.identityName).toBe("Njeri's Nyama Choma")
    expect(profile!.demoCategory).toBe('nyama-choma')
    expect(profile!.location.town?.value).toBe('Nakuru')
    expect(profile!.location.address?.value).toBe('Kenyatta Avenue')
    expect(profile!.location.coordinates?.latitude).toBeCloseTo(-0.3031)
    expect(profile!.contacts.some((c) => c.kind === 'phone' && c.normalized === '+254722333444')).toBe(true)
    const previews = await demoRepo.previewsForLead(db(), created.leadId)
    expect(previews).toHaveLength(1)
    expect(previews[0].category).toBe('nyama-choma')
    expect(previews[0].status).toBe('pending_review')
  })

  it('accepts a business name and phone number without inventing missing facts', async () => {
    const created = await intakeOk({ businessName: 'Ushindi Fast Foods', phone: '0711000111' })
    expect(created.startingPoint).toContain('Phone number')
    await makeSchedulerDue()
    expect((await tick()).status).toBe(200)

    const profile = await getBusinessProfile(db(), created.leadId)
    expect(profile!.qualification).toBe('needs_more_research')
    expect(profile!.qualificationReason).toContain('No products were confirmed')
    expect(profile!.identityName).toBe('Ushindi Fast Foods')
    expect(profile!.confirmedProducts).toHaveLength(0)
    expect(profile!.location.town).toBeUndefined()
    expect(profile!.contacts.some((c) => c.kind === 'phone' && c.normalized === '+254711000111')).toBe(true)
    expect(await demoRepo.previewsForLead(db(), created.leadId)).toHaveLength(0)
  })

  it('accepts a rough product description only and identifies what the business sells', async () => {
    const created = await intakeOk({ description: 'We sell shawarma, chips and chicken.' })
    expect(created.startingPoint).toContain('Product description')
    await makeSchedulerDue()
    expect((await tick()).status).toBe(200)

    const profile = await getBusinessProfile(db(), created.leadId)
    expect(profile!.qualification).toBe('needs_more_research')
    expect(profile!.qualificationReason).toContain('identity is not established')
    expect(profile!.confirmedProducts.map((p) => p.name)).toEqual(expect.arrayContaining(['Shawarma', 'Chips / Fries', 'Chicken']))
    expect(profile!.allProducts).toEqual(expect.arrayContaining(['Shawarma', 'Chips / Fries', 'Chicken']))
    expect(await demoRepo.previewsForLead(db(), created.leadId)).toHaveLength(0)
  })

  it('merges later information into an existing lead and detects possible duplicates', async () => {
    const first = await intakeOk({
      businessName: 'Merge Target Cafe',
      town: 'Karen',
      whatsapp: '0700111222',
      description: 'Coffee and cakes in Karen.',
    })
    const second = await intake({ whatsapp: '0700111222', description: 'Also sells pastries.' })
    expect(second.response.status).toBe(200)
    const secondPayload = second.payload
    expect(secondPayload && secondPayload.ok && secondPayload.data.merged).toBe(true)
    expect(secondPayload && secondPayload.ok && secondPayload.data.leadId).toBe(first.leadId)
    expect(await countRows("SELECT COUNT(*) AS n FROM leads WHERE name_key = 'merge target cafe'")).toBe(1)
    const lead = await getLead(db(), first.leadId)
    expect(lead!.description).toContain('Also sells pastries')
    expect(await countRows('SELECT COUNT(*) AS n FROM intake_submissions WHERE lead_id = ?', first.leadId)).toBe(2)

    const dupFirst = await intakeOk({
      businessName: 'Thika Family Diner',
      town: 'Thika',
      whatsapp: '0700111333',
    })
    const dupSecond = await intake({
      businessName: 'Thika Family Diner',
      town: 'Thika',
      whatsapp: '0700111444',
    })
    expect(dupSecond.response.status).toBe(409)
    expect(dupSecond.payload && !dupSecond.payload.ok && dupSecond.payload.error.code).toBe('possible_duplicate')
    void dupFirst

    const acknowledged = await intake({
      businessName: 'Thika Family Diner',
      town: 'Thika',
      whatsapp: '0700111444',
      duplicateAcknowledged: true,
    })
    expect(acknowledged.response.status).toBe(201)
    expect(acknowledged.payload && acknowledged.payload.ok && acknowledged.payload.data.merged).toBe(false)
  })
})

describe('research quality, evidence and qualification decisions', () => {
  it('generates a multi-product preview, attaches the link to drafts and enforces permission', async () => {
    // Turn on approved communication preparation. Permission is still absent.
    const enabled = await call('owner', '/intelligence/settings', json({ autoCommunicationEnabled: true }, 'PATCH'))
    expect(enabled.status).toBe(200)

    const created = await intakeOk({
      businessName: 'Kilimani Grill House',
      town: 'Kilimani',
      location: 'Kilimani',
      whatsapp: '0722999888',
      email: 'hello@kilimanigrill.example',
      description: 'We sell shawarma, burgers, chips, chicken and drinks.',
    })
    await makeSchedulerDue()
    expect((await tick()).status).toBe(200)

    const profile = await getBusinessProfile(db(), created.leadId)
    expect(profile!.qualification).toBe('qualified')
    expect(profile!.allProducts).toEqual(expect.arrayContaining(['Shawarma', 'Burgers', 'Chips / Fries', 'Chicken', 'Drinks and juices']))

    const previews = await demoRepo.previewsForLead(db(), created.leadId)
    expect(previews).toHaveLength(1)
    const preview = previews[0]
    expect(preview.status).toBe('pending_review')
    expect(preview.quality_status).toBe('passed')
    const content = JSON.parse(preview.content) as DemoContent
    expect(content.products.map((p) => p.name)).toEqual(expect.arrayContaining(['Shawarma', 'Burgers', 'Chips / Fries', 'Chicken', 'Drinks and juices']))

    // The preview link was added to the report drafts.
    const drafts = await all<{ channel: string; body: string; status: string }>(
      db(),
      'SELECT rd.channel, rd.body, rd.status FROM research_drafts rd JOIN research_reports rr ON rr.id = rd.report_id WHERE rr.lead_id = ?',
      created.leadId,
    )
    expect(drafts.length).toBe(5)
    const contactDrafts = drafts.filter((draft) => ['whatsapp', 'email', 'follow_up'].includes(draft.channel))
    expect(contactDrafts.length).toBe(3)
    expect(contactDrafts.every((draft) => draft.body.includes(preview.preview_url))).toBe(true)
    expect(drafts.every((draft) => draft.status === 'not_authorized')).toBe(true)

    // No communication was prepared in the email or WhatsApp systems because
    // no permission is documented. Nothing was sent either.
    expect(await countRows('SELECT COUNT(*) AS n FROM email_conversations WHERE lead_id = ?', created.leadId)).toBe(0)
    expect(await countRows('SELECT COUNT(*) AS n FROM whatsapp_conversations WHERE lead_id = ?', created.leadId)).toBe(0)
    const audit = await first<{ outcome: string }>(
      db(),
      "SELECT outcome FROM audit_log WHERE action = 'intelligence.communication_drafts_prepared' AND entity_id = ? ORDER BY created_at DESC LIMIT 1",
      created.leadId,
    )
    expect(audit).toBeNull()

    await call('owner', '/intelligence/settings', json({ autoCommunicationEnabled: false }, 'PATCH'))
  })

  it('records conflicting location evidence without choosing silently and stops the preview', async () => {
    siteRouter = (url) =>
      url.hostname === 'conflict.example'
        ? htmlResponse(htmlPage('Savanna Grills', '<p>Shawarma and burgers. Located in Westlands. Call 0712345678.</p>'))
        : null
    const created = await intakeOk({
      businessName: 'Savanna Grills',
      websiteUrl: 'https://conflict.example/',
      town: 'Nakuru',
      description: 'Shawarma.',
    })
    await makeSchedulerDue()
    expect((await tick()).status).toBe(200)

    const profile = await getBusinessProfile(db(), created.leadId)
    expect(profile!.qualification).toBe('needs_clarification')
    expect(profile!.conflicts.map((entry) => entry.field)).toContain('town')
    expect(profile!.conflicts[0].values.map((entry) => entry.value)).toEqual(expect.arrayContaining(['Nakuru', 'Westlands']))
    expect(profile!.location.town).toBeUndefined()
    expect(await demoRepo.previewsForLead(db(), created.leadId)).toHaveLength(0)

    const reports = await reportsForLead(db(), created.leadId)
    const conflictFinding = reports[0].findings.find((f) => f.key === 'conflicting_town')
    expect(conflictFinding?.verificationStatus).toBe('conflicting')
    expect(conflictFinding?.conflictNote).toContain('Nakuru')
    expect(conflictFinding?.conflictNote).toContain('Westlands')
  })

  it('records an inaccessible social profile as a limitation and invents nothing', async () => {
    const blockedHtml = htmlPage('Login • Instagram', '<p>Please log in to continue.</p>')
    siteRouter = (url) =>
      url.hostname.endsWith('instagram.com') ? htmlResponse(blockedHtml, 403) : null
    const created = await intakeOk({ instagram: 'https://www.instagram.com/hidden.eatery/' })
    await makeSchedulerDue()
    expect((await tick()).status).toBe(200)

    const profile = await getBusinessProfile(db(), created.leadId)
    expect(profile!.qualification).toBe('needs_more_research')
    expect(profile!.confirmedProducts).toHaveLength(0)
    expect(profile!.contacts).toHaveLength(0)
    expect(profile!.location.town).toBeUndefined()
    const failures = (profile!.summary.sourceFailures as string[]) ?? []
    expect(failures.some((note) => note.includes('Instagram profile') && note.includes('refused'))).toBe(true)

    const fetchLog = await all<{ status: string; http_status: number | null }>(
      db(),
      "SELECT status, http_status FROM source_fetches WHERE lead_id = ? AND host LIKE '%instagram%'",
      created.leadId,
    )
    expect(fetchLog.some((row) => row.status === 'blocked' && row.http_status === 403)).toBe(true)

    const report = (await reportsForLead(db(), created.leadId))[0]
    expect(report.findings.some((f) => f.key.startsWith('source_inaccessible_') && f.kind === 'missing')).toBe(true)
    expect(report.sources.some((s) => s.sourceType === 'social_media' && s.evidence.includes('HTTP 403'))).toBe(true)
    expect(await demoRepo.previewsForLead(db(), created.leadId)).toHaveLength(0)
  })

  it('keeps a business needing more research when no contact channel can be found', async () => {
    siteRouter = (url) =>
      url.hostname === 'nocontact.example'
        ? htmlResponse(htmlPage('Aroma Bistro', '<p>Pilau and chapati. Located in Thika.</p>'))
        : null
    const created = await intakeOk({ websiteUrl: 'https://nocontact.example/' })
    await makeSchedulerDue()
    expect((await tick()).status).toBe(200)

    const profile = await getBusinessProfile(db(), created.leadId)
    expect(profile!.identityName).toBe('Aroma Bistro')
    expect(profile!.confirmedProducts.map((p) => p.name)).toEqual(expect.arrayContaining(['Rice dishes', 'Chapati and wraps']))
    expect(profile!.location.town?.value).toBe('Thika')
    expect(profile!.contacts).toHaveLength(0)
    expect(profile!.qualification).toBe('needs_more_research')
    expect(profile!.qualificationReason).toContain('No contact channel was found')
    expect(await demoRepo.previewsForLead(db(), created.leadId)).toHaveLength(0)
  })

  it('flags true preview quality issues without inventing fixes', async () => {
    const created = await intakeOk({ businessName: 'QC Test Place', description: 'burgers', whatsapp: '0700111777' })
    const lead = await getLead(db(), created.leadId)
    expect(lead).not.toBeNull()

    const profile: BusinessProfileDto = {
      leadId: created.leadId,
      qualification: 'qualified',
      qualificationReason: 'Test profile.',
      identityName: 'QC Test Place',
      identitySource: 'administrator record',
      identityConfidence: 'high',
      category: null,
      demoCategory: 'chicken',
      confirmedProducts: [{ name: 'Burgers', evidence: 'Recorded in test.', sourceUrl: null, verification: 'strongly_supported' }],
      inferredProducts: [],
      allProducts: ['Burgers'],
      location: {},
      contacts: [],
      brand: { logoUrl: null, imageUrl: null, colors: [], images: [], websiteQuality: '', orderingExperience: 'unknown', improvements: [], sourceUrls: [] },
      summary: {},
      confidence: 'medium',
      qualityScore: 60,
      uncertainFindings: [],
      conflicts: [],
      latestReportId: null,
      researchJobId: null,
      researchedAt: null,
      nextResearchAt: null,
      updatedAt: nowIso(),
    }
    const content: DemoContent = {
      businessName: 'QC Test Place',
      category: 'shawarma',
      tagline: 'Order online',
      heroImage: 'https://cdn.example/unrelated.jpg',
      about: 'An award-winning shawarma shop.',
      products: [{ name: 'Unknown Dish', description: '', price: -50, image: 'not-a-url' }],
      contactPhone: '0700000000',
      location: 'Fake Town',
      deliveryNote: '',
      customCakeForm: false,
    }
    const preview = {
      id: 'preview-qc-test',
      lead_id: created.leadId,
      template_key: 'forkfast-core',
      template_version: 1,
      category: 'shawarma' as DemoCategoryKey,
      theme: 'chocolate-sand',
      business_name: 'QC Test Place',
      content: JSON.stringify(content),
      status: 'draft',
      preview_url: '/demo/preview-qc-test',
      approved_by: null,
      approved_at: null,
      purchased_at: null,
      source: 'intelligence',
      quality_status: 'unchecked',
      created_by: 'system',
      created_at: nowIso(),
      updated_at: nowIso(),
    }
    const result = await runPreviewQualityChecks(db(), preview, profile, lead!)
    expect(result.passed).toBe(false)
    const failed = result.checks.filter((check) => !check.passed).map((check) => check.key)
    expect(failed).toEqual(
      expect.arrayContaining([
        'product_accuracy',
        'category_accuracy',
        'location_accuracy',
        'contact_accuracy',
        'image_relevance',
        'no_broken_images',
        'no_invented_claims',
      ]),
    )
    expect(result.issues.join(' | ')).toContain('award-winning')
  })
})

describe('durable scheduler, retries and operation without the dashboard', () => {
  it('recovers a failed research job after a restart and keeps its own wake-up queued', async () => {
    const created = await intakeOk({
      businessName: 'Retry Grill',
      town: 'Karen',
      whatsapp: '0700111555',
      description: 'Nyama choma in Karen.',
    })
    const now = nowIso()
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString()
    // Simulate a worker that died mid-run: its queue job is gone and the
    // research request is left failed with attempts below the limit.
    await run(
      db(),
      "UPDATE jobs SET status = 'canceled', finished_at = ?, updated_at = ? WHERE type = 'research.run' AND status = 'queued' AND json_extract(payload, '$.leadId') = ?",
      now,
      now,
      created.leadId,
    )
    await run(
      db(),
      "UPDATE research_jobs SET status = 'failed', attempts = 1, error = 'Temporary source outage', updated_at = ? WHERE lead_id = ?",
      hourAgo,
      created.leadId,
    )

    await makeSchedulerDue()
    const firstTick = await tick()
    expect(firstTick.status).toBe(200)
    // No dashboard was opened. The scheduler requeued the failed research job.
    const retriedJob = await first<{ status: string }>(db(), 'SELECT status FROM research_jobs WHERE lead_id = ?', created.leadId)
    expect(retriedJob?.status).toBe('queued')

    // A second worker pass runs the requeued research and finishes it.
    expect((await tick()).status).toBe(200)
    const doneJob = await first<{ status: string; report_id: string | null }>(
      db(),
      'SELECT status, report_id FROM research_jobs WHERE lead_id = ?',
      created.leadId,
    )
    expect(doneJob?.status).toBe('awaiting_review')
    expect(doneJob?.report_id).toBeTruthy()
    const profile = await getBusinessProfile(db(), created.leadId)
    expect(profile!.qualification).toBe('qualified')
    expect(await demoRepo.previewsForLead(db(), created.leadId)).toHaveLength(1)

    // The scheduler chained its next wake-up into the durable queue.
    const nextScheduler = await first<{ run_at: string }>(
      db(),
      "SELECT run_at FROM jobs WHERE type = 'intelligence.scheduler' AND status = 'queued' ORDER BY run_at ASC LIMIT 1",
    )
    expect(nextScheduler).not.toBeNull()
    expect(Date.parse(nextScheduler!.run_at)).toBeGreaterThan(Date.now() - 60_000)
  })

  it('stops retrying an exhausted failed job until an administrator retries it', async () => {
    const created = await intakeOk({
      businessName: 'Exhausted Eatery',
      town: 'Karen',
      whatsapp: '0700111666',
      description: 'Pizza and drinks in Karen.',
    })
    const now = nowIso()
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString()
    await run(
      db(),
      "UPDATE jobs SET status = 'canceled', finished_at = ?, updated_at = ? WHERE type = 'research.run' AND status = 'queued' AND json_extract(payload, '$.leadId') = ?",
      now,
      now,
      created.leadId,
    )
    await run(
      db(),
      "UPDATE research_jobs SET status = 'failed', attempts = 3, max_attempts = 3, error = 'Permanent failure in test', updated_at = ? WHERE lead_id = ?",
      hourAgo,
      created.leadId,
    )
    await makeSchedulerDue()
    expect((await tick()).status).toBe(200)
    const stillFailed = await first<{ status: string }>(db(), 'SELECT status FROM research_jobs WHERE lead_id = ?', created.leadId)
    expect(stillFailed?.status).toBe('failed')
    expect(
      await countRows(
        "SELECT COUNT(*) AS n FROM jobs WHERE type = 'research.run' AND status = 'queued' AND json_extract(payload, '$.leadId') = ?",
        created.leadId,
      ),
    ).toBe(0)

    const retryResponse = await call('owner', '/intelligence/retry-failed', json({}))
    expect(retryResponse.status).toBe(200)
    const retryBody = (await retryResponse.json()) as { data: { retried: number } }
    expect(retryBody.data.retried).toBeGreaterThanOrEqual(1)
    const requeued = await first<{ status: string; attempts: number }>(
      db(),
      'SELECT status, attempts FROM research_jobs WHERE lead_id = ?',
      created.leadId,
    )
    expect(requeued?.status).toBe('queued')
    expect(requeued?.attempts).toBe(0)

    expect((await tick()).status).toBe(200)
    const finished = await getResearchJob(db(), (await first<{ id: string }>(db(), 'SELECT id FROM research_jobs WHERE lead_id = ?', created.leadId))!.id)
    expect(finished?.status).toBe('awaiting_review')
    const profile = await getBusinessProfile(db(), created.leadId)
    expect(profile!.qualification).toBe('qualified')
  })

    it('works while the dashboard is closed and the queue consumes only durable rows', async () => {
    const created = await intakeOk({
      businessName: 'Closed Dashboard Cafe',
      town: 'Karen',
      whatsapp: '0700111888',
      description: 'Coffee and cakes in Karen.',
    })
    // Nothing calls the dashboard in this test. Only the internal tick endpoint
    // runs, exactly like an external scheduler would call it.
    await makeSchedulerDue()
    expect((await tick()).status).toBe(200)
    const job = await first<{ status: string }>(db(), 'SELECT status FROM research_jobs WHERE lead_id = ?', created.leadId)
    expect(job?.status).toBe('awaiting_review')
    expect(await demoRepo.previewsForLead(db(), created.leadId)).toHaveLength(1)

    // Repeated ticks do not duplicate reports or re-research unchanged data.
    await makeSchedulerDue()
    expect((await tick()).status).toBe(200)
    expect(await countRows('SELECT COUNT(*) AS n FROM research_reports WHERE lead_id = ?', created.leadId)).toBe(1)
    expect(await countRows('SELECT COUNT(*) AS n FROM demo_previews WHERE lead_id = ?', created.leadId)).toBe(1)
  })
})

describe('scheduler stall protection', () => {
  it('does not stall the scheduler when the tick hits its job limit', async () => {
    // One new research job per scheduler run.
    expect((await call('owner', '/intelligence/settings', json({ maxJobsPerTick: 1 }, 'PATCH'))).status).toBe(200)

    const firstLead = await intakeOk({
      businessName: 'Tick Limit Grill',
      town: 'Karen',
      whatsapp: '0700111991',
      description: 'Burgers and chips in Karen.',
    })
    const secondLead = await intakeOk({
      businessName: 'Tick Limit Cafe',
      town: 'Karen',
      whatsapp: '0700111992',
      description: 'Coffee and cakes in Karen.',
    })
    // Make the two leads look like due re-checks without an active request.
    await run(db(), 'DELETE FROM research_jobs WHERE lead_id IN (?, ?)', firstLead.leadId, secondLead.leadId)
    await run(
      db(),
      "UPDATE jobs SET status = 'canceled', finished_at = ? WHERE type = 'research.run' AND status = 'queued' AND json_extract(payload, '$.leadId') IN (?, ?)",
      nowIso(),
      firstLead.leadId,
      secondLead.leadId,
    )

    // Fill the next tick past its limit of 10 jobs with cheap higher-priority work.
    for (let i = 0; i < 12; i += 1) {
      await enqueueJob(db(), {
        type: 'system.noop',
        payload: { i },
        idempotencyKey: `stall-test-${Date.now()}-${i}`,
        maxAttempts: 1,
        priority: 1,
        createdBy: 'test',
      })
    }

    await makeSchedulerDue()
    expect((await tick()).status).toBe(200)

    // The busy tick did not reach the scheduler, but its wake-up is still queued.
    expect(
      await countRows("SELECT COUNT(*) AS n FROM jobs WHERE type = 'intelligence.scheduler' AND status = 'queued'"),
    ).toBeGreaterThanOrEqual(1)
    expect(
      await countRows(
        'SELECT COUNT(*) AS n FROM research_jobs WHERE lead_id IN (?, ?)',
        firstLead.leadId,
        secondLead.leadId,
      ),
    ).toBe(0)

    // The next tick works through the rest and runs the scheduler.
    expect((await tick()).status).toBe(200)
    const queuedResearch = await countRows(
      "SELECT COUNT(*) AS n FROM research_jobs WHERE lead_id IN (?, ?) AND status IN ('queued', 'running')",
      firstLead.leadId,
      secondLead.leadId,
    )
    expect(queuedResearch).toBe(1)
    expect(
      await countRows("SELECT COUNT(*) AS n FROM jobs WHERE type = 'intelligence.scheduler' AND status = 'queued'"),
    ).toBeGreaterThanOrEqual(1)

    // Both leads are researched on later passes; the wake-up chain stays alive.
    await call('owner', '/intelligence/settings', json({ maxJobsPerTick: 10 }, 'PATCH'))
    await makeSchedulerDue()
    expect((await tick()).status).toBe(200)
    expect((await tick()).status).toBe(200)
    await makeSchedulerDue()
    expect((await tick()).status).toBe(200)
    expect((await tick()).status).toBe(200)
    const firstStatus = await first<{ status: string }>(db(), 'SELECT status FROM research_jobs WHERE lead_id = ?', firstLead.leadId)
    const secondStatus = await first<{ status: string }>(db(), 'SELECT status FROM research_jobs WHERE lead_id = ?', secondLead.leadId)
    expect([firstStatus?.status, secondStatus?.status]).toEqual(['awaiting_review', 'awaiting_review'])
    expect(
      await countRows("SELECT COUNT(*) AS n FROM jobs WHERE type = 'intelligence.scheduler' AND status = 'queued'"),
    ).toBeGreaterThanOrEqual(1)
  })
})

describe('control centre: dashboard, settings and corrections', () => {
  it('protects the dashboard and reports the live engine state', async () => {
    expect((await call('anonymous', '/intelligence/dashboard')).status).toBe(401)
    const response = await call('viewer', '/intelligence/dashboard')
    expect(response.status).toBe(200)
    const body = (await response.json()) as { ok: true; data: IntelligenceDashboardResponse }
    expect(body.ok).toBe(true)
    expect(body.data.settings.engineEnabled).toBe(true)
    expect(body.data.counts.discovered).toBeGreaterThanOrEqual(1)
    expect(body.data.engine.workerMode).toContain('tick')
  })

  it('validates settings, pauses and resumes the engine without losing the chain', async () => {
    expect((await call('owner', '/intelligence/settings', json({ maxJobsPerTick: 0 }, 'PATCH'))).status).toBe(422)
    expect((await call('viewer', '/intelligence/settings', json({ engineEnabled: false }, 'PATCH'))).status).toBe(403)

    const paused = await call('owner', '/intelligence/settings', json({ engineEnabled: false }, 'PATCH'))
    expect(paused.status).toBe(200)
    const pausedBody = (await paused.json()) as { ok: true; data: { settings: { engineEnabled: boolean } } }
    expect(pausedBody.data.settings.engineEnabled).toBe(false)

    await makeSchedulerDue()
    expect((await tick()).status).toBe(200)

    const resumed = await call('owner', '/intelligence/settings', json({ engineEnabled: true }, 'PATCH'))
    expect(resumed.status).toBe(200)
    const resumedBody = (await resumed.json()) as { ok: true; data: { settings: { engineEnabled: boolean } } }
    expect(resumedBody.data.settings.engineEnabled).toBe(true)
    // The chain is alive after resume: at least one scheduler wake-up is queued or running.
    expect(
      await countRows("SELECT COUNT(*) AS n FROM jobs WHERE type = 'intelligence.scheduler' AND status IN ('queued', 'running')"),
    ).toBeGreaterThanOrEqual(1)
  })

  it('records corrections and excludes a business from further work', async () => {
    const created = await intakeOk({
      businessName: 'Correction Target Cafe',
      town: 'Karen',
      whatsapp: '0700999003',
      description: 'Coffee and cakes in Karen.',
    })
    await makeSchedulerDue()
    expect((await tick()).status).toBe(200)

    expect((await call('viewer', `/intelligence/leads/${created.leadId}/corrections`, json({ businessName: 'Nope' }))).status).toBe(403)
    expect((await call('owner', `/intelligence/leads/${created.leadId}/corrections`, json({}))).status).toBe(422)

    const corrected = await call(
      'owner',
      `/intelligence/leads/${created.leadId}/corrections`,
      json({ businessName: 'Corrected Target Cafe', town: 'Kilimani' }),
    )
    expect(corrected.status).toBe(200)
    const lead = await getLead(db(), created.leadId)
    expect(lead?.businessName).toBe('Corrected Target Cafe')
    expect(lead?.town).toBe('Kilimani')
    expect(
      await countRows(
        "SELECT COUNT(*) AS n FROM research_outcomes WHERE lead_id = ? AND outcome_type = 'admin_correction'",
        created.leadId,
      ),
    ).toBe(1)

    const excluded = await call('owner', `/intelligence/leads/${created.leadId}/exclude`, json({ reason: 'Test exclusion' }))
    expect(excluded.status).toBe(200)
    const archived = await first<{ archived_at: string | null; status: string }>(
      db(),
      'SELECT archived_at, status FROM leads WHERE id = ?',
      created.leadId,
    )
    expect(archived?.archived_at).toBeTruthy()
    expect(archived?.status).toBe('archived')
  })
})
