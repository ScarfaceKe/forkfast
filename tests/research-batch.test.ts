import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { first } from '../src/server/db/client'
import { runMigrations } from '../src/server/db/migrator'
import { internalRoutes } from '../src/server/routes/internal'
import { createAdminRoutes } from '../src/server/routes/admin'
import type { BatchResearchDto, BatchResearchPreview, ResearchJobDetailResponse } from '../src/shared/research'
import { createTestEnv, executionContext, type TestEnv } from './helpers'

// Optional batch research: disabled by default, bounded, pausable, duplicate
// safe, and gated by the same AI usage limits as manual research.

let context: TestEnv
const origin = 'https://sales.example'
const tickSecret = 'batch-tick-secret'

const owner = {
  id: 'admin-batch-owner',
  authSubject: 'sub-batch-owner',
  email: 'batch-owner@example.com',
  displayName: 'Batch Owner',
  role: 'owner' as const,
  status: 'active' as const,
  lastSeenAt: null,
}
const viewer = { ...owner, id: 'admin-batch-viewer', role: 'viewer' as const }

const baseEnv = () => ({ ...context.env, APP_ORIGIN: origin, JOBS_TICK_SECRET: tickSecret })

const routesFor = (access: 'owner' | 'viewer' | 'anonymous') =>
  createAdminRoutes({
    resolve: async () => {
      if (access === 'anonymous') return { status: 'anonymous' }
      return { status: 'authorized', admin: access === 'viewer' ? viewer : owner }
    },
  })

const call = (access: 'owner' | 'viewer' | 'anonymous', path: string, init: RequestInit = {}, overrides: Record<string, unknown> = {}) =>
  routesFor(access).fetch(new Request(`${origin}${path}`, init), { ...baseEnv(), ...overrides }, executionContext)

const json = (body: unknown, method = 'POST', requestOrigin: string | null = origin) => ({
  method,
  headers: { 'Content-Type': 'application/json', ...(requestOrigin === null ? {} : { Origin: requestOrigin }) },
  body: JSON.stringify(body),
})

const tick = (overrides: Record<string, unknown> = {}) =>
  internalRoutes.fetch(
    new Request(`${origin}/tick`, { method: 'POST', headers: { Authorization: `Bearer ${tickSecret}` } }),
    { ...baseEnv(), ...overrides },
    executionContext,
  )

let phoneCounter = 0
async function createLead(name: string): Promise<string> {
  phoneCounter += 1
  const response = await call(
    'owner',
    '/leads',
    json({
      businessName: name,
      category: 'cafe',
      location: 'Nairobi',
      town: 'Nairobi',
      county: 'Nairobi',
      businessModel: 'ready_made',
      offerings: [],
      channels: [{ kind: 'whatsapp', value: `0722${String(200000 + phoneCounter)}`, verified: true }],
      sources: ['Physical visit'],
      verification: 'personally_verified',
      status: 'new',
    }),
  )
  expect(response.status, await response.clone().text()).toBe(201)
  return ((await response.json()) as { data: { lead: { id: string } } }).data.lead.id
}

async function preview(overrides: Record<string, unknown> = {}): Promise<BatchResearchPreview> {
  const response = await call('owner', '/research/batch', {}, overrides)
  expect(response.status, await response.clone().text()).toBe(200)
  return ((await response.json()) as { data: BatchResearchPreview }).data
}

async function setSettings(patch: Record<string, unknown>, overrides: Record<string, unknown> = {}): Promise<BatchResearchPreview> {
  const response = await call('owner', '/research/batch/settings', json(patch, 'PUT'), overrides)
  expect(response.status, await response.clone().text()).toBe(200)
  return ((await response.json()) as { data: BatchResearchPreview }).data
}

async function startBatch(maxLeads?: number, overrides: Record<string, unknown> = {}) {
  return call('owner', '/research/batch/start', json(maxLeads === undefined ? {} : { maxLeads }), overrides)
}

const countJobs = async (table: 'research_jobs' | 'jobs'): Promise<number> => {
  const row = await first<{ n: number }>(context.env.DB!, `SELECT COUNT(*) AS n FROM ${table}`)
  return row?.n ?? 0
}

const realFetch = globalThis.fetch
beforeAll(async () => {
  context = await createTestEnv()
  await runMigrations(context.env.DB!)
  globalThis.fetch = (async () => new Response('not found', { status: 404 })) as typeof fetch
  // The queue tests share this database, so start from a clean job table.
  await context.env.DB!.prepare('DELETE FROM jobs').run()
})

