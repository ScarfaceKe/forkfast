// Autonomous business intelligence API. Mounted at /api/admin/intelligence
// behind the admin session middleware. Every state change is role-guarded,
// same-origin checked and audited.
import { Hono } from 'hono'

import type { IntelligenceSettingsDto, IntakeResponse } from '../../shared/intelligence'
import { DEMO_CATEGORIES } from '../../shared/demo'
import { nameKey } from '../../shared/leads'
import { recordAudit } from '../audit/log'
import { requireWrite, type AdminEnv } from '../auth/guard'
import { first, nowIso, requireDb, run } from '../db/client'
import { ApiError, handleApiError } from '../http/errors'
import { jsonOk } from '../http/responses'
import { getIntelligenceDashboard } from '../intelligence/dashboard'
import { submitIntake } from '../intelligence/intake'
import { getBusinessProfile, recordOutcome } from '../intelligence/repository'
import { ensureSchedulerQueued, retryFailedResearchJobs } from '../intelligence/scheduler'
import { readIntelligenceSettings, saveIntelligenceSettings, settingsProblem } from '../intelligence/settings'
import { getLead } from '../leads/repository'

const str = (value: unknown, max = 500): string => (typeof value === 'string' ? value.trim().slice(0, max) : '')

async function readJsonObject(request: { json: () => Promise<unknown> }): Promise<Record<string, unknown>> {
  const body = await request.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, 'bad_request', 'Send a JSON object.')
  }
  return body as Record<string, unknown>
}

async function readIntakeBody(request: Request): Promise<{ raw: Record<string, unknown>; files: File[] }> {
  const contentType = request.headers.get('content-type') ?? ''
  if (contentType.includes('multipart/form-data')) {
    const form = await request.formData()
    const raw: Record<string, unknown> = {}
    const files: File[] = []
    for (const [key, value] of form.entries()) {
      if (typeof value === 'string') {
        const existing = raw[key]
        if (existing === undefined) raw[key] = value
        else if (Array.isArray(existing)) existing.push(value)
        else raw[key] = [existing, value]
      } else {
        files.push(value)
      }
    }
    return { raw, files }
  }
  const raw = await readJsonObject(request)
  const files: File[] = []
  if (Array.isArray(raw.files)) {
    for (const entry of raw.files) {
      if (entry instanceof File) files.push(entry)
    }
  }
  return { raw, files: files.slice(0, 10) }
}

