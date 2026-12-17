import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { all } from '../src/server/db/client'
import { runMigrations } from '../src/server/db/migrator'
import { internalRoutes } from '../src/server/routes/internal'
import { createAdminRoutes } from '../src/server/routes/admin'
import { profileFor, resolveOrdering } from '../src/server/research/knowledge'
import type { LeadDetail } from '../src/shared/leads'
import type { ResearchJobDetailResponse } from '../src/shared/research'
import { createTestEnv, executionContext, type TestEnv } from './helpers'

// Full research pipeline for the four food-business families the sales team
// works with, plus the hybrid cake studio that sells both ready-made cakes and
// made-to-order commissions. Every case uses the SAME lead table, the SAME
// research request, the SAME job type and the SAME report endpoint: category is
// data, never a separate application or research system.

let context: TestEnv
const origin = 'https://sales.example'
const tickSecret = 'foods-tick-secret'

const admin = {
  id: 'admin-foods',
  authSubject: 'sub-foods',
  email: 'foods@example.com',
  displayName: 'Foods Admin',
  role: 'owner' as const,
  status: 'active' as const,
  lastSeenAt: null,
}

const baseEnv = () => ({ ...context.env, APP_ORIGIN: origin, JOBS_TICK_SECRET: tickSecret })

const routes = createAdminRoutes({
  resolve: async () => ({ status: 'authorized', admin }),
})

const call = (path: string, init: RequestInit = {}) =>
  routes.fetch(new Request(`${origin}${path}`, init), baseEnv(), executionContext)

const json = (body: unknown) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Origin: origin },
  body: JSON.stringify(body),
})

const tick = () =>
  internalRoutes.fetch(
    new Request(`${origin}/tick`, { method: 'POST', headers: { Authorization: `Bearer ${tickSecret}` } }),
    baseEnv(),
    executionContext,
  )

let phoneCounter = 0
const nextPhone = () => {
  phoneCounter += 1
  return `0722${String(100000 + phoneCounter)}`
}

async function createLead(body: Record<string, unknown>): Promise<string> {
  const response = await call(
    '/leads',
    json({
      businessName: 'Pipeline Kitchen',
      category: 'other',
      location: 'Nairobi',
      town: 'Nairobi',
      county: 'Nairobi',
      businessModel: 'ready_made',
      offerings: [],
      channels: [{ kind: 'whatsapp', value: nextPhone(), verified: true }],
      sources: ['Physical visit'],
      verification: 'personally_verified',
      // These deliberately similar names exercise the unified pipeline; the
      // duplicate suggestion is acknowledged so each is stored separately.
      duplicateAcknowledged: true,
      status: 'new',
      ...body,
    }),
  )
  expect(response.status, await response.clone().text()).toBe(201)
  const payload = (await response.json()) as { data: { lead: { id: string } } }
  return payload.data.lead.id
}

async function research(leadId: string): Promise<ResearchJobDetailResponse> {
  const started = await call(`/research/leads/${leadId}`, json({}))
  expect(started.status, await started.clone().text()).toBe(202)
  const startedBody = (await started.json()) as { data: { job: { id: string } } }

  const ticked = await tick()
  expect(ticked.status).toBe(200)

  const detail = await call(`/research/${startedBody.data.job.id}`)
  expect(detail.status).toBe(200)
  const body = (await detail.json()) as { data: ResearchJobDetailResponse }
  expect(body.data.job.status).toBe('awaiting_review')
  expect(body.data.report).not.toBeNull()
  return body.data
}

const realFetch = globalThis.fetch
beforeAll(async () => {
  context = await createTestEnv()
  await runMigrations(context.env.DB!)
  globalThis.fetch = (async () => new Response('not found', { status: 404 })) as typeof fetch
})

afterAll(async () => {
  globalThis.fetch = realFetch
  await context.dispose()
})

const specialRequirements = (report: NonNullable<ResearchJobDetailResponse['report']>) =>
  report.sections.demoPreparation.specialRequirements.join(' | ')