afterAll(async () => {
  globalThis.fetch = realFetch
  await context.dispose()
})

describe('batch research settings and authorization', () => {
  it('is disabled by default and starts nothing', async () => {
    await createLead('Batch Default One')
    await createLead('Batch Default Two')

    const state = await preview()
    expect(state.settings.enabled).toBe(false)
    expect(state.settings.maxLeadsPerBatch).toBe(10)
    expect(state.settings.maxRunsPerDay).toBe(10)
    expect(state.settings.allowPaidRuns).toBe(false)
    expect(state.expectedLeads).toBe(2)
    expect(state.canStart).toBe(false)
    expect(state.blocked?.code).toBe('batch_disabled')
    expect(await countJobs('research_jobs')).toBe(0)
    expect(await countJobs('jobs')).toBe(0)
  })

  it('refuses to start while disabled, creating no job', async () => {
    const response = await startBatch()
    expect(response.status).toBe(409)
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('batch_disabled')
    expect(await countJobs('research_jobs')).toBe(0)
    expect(await countJobs('jobs')).toBe(0)
  })

  it('refuses anonymous and read-only accounts, and cross-site writes', async () => {
    expect((await call('anonymous', '/research/batch')).status).toBe(401)
    const viewerWrite = await call('viewer', '/research/batch/settings', json({ enabled: true }, 'PUT'))
    expect(viewerWrite.status).toBe(403)
    const viewerStart = await call('viewer', '/research/batch/start', json({}))
    expect(viewerStart.status).toBe(403)
    const crossSite = await call('owner', '/research/batch/settings', json({ enabled: true }, 'PUT', 'https://evil.example'))
    expect(crossSite.status).toBe(403)
    expect((await preview()).settings.enabled).toBe(false)
  })

  it('validates the configured limits', async () => {
    const bad = await call('owner', '/research/batch/settings', json({ maxLeadsPerBatch: 0 }, 'PUT'))
    expect(bad.status).toBe(422)
    const tooMany = await call('owner', '/research/batch/settings', json({ maxLeadsPerBatch: 999 }, 'PUT'))
    expect(tooMany.status).toBe(422)
    const badBoolean = await call('owner', '/research/batch/settings', json({ enabled: 'yes' }, 'PUT'))
    expect(badBoolean.status).toBe(422)
  })

  it('lets an administrator enable it and shows the expected count first', async () => {
    const state = await setSettings({ enabled: true, maxLeadsPerBatch: 2, maxRunsPerDay: 20 })
    expect(state.settings.enabled).toBe(true)
    expect(state.canStart).toBe(true)
    expect(state.expectedLeads).toBe(2)
    expect(state.eligibleTotal).toBe(2)
    expect(state.eligibleLeads.map((lead) => lead.businessName).sort()).toEqual(['Batch Default One', 'Batch Default Two'])
    expect(await countJobs('research_jobs')).toBe(0)
  })
})