export function createIntelligenceRoutes(): Hono<AdminEnv> {
  const routes = new Hono<AdminEnv>()

  /** Real operational state of the engine. Read-only, any admin role. */
  routes.get('/dashboard', async (c) => {
    const db = requireDb(c.env)
    return jsonOk(await getIntelligenceDashboard(c.env, db))
  })

  /** The one flexible intake endpoint. Every field is optional except a starting point. */
  routes.post('/intake', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const { raw, files } = await readIntakeBody(c.req.raw)
    const mergeInto = str(raw.mergeInto ?? raw.leadId ?? c.req.query('mergeInto'), 80) || null
    const result: IntakeResponse = await submitIntake(c.env, db, admin.id, raw, { files, mergeInto })
    await recordAudit(db, {
      action: result.merged ? 'intelligence.intake_merged' : 'intelligence.intake_created',
      actor: { id: admin.id, email: admin.email },
      entityType: 'lead',
      entityId: result.leadId,
      metadata: {
        startingPoint: result.startingPoint,
        merged: result.merged,
        researchJobId: result.researchJobId,
        researchQueued: result.researchQueued,
        files: files.length,
      },
      request: c.req.raw,
    })
    if (result.researchQueued) {
      try {
        await ensureSchedulerQueued(db)
      } catch {
        // The queued research job is already durable; the next tick starts the scheduler.
      }
    }
    return jsonOk(result, { status: result.merged ? 200 : 201 })
  })

  routes.get('/settings', async (c) => jsonOk({ settings: await readIntelligenceSettings(requireDb(c.env)) }))

  /** Pause/resume and resource-limit controls. */
  routes.patch('/settings', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJsonObject(c.req)
    const problem = settingsProblem(body)
    if (problem) throw new ApiError(422, 'validation_failed', problem)
    const before = await readIntelligenceSettings(db)
    const settings: IntelligenceSettingsDto = await saveIntelligenceSettings(db, admin.id, body)
    let schedulerStarted = false
    if (settings.engineEnabled && (!before.engineEnabled || (settings.researchEnabled && !before.researchEnabled))) {
      schedulerStarted = await ensureSchedulerQueued(db, { force: !before.engineEnabled })
    }
    await recordAudit(db, {
      action: 'intelligence.settings_updated',
      actor: { id: admin.id, email: admin.email },
      entityType: 'intelligence_settings',
      entityId: 'default',
      metadata: {
        engineEnabled: settings.engineEnabled,
        researchEnabled: settings.researchEnabled,
        autoPreviewEnabled: settings.autoPreviewEnabled,
        autoCommunicationEnabled: settings.autoCommunicationEnabled,
        allowPaidAi: settings.allowPaidAi,
        maxAttempts: settings.maxAttempts,
        maxJobsPerTick: settings.maxJobsPerTick,
        dailyResearchLimit: settings.dailyResearchLimit,
        researchFrequencyMinutes: settings.researchFrequencyMinutes,
        maxCostMicrosPerDay: settings.maxCostMicrosPerDay,
        schedulerStarted,
      },
      request: c.req.raw,
    })
    return jsonOk({ settings, schedulerStarted })
  })

  /** Administrator retry of failed research jobs. */
  routes.post('/retry-failed', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const retried = await retryFailedResearchJobs(db, admin.id)
    if (retried > 0) {
      try {
        await ensureSchedulerQueued(db)
      } catch {
        // Retried jobs are queued; the next tick starts the scheduler.
      }
    }
    await recordAudit(db, {
      action: 'intelligence.failed_jobs_retried',
      actor: { id: admin.id, email: admin.email },
      entityType: 'intelligence',
      entityId: 'failed_jobs',
      metadata: { retried },
      request: c.req.raw,
    })
    return jsonOk({ retried })
  })

  /** Exclude a business from autonomous research and previews. */
  routes.post('/leads/:leadId/exclude', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const leadId = c.req.param('leadId')
    const lead = await getLead(db, leadId)
    if (!lead) throw new ApiError(404, 'not_found', 'That lead does not exist.')
    const body = await c.req.json().catch(() => ({})) as { reason?: unknown }
    const reason = str(body?.reason, 500) || 'Excluded by administrator'
    const now = nowIso()
    await run(db, "UPDATE leads SET archived_at = ?, status = 'archived', updated_at = ? WHERE id = ?", now, now, leadId)
    await run(db, "UPDATE research_jobs SET status = 'rejected', updated_at = ? WHERE lead_id = ? AND status IN ('queued', 'running')", now, leadId)
    await run(
      db,
      "UPDATE jobs SET status = 'canceled', finished_at = ?, updated_at = ? WHERE type = 'research.run' AND status = 'queued' AND json_extract(payload, '$.leadId') = ?",
      now,
      now,
      leadId,
    )
    await recordOutcome(db, {
      leadId,
      outcomeType: 'business_excluded',
      details: { reason, leadName: lead.businessName },
      createdBy: admin.id,
    })
    await recordAudit(db, {
      action: 'intelligence.business_excluded',
      actor: { id: admin.id, email: admin.email },
      entityType: 'lead',
      entityId: leadId,
      metadata: { reason },
      request: c.req.raw,
    })
    return jsonOk({ excluded: true })
  })

  /** Administrator correction of business information. Creates an auditable outcome. */
  routes.post('/leads/:leadId/corrections', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const leadId = c.req.param('leadId')
    const lead = await getLead(db, leadId)
    if (!lead) throw new ApiError(404, 'not_found', 'That lead does not exist.')
    const body = await readJsonObject(c.req)
    const now = nowIso()
    const changes: Record<string, { from: string | null; to: string | null }> = {}

    const leadUpdates: string[] = []
    const leadParams: unknown[] = []
    const setLead = (column: string, from: string | null, to: string | null) => {
      leadUpdates.push(`${column} = ?`)
      leadParams.push(to)
      changes[column] = { from, to }
    }
    const businessName = str(body.businessName, 200)
    if (businessName) {
      setLead('business_name', lead.businessName || null, businessName)
      leadUpdates.push('name_key = ?')
      leadParams.push(nameKey(businessName))
    }
    if (typeof body.category === 'string') {
      const category = str(body.category, 80) || null
      if (category) {
        const known = await first<{ slug: string }>(db, "SELECT slug FROM lead_categories WHERE slug = ? AND active = 1", category)
        if (!known) throw new ApiError(422, 'validation_failed', `Unknown category: ${category}`)
      }
      setLead('category', lead.category, category)
    }
    if (typeof body.town === 'string') setLead('town', lead.town, str(body.town, 120) || null)
    if (typeof body.county === 'string') setLead('county', lead.county, str(body.county, 120) || null)
    if (typeof body.location === 'string') setLead('location', lead.location, str(body.location, 300))
    if (typeof body.shoppingMall === 'string') setLead('shopping_mall', lead.shoppingMall, str(body.shoppingMall, 160) || null)
    if (typeof body.description === 'string') setLead('description', lead.description, str(body.description, 4000))

    if (leadUpdates.length) {
      await run(db, `UPDATE leads SET ${leadUpdates.join(', ')}, updated_at = ? WHERE id = ?`, ...leadParams, now, leadId)
    }

    const profile = await getBusinessProfile(db, leadId)
    const profileUpdates: string[] = []
    const profileParams: unknown[] = []
    const identityName = str(body.identityName, 200)
    if (identityName) {
      profileUpdates.push('identity_name = ?', "identity_source = 'administrator_correction'", 'identity_confidence = ?')
      profileParams.push(identityName, 'high')
      changes['profile.identity_name'] = { from: profile?.identityName ?? null, to: identityName }
    }
    if (typeof body.demoCategory === 'string' && body.demoCategory.trim()) {
      const demoCategory = str(body.demoCategory, 60)
      if (!DEMO_CATEGORIES.some((entry) => entry.key === demoCategory)) {
        throw new ApiError(422, 'validation_failed', `Unknown demo category: ${demoCategory}`)
      }
      profileUpdates.push('demo_category = ?')
      profileParams.push(demoCategory)
      changes['profile.demo_category'] = { from: profile?.demoCategory ?? null, to: demoCategory }
    }
    if (profileUpdates.length) {
      if (!profile) throw new ApiError(409, 'no_profile', 'This lead has no researched profile to correct yet.')
      await run(db, `UPDATE business_profiles SET ${profileUpdates.join(', ')}, updated_at = ? WHERE lead_id = ?`, ...profileParams, now, leadId)
    }
    if (!leadUpdates.length && !profileUpdates.length) {
      throw new ApiError(422, 'validation_failed', 'No correctable field was supplied.')
    }

    await recordOutcome(db, {
      leadId,
      outcomeType: 'admin_correction',
      details: { changes, correctedBy: admin.id },
      createdBy: admin.id,
    })
    await recordAudit(db, {
      action: 'intelligence.business_corrected',
      actor: { id: admin.id, email: admin.email },
      entityType: 'lead',
      entityId: leadId,
      metadata: { changes },
      request: c.req.raw,
    })
    return jsonOk({ corrected: true, changes })
  })

  routes.all('*', () => {
    throw new ApiError(404, 'not_found', 'Unknown intelligence endpoint.')
  })

  routes.onError((error) => handleApiError(error))
  return routes
}