describe('pizza restaurant', () => {
  it('produces a pizza-specific report, not a generic one', async () => {
    const leadId = await createLead({
      businessName: 'Pizza Pipeline',
      category: 'pizza_restaurant',
      offerings: ['pizza'],
      websiteStatus: 'none',
    })
    const { report } = await research(leadId)
    const entry = report!

    expect(entry.engine).toBe('rules')
    expect(entry.sections.businessOverview.category).toBe('Pizza restaurant')
    expect(entry.sections.businessOverview.products).toEqual(['Pizza'])
    expect(entry.sections.opportunities.recommendedFeatures.join(' ')).toMatch(/pizza sizes and topping selection/i)
    expect(entry.sections.opportunities.recommendedFeatures.join(' ')).toMatch(/half-and-half|extra toppings/i)
    expect(entry.sections.opportunities.orderingRequirements.join(' ')).toMatch(/select toppings/i)
    expect(entry.sections.demoPreparation.orderingWorkflow.join(' ')).toMatch(/browse pizzas by size/i)
    expect(entry.sections.demoPreparation.specialRequirements).toHaveLength(0)
    expect(entry.drafts.every((draft) => draft.status === 'not_authorized')).toBe(true)
  })
})

describe('shawarma restaurant', () => {
  it('asks for shawarma varieties and wrap-or-platter choices', async () => {
    const leadId = await createLead({
      businessName: 'Shawarma Pipeline',
      category: 'shawarma',
      offerings: ['shawarma_speciality'],
      websiteStatus: 'none',
    })
    const { report } = await research(leadId)
    const entry = report!

    expect(entry.sections.businessOverview.category).toBe('Shawarma')
    expect(entry.sections.opportunities.recommendedFeatures.join(' ')).toMatch(/shawarma varieties/i)
    expect(entry.sections.opportunities.recommendedFeatures.join(' ')).toMatch(/wrap or platter/i)
    expect(entry.sections.demoPreparation.orderingWorkflow.join(' ')).toMatch(/choose wrap or platter/i)
    expect(entry.sections.opportunities.orderingRequirements.join(' ')).toMatch(/extras and sauces/i)
    expect(entry.sections.salesIntelligence.explanation).toMatch(/website opportunity/i)
  })
})

describe('bakery', () => {
  it('covers bread, pastries and ready-made collection without custom-cake fields', async () => {
    const leadId = await createLead({
      businessName: 'Bakery Pipeline',
      category: 'bakery',
      subcategory: 'artisan_bakery',
      businessModel: 'ready_made',
      offerings: ['bread_speciality', 'pastries', 'cakes'],
      websiteStatus: 'none',
    })
    const { report } = await research(leadId)
    const entry = report!

    expect(entry.sections.businessOverview.category).toBe('Bakery')
    expect(entry.sections.opportunities.recommendedFeatures.join(' ')).toMatch(/bread, pastries and cakes/i)
    expect(entry.sections.demoPreparation.orderingWorkflow.join(' ')).toMatch(/bread, pastry and cake categories/i)
    expect(entry.sections.opportunities.orderingRequirements.join(' ')).toMatch(/choose collection or delivery/i)
    expect(entry.sections.demoPreparation.specialRequirements).toHaveLength(0)
  })
})