describe('batch execution, pause and duplicate safety', () => {
  let batchId = ''

  it('queues nothing until the scheduler runs, then one lead per tick', async () => {
    const response = await startBatch(2)
    expect(response.status, await response.clone().text()).toBe(202)
    const body = (await response.json()) as { data: { batch: BatchResearchDto } }
    batchId = body.data.batch.id
    expect(body.data.batch.status).toBe('running')
    expect(body.data.batch.counts).toMatchObject({ total: 2, pending: 2, started: 0 })
    expect(await countJobs('research_jobs')).toBe(0)

    // A second batch cannot start while this one is active.
    const duplicate = await startBatch()
    expect(duplicate.status).toBe(409)
    expect(((await duplicate.json()) as { error: { code: string } }).error.code).toBe('batch_active')

    expect((await tick()).status).toBe(200)
    let state = await preview()
    expect(state.activeBatch?.counts.started).toBe(1)
    expect(state.activeBatch?.counts.pending).toBe(1)
    expect(await countJobs('research_jobs')).toBe(1)

    expect((await tick()).status).toBe(200)
    state = await preview()
    expect(state.activeBatch).toBeNull()
    const finished = state.recentBatches.find((batch) => batch.id === batchId)!
    expect(finished.status).toBe('completed')
    expect(finished.counts).toMatchObject({ started: 2, pending: 0 })
    expect(await countJobs('research_jobs')).toBe(2)

    // Those leads are now researched, so they can never be added twice.
    expect(state.expectedLeads).toBe(0)
    expect(state.blocked?.code).toBe('no_eligible_leads')
  })

  it('pauses before the next lead is queued, resumes, and cancels the rest', async () => {
    await createLead('Batch Pause One')
    await createLead('Batch Pause Two')
    await createLead('Batch Pause Three')
    await setSettings({ maxLeadsPerBatch: 3 })

    const started = await startBatch(3)
    expect(started.status).toBe(202)
    const batch = ((await started.json()) as { data: { batch: BatchResearchDto } }).data.batch
    expect(batch.counts.pending).toBe(3)

    const before = await countJobs('research_jobs')
    expect((await tick()).status).toBe(200)
    expect(await countJobs('research_jobs')).toBe(before + 1)

    const paused = await call('owner', `/research/batch/${batch.id}/pause`, json({}))
    expect(paused.status).toBe(200)
    expect(((await paused.json()) as { data: { batch: BatchResearchDto } }).data.batch.status).toBe('paused')

    expect((await tick()).status).toBe(200)
    expect(await countJobs('research_jobs')).toBe(before + 1)

    const resumed = await call('owner', `/research/batch/${batch.id}/resume`, json({}))
    expect(resumed.status, await resumed.clone().text()).toBe(200)
    expect((await tick()).status).toBe(200)
    expect(await countJobs('research_jobs')).toBe(before + 2)

    const cancelled = await call('owner', `/research/batch/${batch.id}/cancel`, json({}))
    expect(cancelled.status).toBe(200)
    const cancelledBody = ((await cancelled.json()) as { data: { batch: BatchResearchDto } }).data.batch
    expect(cancelledBody.status).toBe('cancelled')
    expect(cancelledBody.counts.cancelled).toBe(1)

    // The cancelled lead was never queued, so it becomes eligible again.
    expect((await preview()).expectedLeads).toBe(1)
    const next = await startBatch(1)
    expect(next.status).toBe(202)
    const nextBatch = ((await next.json()) as { data: { batch: BatchResearchDto } }).data.batch
    expect((await call('owner', `/research/batch/${nextBatch.id}/cancel`, json({}))).status).toBe(200)
  })

  it('completes instead of hanging when the last pending lead is skipped', async () => {
    await createLead('Batch Skip Last')
    await setSettings({ enabled: true, maxLeadsPerBatch: 1, maxRunsPerDay: 20 })

    const started = await startBatch(1)
    expect(started.status, await started.clone().text()).toBe(202)
    const batch = ((await started.json()) as { data: { batch: BatchResearchDto } }).data.batch
    expect(batch.counts.pending).toBe(1)
    expect(batch.items).toHaveLength(1)

    // Archive whichever lead the batch actually selected, before the batch
    // reaches it. The only pending item is then skipped, which must finish the
    // batch instead of leaving it running with no job queued.
    await context.env.DB!
      .prepare("UPDATE leads SET archived_at = ?, status = 'archived' WHERE id = ?")
      .bind(new Date().toISOString(), batch.items[0].leadId)
      .run()

    expect((await tick()).status).toBe(200)
    const state = await preview()
    expect(state.activeBatch).toBeNull()
    const finished = state.recentBatches.find((entry) => entry.id === batch.id)!
    expect(finished.status).toBe('completed')
    expect(finished.counts).toMatchObject({ skipped: 1, pending: 0 })
    expect(finished.finishedAt).toBeTruthy()

    // With no active batch, the next batch can start normally.
    await createLead('Batch After Skip')
    const next = await startBatch(1)
    expect(next.status, await next.clone().text()).toBe(202)
    const nextBatch = ((await next.json()) as { data: { batch: BatchResearchDto } }).data.batch
    expect((await call('owner', `/research/batch/${nextBatch.id}/cancel`, json({}))).status).toBe(200)
  })

  it('stops queuing when an administrator disables the feature mid-batch', async () => {
    await createLead('Batch Disable One')
    await createLead('Batch Disable Two')
    await setSettings({ enabled: true, maxLeadsPerBatch: 2 })
    const started = await startBatch(2)
    expect(started.status).toBe(202)
    const batch = ((await started.json()) as { data: { batch: BatchResearchDto } }).data.batch
    expect(batch.status).toBe('running')

    const disabled = await setSettings({ enabled: false })
    expect(disabled.activeBatch?.status).toBe('paused')
    const before = await countJobs('research_jobs')

    expect((await tick()).status).toBe(200)
    expect(await countJobs('research_jobs')).toBe(before)
    expect((await preview()).settings.enabled).toBe(false)
    expect((await call('owner', `/research/batch/${batch.id}/cancel`, json({}))).status).toBe(200)
    expect((await startBatch()).status).toBe(409)
  })
})

