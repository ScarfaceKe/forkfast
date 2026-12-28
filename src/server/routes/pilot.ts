// Pilot operations API. Mounted under /api/admin/pilot. All routes are behind
// the admin session middleware; mutations require a writable role and
// same-origin. Records are real database rows only.
import { Hono } from 'hono'

import { recordAudit } from '../audit/log'
import { requireWrite, type AdminEnv } from '../auth/guard'
import { all, first, newId, nowIso, requireDb, run } from '../db/client'
import { ApiError, handleApiError } from '../http/errors'
import { jsonOk } from '../http/responses'

async function readJson(request: { json: () => Promise<unknown> }): Promise<Record<string, unknown>> {
  const body = await request.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, 'bad_request', 'Send a JSON object.')
  }
  return body as Record<string, unknown>
}

export function createPilotRoutes(): Hono<AdminEnv> {
  const routes = new Hono<AdminEnv>()

  // --- Pilot candidates (leads designated by the administrator) ----------
  routes.get('/candidates', async (c) => {
    const db = requireDb(c.env)
    const rows = await all<any>(
      db,
      `SELECT pc.*, l.business_name, l.category, l.status, l.town, l.county
         FROM pilot_candidates pc JOIN leads l ON l.id = pc.lead_id
        ORDER BY pc.updated_at DESC`,
    )
    return jsonOk({ candidates: rows })
  })

  routes.post('/candidates', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJson(c.req)
    const leadId = String(body.leadId ?? '')
    if (!leadId) throw new ApiError(400, 'bad_request', 'leadId is required.')
    const lead = await first<any>(db, 'SELECT id, business_name, category FROM leads WHERE id = ?', leadId)
    if (!lead) throw new ApiError(404, 'not_found', 'That lead does not exist.')
    const status = typeof body.pilotStatus === 'string' ? body.pilotStatus : 'candidate'
    const allowed = ['candidate', 'active', 'paused', 'completed', 'withdrawn']
    if (!allowed.includes(status)) throw new ApiError(400, 'bad_request', 'Unknown pilot status.')
    const now = nowIso()
    await run(
      db,
      `INSERT INTO pilot_candidates (lead_id, pilot_status, category_label, notes, designated_by, designated_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(lead_id) DO UPDATE SET
         pilot_status = excluded.pilot_status,
         category_label = COALESCE(excluded.category_label, pilot_candidates.category_label),
         notes = COALESCE(excluded.notes, pilot_candidates.notes),
         updated_at = excluded.updated_at`,
      leadId,
      status,
      typeof body.categoryLabel === 'string' ? body.categoryLabel : lead.category,
      typeof body.notes === 'string' ? body.notes : null,
      admin.id,
      now,
      now,
    )
    await recordAudit(db, {
      action: 'pilot.candidate_designated',
      actor: { id: admin.id, email: admin.email },
      entityType: 'lead',
      entityId: leadId,
      metadata: { pilotStatus: status },
      request: c.req.raw,
    })
    const row = await first<any>(db, 'SELECT * FROM pilot_candidates WHERE lead_id = ?', leadId)
    return jsonOk({ candidate: row }, { status: 201 })
  })

  routes.delete('/candidates/:leadId', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    await run(db, 'DELETE FROM pilot_candidates WHERE lead_id = ?', c.req.param('leadId'))
    await recordAudit(db, {
      action: 'pilot.candidate_removed',
      actor: { id: admin.id, email: admin.email },
      entityType: 'lead',
      entityId: c.req.param('leadId'),
      metadata: {},
      request: c.req.raw,
    })
    return jsonOk({ removed: true })
  })

  // --- Pilot dashboard (real records only) -------------------------------
  routes.get('/dashboard', async (c) => {
    const db = requireDb(c.env)
    const candidateCount = (await first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM pilot_candidates'))?.n ?? 0
    const activeCandidates = (await first<{ n: number }>(db, "SELECT COUNT(*) AS n FROM pilot_candidates WHERE pilot_status = 'active'"))?.n ?? 0
    const leadsSubmitted = (await first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM leads WHERE archived_at IS NULL'))?.n ?? 0
    const previewsGenerated = (await first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM demo_previews'))?.n ?? 0
    const previewsApproved = (await first<{ n: number }>(db, "SELECT COUNT(*) AS n FROM demo_previews WHERE status IN ('approved','shared')"))?.n ?? 0
    const verifiedPurchases = (await first<{ n: number }>(db, "SELECT COUNT(*) AS n FROM website_purchases WHERE status = 'paid'"))?.n ?? 0
    const purchaseAttempts = (await first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM website_purchases'))?.n ?? 0
    const websitesLaunched = (await first<{ n: number }>(db, "SELECT COUNT(*) AS n FROM customer_websites WHERE status = 'live'"))?.n ?? 0
    const websitesDelivered = (await first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM customer_websites'))?.n ?? 0
    const ordersReceived = (await first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM restaurant_orders'))?.n ?? 0
    const ordersCompleted = (await first<{ n: number }>(db, "SELECT COUNT(*) AS n FROM restaurant_orders WHERE status = 'completed'"))?.n ?? 0
    const activePaymentConnections = (await first<{ n: number }>(db, "SELECT COUNT(*) AS n FROM merchant_payment_connections WHERE connection_status IN ('connected','verified')"))?.n ?? 0
    const failedJobs = (await first<{ n: number }>(db, "SELECT COUNT(*) AS n FROM jobs WHERE status = 'failed'"))?.n ?? 0
    const failedMessages = (await first<{ n: number }>(db, "SELECT COUNT(*) AS n FROM email_messages WHERE status IN ('failed','bounced','complained')"))?.n ?? 0
    const supportRequests = (await first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM assistance_requests'))?.n ?? 0
    const feedbackCount = (await first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM pilot_feedback'))?.n ?? 0
    const openIssues = (await first<{ n: number }>(db, "SELECT COUNT(*) AS n FROM pilot_issues WHERE status IN ('open','in_progress')"))?.n ?? 0

    const byCategory = await all<any>(
      db,
      `SELECT l.category, COUNT(*) AS leads, SUM(CASE WHEN pc.lead_id IS NOT NULL THEN 1 ELSE 0 END) AS pilot_candidates
         FROM leads l LEFT JOIN pilot_candidates pc ON pc.lead_id = l.id
        WHERE l.archived_at IS NULL
        GROUP BY l.category ORDER BY leads DESC`,
    )

    return jsonOk({
      metrics: {
        pilotCandidates: candidateCount,
        activePilotCandidates: activeCandidates,
        leadsSubmitted,
        previewsGenerated,
        previewsApproved,
        purchaseAttempts,
        verifiedPurchases,
        websitesDelivered,
        websitesLaunched,
        ordersReceived,
        ordersCompleted,
        activePaymentConnections,
        failedJobs,
        failedMessages,
        supportRequests,
        feedbackCount,
        openIssues,
        conversionRates: {
          previewToCheckout: purchaseAttempts > 0 && previewsGenerated > 0 ? purchaseAttempts / previewsGenerated : null,
          purchaseConversion: purchaseAttempts > 0 ? verifiedPurchases / purchaseAttempts : null,
          orderCompletion: ordersReceived > 0 ? ordersCompleted / ordersReceived : null,
        },
      },
      byCategory,
      note: 'All values come from real database records. No simulated or fabricated activity is included.',
    })
  })

  // --- Issues -------------------------------------------------------------
  routes.get('/issues', async (c) => {
    const db = requireDb(c.env)
    const status = c.req.query('status')
    const rows = status
      ? await all<any>(db, 'SELECT * FROM pilot_issues WHERE status = ? ORDER BY reported_at DESC', status)
      : await all<any>(db, 'SELECT * FROM pilot_issues ORDER BY reported_at DESC')
    return jsonOk({ issues: rows })
  })

  routes.post('/issues', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJson(c.req)
    const title = String(body.title ?? '').trim()
    if (!title) throw new ApiError(400, 'bad_request', 'title is required.')
    const severity = ['critical', 'high', 'medium', 'low'].includes(String(body.severity)) ? String(body.severity) : 'medium'
    const now = nowIso()
    const id = newId()
    await run(
      db,
      `INSERT INTO pilot_issues (id, lead_id, website_id, title, description, category, severity, status, reported_by, assigned_admin_id, reported_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`,
      id,
      typeof body.leadId === 'string' ? body.leadId : null,
      typeof body.websiteId === 'string' ? body.websiteId : null,
      title,
      typeof body.description === 'string' ? body.description : '',
      typeof body.category === 'string' ? body.category : 'other',
      severity,
      admin.id,
      typeof body.assignedAdminId === 'string' ? body.assignedAdminId : admin.id,
      now,
      now,
    )
    await recordAudit(db, {
      action: 'pilot.issue_created',
      actor: { id: admin.id, email: admin.email },
      entityType: 'pilot_issue',
      entityId: id,
      metadata: { title, severity },
      request: c.req.raw,
    })
    const row = await first<any>(db, 'SELECT * FROM pilot_issues WHERE id = ?', id)
    return jsonOk({ issue: row }, { status: 201 })
  })

  routes.patch('/issues/:id', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJson(c.req)
    const id = c.req.param('id')
    const existing = await first<any>(db, 'SELECT * FROM pilot_issues WHERE id = ?', id)
    if (!existing) throw new ApiError(404, 'not_found', 'That issue does not exist.')
    const status = typeof body.status === 'string' ? body.status : existing.status
    const allowed = ['open', 'in_progress', 'resolved', 'closed']
    if (!allowed.includes(status)) throw new ApiError(400, 'bad_request', 'Unknown issue status.')
    const now = nowIso()
    const resolvedAt = status === 'resolved' || status === 'closed' ? now : existing.resolved_at
    await run(
      db,
      `UPDATE pilot_issues SET status = ?, severity = COALESCE(?, severity), resolution = COALESCE(?, resolution), assigned_admin_id = COALESCE(?, assigned_admin_id), resolved_at = ?, updated_at = ? WHERE id = ?`,
      status,
      typeof body.severity === 'string' ? body.severity : null,
      typeof body.resolution === 'string' ? body.resolution : null,
      typeof body.assignedAdminId === 'string' ? body.assignedAdminId : null,
      resolvedAt,
      now,
      id,
    )
    await recordAudit(db, {
      action: 'pilot.issue_updated',
      actor: { id: admin.id, email: admin.email },
      entityType: 'pilot_issue',
      entityId: id,
      metadata: { status },
      request: c.req.raw,
    })
    const row = await first<any>(db, 'SELECT * FROM pilot_issues WHERE id = ?', id)
    return jsonOk({ issue: row })
  })

  // --- Feedback review (admin) -------------------------------------------
  routes.get('/feedback', async (c) => {
    const db = requireDb(c.env)
    const rows = await all<any>(db, 'SELECT * FROM pilot_feedback ORDER BY created_at DESC')
    return jsonOk({ feedback: rows })
  })

  // --- Expansion control --------------------------------------------------
  routes.get('/expansion', async (c) => {
    const db = requireDb(c.env)
    const row = await first<any>(db, 'SELECT * FROM pilot_expansion_controls WHERE id = ?', 'default')
    const count = (await first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM pilot_candidates'))?.n ?? 0
    return jsonOk({ control: row, currentPilotCount: count })
  })

  routes.put('/expansion', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJson(c.req)
    const max = Number(body.maxPilotBusinesses)
    if (!Number.isInteger(max) || max < 1 || max > 100) {
      throw new ApiError(400, 'bad_request', 'maxPilotBusinesses must be an integer between 1 and 100.')
    }
    const now = nowIso()
    await run(
      db,
      `UPDATE pilot_expansion_controls SET max_pilot_businesses = ?, approved_by = ?, approved_at = ?, notes = COALESCE(?, notes), updated_at = ? WHERE id = 'default'`,
      max,
      admin.id,
      now,
      typeof body.notes === 'string' ? body.notes : null,
      now,
    )
    await recordAudit(db, {
      action: 'pilot.expansion_updated',
      actor: { id: admin.id, email: admin.email },
      entityType: 'pilot_expansion',
      entityId: 'default',
      metadata: { maxPilotBusinesses: max },
      request: c.req.raw,
    })
    const row = await first<any>(db, 'SELECT * FROM pilot_expansion_controls WHERE id = ?', 'default')
    return jsonOk({ control: row })
  })

  // --- Cost monitoring (actual available data) ---------------------------
  routes.get('/costs', async (c) => {
    const db = requireDb(c.env)
    const ai = await first<any>(db, 'SELECT COALESCE(SUM(estimated_cost_micros),0) AS micros, COALESCE(SUM(requests),0) AS requests, COALESCE(SUM(input_tokens),0) AS inputTokens, COALESCE(SUM(output_tokens),0) AS outputTokens FROM ai_usage')
    const jobs = await first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM jobs')
    const emailSent = await first<{ n: number }>(db, "SELECT COUNT(*) AS n FROM email_messages WHERE status IN ('accepted','delivered')")
    return jsonOk({
      ai: {
        estimatedCostMicros: ai?.micros ?? 0,
        requests: ai?.requests ?? 0,
        inputTokens: ai?.inputTokens ?? 0,
        outputTokens: ai?.outputTokens ?? 0,
      },
      jobsTotal: jobs?.n ?? 0,
      emailSent: emailSent?.n ?? 0,
      note: 'Costs are estimated from stored usage rows. Provider invoices are the source of truth.',
    })
  })

  routes.all('*', () => {
    throw new ApiError(404, 'not_found', 'Unknown pilot endpoint.')
  })

  routes.onError((error) => handleApiError(error))
  return routes
}