describe('specialised cake studio', () => {
  it('understands the whole made-to-order cake request', async () => {
    const leadId = await createLead({
      businessName: 'Cake Studio Pipeline',
      category: 'cake_studio',
      subcategory: 'custom_cake_studio',
      businessModel: 'made_to_order',
      offerings: ['wedding_cakes_speciality', 'birthday_cakes_speciality'],
      websiteStatus: 'none',
    })
    const { report, job } = await research(leadId)
    const entry = report!
    const fields = specialRequirements(entry)

    expect(job.status).toBe('awaiting_review')
    expect(entry.sections.businessOverview.category).toBe('Cake studio')
    expect(entry.sections.businessOverview.businessModel).toBe('made-to-order products')

    // The request must collect every detail a cake studio actually needs.
    expect(fields).toMatch(/cake flavour/i)
    expect(fields).toMatch(/size or number of servings/i)
    expect(fields).toMatch(/number of tiers/i)
    expect(fields).toMatch(/theme and colour scheme/i)
    expect(fields).toMatch(/decorations/i)
    expect(fields).toMatch(/personalised inscription/i)
    expect(fields).toMatch(/reference photograph/i)
    expect(fields).toMatch(/collection or delivery date/i)
    expect(fields).toMatch(/special instructions/i)

    // Quotation-based pricing and the required date are explicit requirements.
    expect(entry.sections.opportunities.orderingRequirements.join(' ')).toMatch(/quotation-based pricing/i)
    expect(entry.sections.opportunities.orderingRequirements.join(' ')).toMatch(/required date and reference photograph/i)
    expect(entry.sections.opportunities.recommendedFeatures.join(' ')).toMatch(/reference photograph upload/i)
    expect(entry.sections.opportunities.recommendedFeatures.join(' ')).toMatch(/personalised inscription/i)

    // The human-reviewed talking points repeat the details, so nothing is lost
    // between the report and the conversation.
    const talkingPoints = entry.drafts.find((draft) => draft.channel === 'talking_points')!
    expect(talkingPoints.body).toMatch(/number of tiers/i)
    expect(talkingPoints.body).toMatch(/theme and colour scheme/i)
    expect(entry.drafts.find((draft) => draft.channel === 'whatsapp')!.body).toMatch(/cake designs/i)
  })

  it('separates ready-made cakes from custom cake requests for a hybrid studio', async () => {
    const leadId = await createLead({
      businessName: 'Hybrid Cake Studio Pipeline',
      category: 'cake_studio',
      businessModel: 'both',
      offerings: ['cakes', 'custom_cakes', 'cupcakes_speciality'],
      websiteStatus: 'none',
    })
    const { report } = await research(leadId)
    const entry = report!
    const fields = specialRequirements(entry)

    expect(entry.sections.businessOverview.businessModel).toBe('both ready-made and made-to-order products')
    expect(entry.sections.businessOverview.products).toEqual(['Cakes', 'Custom cakes', 'Cupcakes'])
    expect(entry.sections.opportunities.recommendedFeatures).toContain('Ready-made cakes for immediate order')
    expect(entry.sections.opportunities.orderingRequirements).toContain('Separate ready-made catalogue from made-to-order requests')
    expect(entry.sections.opportunities.orderingRequirements.join(' ')).toMatch(/quotation-based pricing/i)
    expect(entry.sections.demoPreparation.orderingWorkflow.join(' ')).toMatch(/cake design gallery/i)
    expect(fields).toMatch(/number of tiers/i)
    expect(fields).toMatch(/personalised inscription/i)
    expect(fields).toMatch(/reference photograph/i)

    const whatsapp = entry.drafts.find((draft) => draft.channel === 'whatsapp')!
    expect(whatsapp.body).toMatch(/ready-made items stay available to order directly/i)
  })
})

describe('one unified architecture', () => {
  it('records every business family through the same lead, job and report tables', async () => {
    const reports = await all<{ category: string; engine: string; version: number }>(
      context.env.DB!,
      `SELECT l.category, r.engine, r.version
         FROM research_reports r
         JOIN leads l ON l.id = r.lead_id
        WHERE l.business_name IN ('Pizza Pipeline', 'Shawarma Pipeline', 'Bakery Pipeline', 'Cake Studio Pipeline', 'Hybrid Cake Studio Pipeline')
        ORDER BY l.business_name`,
    )
    expect(reports).toHaveLength(5)
    expect(new Set(reports.map((row) => row.category))).toEqual(
      new Set(['pizza_restaurant', 'shawarma', 'bakery', 'cake_studio']),
    )
    expect(reports.every((row) => row.engine === 'rules' && row.version === 1)).toBe(true)

    // Same generic job type for all five; no per-category worker.
    const jobTypes = await all<{ type: string }>(
      context.env.DB!,
      "SELECT DISTINCT type FROM jobs WHERE type LIKE 'research.%' ORDER BY type",
    )
    expect(jobTypes.map((row) => row.type)).toEqual(['research.run'])

    const researchJobs = await all<{ n: number }>(context.env.DB!, 'SELECT COUNT(*) AS n FROM research_jobs')
    expect(researchJobs[0].n).toBe(5)
  })

  it('keeps made-to-order fields attached to the business need, not the business name', () => {
    const base = { category: 'cake_studio', businessModel: 'ready_made' } as unknown as LeadDetail
    // A cake studio is made-to-order by category, even when the model is blank.
    expect(resolveOrdering(base).customFields).toContain('Number of tiers')
    // A burger restaurant only gains them when it explicitly takes custom orders.
    expect(resolveOrdering({ category: 'burger_restaurant', businessModel: 'ready_made' } as unknown as LeadDetail).customFields).toHaveLength(0)
    expect(resolveOrdering({ category: 'burger_restaurant', businessModel: 'made_to_order' } as unknown as LeadDetail).customFields).toContain(
      'Number of tiers',
    )
    expect(profileFor('pizza_restaurant').label).toBe('Pizza restaurant')
    expect(profileFor('not_a_real_category').label).toBe('Food business')
  })
})