describe('AI usage and cost limits', () => {
  it('will not create paid OpenAI runs until paid batch use is explicitly allowed', async () => {
    await setSettings({ enabled: true, allowPaidRuns: false })
    await createLead('Batch Paid Guard')
    const state = await preview({ AI_PROVIDER: 'openai' })
    expect(state.engine.paid).toBe(true)
    expect(state.blocked?.code).toBe('paid_ai_not_approved')

    const response = await startBatch(1, { AI_PROVIDER: 'openai' })
    expect(response.status).toBe(409)
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('paid_ai_not_approved')

    // Allowing it clears the guard; the run would still need a real key to execute.
    await setSettings({ allowPaidRuns: true })
    const allowed = await preview({ AI_PROVIDER: 'openai', OPENAI_API_KEY: 'test-key-not-used' })
    expect(allowed.blocked).toBeNull()
    await setSettings({ allowPaidRuns: false })
  })

  it('respects the configured daily run limit and pauses with a visible reason', async () => {
    const current = await preview()
    // Leave room for exactly one more run today.
    await setSettings({ enabled: true, maxRunsPerDay: current.limits.runsToday + 1, maxLeadsPerBatch: 2 })
    await createLead('Batch Limit One')
    await createLead('Batch Limit Two')

    const started = await startBatch(2)
    expect(started.status, await started.clone().text()).toBe(202)
    const batch = ((await started.json()) as { data: { batch: BatchResearchDto } }).data.batch

    expect((await tick()).status).toBe(200)
    expect(await countJobs('research_jobs')).toBe(current.limits.runsToday + 1)

    // The next advance finds the daily limit reached and pauses the batch.
    expect((await tick()).status).toBe(200)
    const state = await preview()
    const paused = state.recentBatches.find((entry) => entry.id === batch.id)!
    expect(paused.status).toBe('paused')
    expect(paused.note).toMatch(/daily limit/i)
    // No new batch may start while this one sits paused, and the reason names it.
    expect(state.blocked?.code).toBe('batch_active')
    expect(await countJobs('research_jobs')).toBe(current.limits.runsToday + 1)

    const resume = await call('owner', `/research/batch/${batch.id}/resume`, json({}))
    expect(resume.status).toBe(409)
    expect(((await resume.json()) as { error: { code: string } }).error.code).toBe('daily_run_limit')

    // Clear the paused batch so the following cost-cap test is isolated.
    expect((await call('owner', `/research/batch/${batch.id}/cancel`, json({}))).status).toBe(200)
  })

  it('stops at the configured daily AI cost cap', async () => {
    await context.env.DB!
      .prepare(
        `INSERT INTO ai_usage (id, provider, model, requests, input_tokens, output_tokens, estimated_cost_micros, created_at)
         VALUES ('usage-cap', 'openai', 'test-model', 1, 0, 0, 500000, ?)`,
      )
      .bind(new Date().toISOString())
      .run()
    // Lift the daily run limit first so this test isolates the cost cap.
    await setSettings({ maxRunsPerDay: 100, maxCostMicrosPerDay: 100000 })

    const state = await preview()
    expect(state.limits.estimatedCostMicrosToday).toBeGreaterThanOrEqual(100000)
    expect(state.blocked?.code).toBe('cost_limit_reached')

    await createLead('Batch Cost Cap')
    const response = await startBatch(1)
    expect(response.status).toBe(409)
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('cost_limit_reached')

    await setSettings({ maxCostMicrosPerDay: 0 })
  })

  it('never approves a batch report or its drafts automatically', async () => {
    const job = await first<{ id: string }>(context.env.DB!, "SELECT id FROM research_jobs WHERE status = 'awaiting_review' LIMIT 1")
    if (job) {
      const detail = await call('owner', `/research/${job.id}`)
      const body = (await detail.json()) as { data: ResearchJobDetailResponse }
      expect(body.data.report?.status).toBe('draft')
      expect(body.data.report?.drafts.every((draft) => draft.status !== 'approved')).toBe(true)
    }
  })
})
