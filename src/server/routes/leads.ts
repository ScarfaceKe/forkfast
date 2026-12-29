// Lead management API. Mounted under /api/admin/leads, behind the admin
// session middleware, with every mutation additionally guarded by requireWrite
// (writable role + same-origin). All records and files are scoped to the lead
// and reachable only by an authorised administrator.
import { Hono } from 'hono'

import { recordAudit } from '../audit/log'
import { requireWrite, type AdminEnv } from '../auth/guard'
import { all, first, nowIso, requireDb, run } from '../db/client'
import { ApiError, handleApiError } from '../http/errors'
import { jsonError, jsonOk } from '../http/responses'
import { attachmentResponse, deleteAttachment, attachmentRow, storeAttachment } from '../leads/attachments'
import { parseLeadInput, parsePermissionInput } from '../leads/input'
import {
  addLeadNote,
  archiveLead,
  changeLeadStatus,
  createLead,
  findDuplicates,
  getLead,
  leadCategories,
  leadStats,
  LeadDuplicateError,
  LeadValidationError,
  listLeads,
  restoreLead,
  updateLead,
  updatePermission,
} from '../leads/repository'
import { LEAD_STATUSES, normaliseWebUrl, type LeadStatus } from '../../shared/leads'
import { canAccessScreenshot, correctLeadIntelligence, getLeadIntelligence, listScreenshotsForLead, registerScreenshotsForLead, reprocessScreenshot, submitScreenshotIntake, type ScreenshotIntakeManualFields } from '../intelligence/screenshot-service'
import { recordOutcome } from '../intelligence/repository'
import { enqueueJob } from '../jobs/queue'

const strField = (value: unknown, max = 500): string => (typeof value === 'string' ? value.trim().slice(0, max) : '')

async function readScreenshotForm(request: Request): Promise<{ files: File[]; keys: string[]; source: string; sourceUrl: string | null; manual: ScreenshotIntakeManualFields }> {
  const contentType = request.headers.get('content-type') ?? ''
  if (!contentType.includes('multipart/form-data')) {
    throw new ApiError(400, 'bad_request', 'Send screenshots as multipart form data.')
  }
  let form: FormData
  try {
    form = await request.formData()
  } catch {
    throw new ApiError(400, 'bad_request', 'Send the screenshots as multipart form data.')
  }
  const files = form.getAll('files').filter((value): value is File => typeof File !== 'undefined' && value instanceof File)
  if (!files.length) throw new ApiError(400, 'bad_request', 'Choose at least one screenshot.')
  if (files.length > 10) throw new ApiError(422, 'too_many_files', 'Upload at most 10 screenshots at a time. Add more to the same lead afterwards.')
  const manual: ScreenshotIntakeManualFields = {}
  const businessName = strField(form.get('businessName'), 200)
  const category = strField(form.get('category'), 80)
  const description = strField(form.get('description'), 4000)
  const location = strField(form.get('location'), 300)
  const town = strField(form.get('town'), 120)
  const county = strField(form.get('county'), 120)
  const shoppingMall = strField(form.get('shoppingMall'), 160)
  const branch = strField(form.get('branch'), 160)
  const websiteUrl = strField(form.get('websiteUrl'), 500)
  if (businessName) manual.businessName = businessName
  if (category) manual.category = category
  if (description) manual.description = description
  if (location) manual.location = location
  if (town) manual.town = town
  if (county) manual.county = county
  if (shoppingMall) manual.shoppingMall = shoppingMall
  if (branch) manual.branch = branch
  if (websiteUrl) manual.websiteUrl = websiteUrl
  const keys = form.getAll('fileKeys').map((value) => strField(value, 120))
  return {
    files,
    keys,
    source: strField(form.get('source'), 30) || 'other',
    sourceUrl: strField(form.get('sourceUrl'), 500) || null,
    manual,
  }
}

/** Manually saved leads with a website URL get the same audit and sales preparation job. */
async function queueSalesPrepareForWebsite(db: D1Database, leadId: string, websiteUrl: string | null, adminId: string, keySuffix: string): Promise<void> {
  if (!normaliseWebUrl(websiteUrl ?? '')) return
  await enqueueJob(db, {
    type: 'lead.sales.prepare',
    payload: { leadId },
    idempotencyKey: `lead.sales.prepare:manual:${leadId}:${keySuffix}`,
    maxAttempts: 3,
    priority: 30,
    createdBy: adminId,
  })
}

function handleLeadError(error: unknown): Response {
  if (error instanceof LeadValidationError) {
    return jsonError(422, 'validation_failed', error.message, { fieldErrors: error.errors })
  }
  if (error instanceof LeadDuplicateError) {
    return jsonError(409, 'possible_duplicate', error.message, { candidates: error.candidates })
  }
  return handleApiError(error)
}

async function readJson(request: { json: () => Promise<unknown> }): Promise<Record<string, unknown>> {
  const body = await request.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, 'bad_request', 'Send a JSON object.')
  }
  return body as Record<string, unknown>
}

export function createLeadRoutes(): Hono<AdminEnv> {
  const routes = new Hono<AdminEnv>()

  // --- Reference data -----------------------------------------------------
  routes.get('/meta', async (c) => {
    const rows = await leadCategories(requireDb(c.env))
    const toDto = (kind: 'category' | 'subcategory' | 'speciality') =>
      rows
        .filter((row) => row.kind === kind)
        .map((row) => ({ slug: row.slug, label: row.label, kind: row.kind, parentSlug: row.parent_slug }))
    return jsonOk({ categories: toDto('category'), subcategories: toDto('subcategory'), specialities: toDto('speciality') })
  })

  routes.get('/stats', async (c) => jsonOk(await leadStats(requireDb(c.env))))

  /** Live duplicate check for the form, before anything is saved. */
  routes.get('/duplicates', async (c) => {
    const db = requireDb(c.env)
    const parsed = parseLeadInput({
      businessName: c.req.query('name') ?? '',
      town: c.req.query('town') ?? null,
      shoppingMall: c.req.query('mall') ?? null,
      websiteUrl: c.req.query('website') ?? null,
      channels: [
        { kind: 'phone', value: c.req.query('phone') ?? '' },
        { kind: 'whatsapp', value: c.req.query('whatsapp') ?? '' },
        { kind: 'email', value: c.req.query('email') ?? '' },
        { kind: 'website', value: c.req.query('website') ?? '' },
      ].filter((channel) => channel.value),
    })
    const candidates = await findDuplicates(db, parsed, c.req.query('exclude') ?? undefined)
    return jsonOk({ candidates })
  })

  // Attachment content sits before /:id so "attachments" is never a lead id.
  routes.get('/:leadId/attachments/:attachmentId/content', async (c) => {
    const row = await attachmentRow(c.env, c.req.param('attachmentId'))
    if (!row || row.lead_id !== c.req.param('leadId')) throw new ApiError(404, 'not_found', 'That attachment does not exist.')
    return attachmentResponse(c.env, c.req.param('attachmentId'))
  })

  /** New screenshot-first lead submission. Every distinct phone becomes its own lead during processing. */
  routes.post('/screenshot-intake', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const { files, keys, source, sourceUrl, manual } = await readScreenshotForm(c.req.raw)
    const result = await submitScreenshotIntake(c.env, db, admin.id, files, source, sourceUrl, manual, keys)
    await recordAudit(db, {
      action: 'lead.screenshot_intake_submitted',
      actor: { id: admin.id, email: admin.email },
      entityType: 'lead',
      entityId: result.leadId,
      metadata: { screenshots: result.screenshots.length, failed: result.errors.length, source, sourceUrl },
      request: c.req.raw,
    })
    return jsonOk(result, { status: 201 })
  })

  // --- Collection ---------------------------------------------------------
  routes.get('/', async (c) => {
    const db = requireDb(c.env)
    const query = c.req.query()
    const result = await listLeads(db, {
      q: query.q,
      category: query.category,
      subcategory: query.subcategory,
      county: query.county,
      town: query.town,
      mall: query.mall,
      websiteStatus: query.websiteStatus,
      status: query.status,
      permission: query.permission,
      readiness: query.readiness,
      addedFrom: query.addedFrom,
      addedTo: query.addedTo,
      sort: query.sort,
      page: Number(query.page ?? 1),
      pageSize: Number(query.pageSize ?? 20),
      includeArchived: query.includeArchived === '1' || query.includeArchived === 'true',
    })
    return jsonOk(result)
  })

  routes.post('/', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const parsed = parseLeadInput(await readJson(c.req))
    const lead = await createLead(db, admin.id, parsed)
    await recordAudit(db, {
      action: 'lead.created',
      actor: { id: admin.id, email: admin.email },
      entityType: 'lead',
      entityId: lead.id,
      metadata: { businessName: lead.businessName, category: lead.category, status: lead.status },
      request: c.req.raw,
    })
    await queueSalesPrepareForWebsite(db, lead.id, lead.websiteUrl, admin.id, `website:${normaliseWebUrl(lead.websiteUrl ?? '')?.url ?? 'created'}`)
    return jsonOk({ lead }, { status: 201 })
  })

  // Sales journey progress. Registered before /:id so "progress" is not read as a lead id.
  routes.get('/progress', async (c) => {
    const db = requireDb(c.env)
    const { listLeadProgress } = await import('../leads/progress')
    const limit = Math.max(1, Math.min(Number(c.req.query('limit') ?? 100) || 100, 500))
    const items = await listLeadProgress(db, limit)
    return jsonOk({ items })
  })

  // --- One lead -----------------------------------------------------------
  routes.get('/:id', async (c) => {
    const lead = await getLead(requireDb(c.env), c.req.param('id'))
    if (!lead) throw new ApiError(404, 'not_found', 'That lead does not exist.')
    return jsonOk({ lead })
  })

  // --- Screenshot intelligence -------------------------------------------
  routes.get('/:leadId/screenshots', async (c) => {
    const db = requireDb(c.env)
    const leadId = c.req.param('leadId')
    const lead = await getLead(db, leadId)
    if (!lead) throw new ApiError(404, 'not_found', 'That lead does not exist.')
    return jsonOk({ screenshots: await listScreenshotsForLead(db, leadId) })
  })

  routes.post('/:leadId/screenshots', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const leadId = c.req.param('leadId')
    const lead = await getLead(db, leadId)
    if (!lead) throw new ApiError(404, 'not_found', 'That lead does not exist.')
    const contentType = c.req.header('content-type') ?? ''
    if (!contentType.includes('multipart/form-data')) {
      throw new ApiError(400, 'bad_request', 'Send screenshots as multipart form data.')
    }
    const form = await c.req.formData().catch(() => null)
    if (!form) throw new ApiError(400, 'bad_request', 'Send the screenshots as multipart form data.')
    const files = form.getAll('files').filter((value): value is File => typeof File !== 'undefined' && value instanceof File)
    if (!files.length) throw new ApiError(400, 'bad_request', 'Choose at least one screenshot.')
    if (files.length > 10) throw new ApiError(422, 'too_many_files', 'Upload at most 10 screenshots at a time. Add more to the same lead afterwards.')
    const keys = form.getAll('fileKeys').map((value) => strField(value, 120))
    const result = await registerScreenshotsForLead(
      c.env,
      db,
      leadId,
      admin.id,
      files,
      strField(form.get('source'), 30) || 'other',
      strField(form.get('sourceUrl'), 500) || null,
      strField(form.get('description'), 500) || null,
      keys,
    )
    return jsonOk(result, { status: 201 })
  })

  routes.get('/:leadId/screenshots/:screenshotId/content', async (c) => {
    const db = requireDb(c.env)
    const row = await canAccessScreenshot(db, c.req.param('leadId'), c.req.param('screenshotId'))
    if (!row) throw new ApiError(404, 'not_found', 'That screenshot does not exist for this lead.')
    return attachmentResponse(c.env, row.attachment_id)
  })

  routes.post('/:leadId/screenshots/:screenshotId/reprocess', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const row = await canAccessScreenshot(db, c.req.param('leadId'), c.req.param('screenshotId'))
    if (!row) throw new ApiError(404, 'not_found', 'That screenshot does not exist for this lead.')
    await reprocessScreenshot(c.env, db, row.id, admin.id)
    await recordAudit(db, {
      action: 'lead.screenshot_reprocess_queued',
      actor: { id: admin.id, email: admin.email },
      entityType: 'lead_screenshot',
      entityId: row.id,
      metadata: { leadId: row.lead_id },
      request: c.req.raw,
    })
    return jsonOk({ queued: true, screenshotId: row.id })
  })

  routes.get('/:id/intelligence', async (c) => {
    const db = requireDb(c.env)
    const result = await getLeadIntelligence(db, c.req.param('id'))
    return jsonOk(result)
  })

  routes.post('/:id/intelligence/corrections', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const leadId = c.req.param('id')
    const body = await readJson(c.req)
    const input = {
      businessName: typeof body.businessName === 'string' ? body.businessName : undefined,
      category: typeof body.category === 'string' ? body.category : undefined,
      branch: typeof body.branch === 'string' ? body.branch : undefined,
      location: typeof body.location === 'string' ? body.location : undefined,
      town: typeof body.town === 'string' ? body.town : undefined,
      county: typeof body.county === 'string' ? body.county : undefined,
      shoppingMall: typeof body.shoppingMall === 'string' ? body.shoppingMall : undefined,
      websiteUrl: typeof body.websiteUrl === 'string' ? body.websiteUrl : undefined,
      confirmLocation: body.confirmLocation === true,
    }
    const result = await correctLeadIntelligence(db, leadId, admin.id, input)
    await recordOutcome(db, { leadId, outcomeType: 'admin_correction', details: { changes: result.changes, correctedBy: admin.id }, createdBy: admin.id })
    await recordAudit(db, {
      action: 'intelligence.business_corrected',
      actor: { id: admin.id, email: admin.email },
      entityType: 'lead',
      entityId: leadId,
      metadata: { changes: result.changes },
      request: c.req.raw,
    })
    const needsReprepare = Object.keys(result.changes).some((key) => ['businessName', 'category', 'branch', 'location', 'town', 'county', 'shoppingMall', 'websiteUrl'].includes(key))
    if (needsReprepare) {
      const lead = await getLead(db, leadId)
      if (lead) {
        await enqueueJob(db, {
          type: 'lead.sales.prepare',
          payload: { leadId },
          idempotencyKey: `lead.sales.prepare:manual:${leadId}:${Date.now()}`,
          maxAttempts: 3,
          priority: 30,
          createdBy: admin.id,
        })
      }
    }
    return jsonOk(result)
  })

  routes.put('/:id', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const previous = await getLead(db, c.req.param('id'))
    const parsed = parseLeadInput(await readJson(c.req))
    const lead = await updateLead(db, c.req.param('id'), admin.id, parsed)
    if (!lead) throw new ApiError(404, 'not_found', 'That lead does not exist.')
    await recordAudit(db, {
      action: 'lead.updated',
      actor: { id: admin.id, email: admin.email },
      entityType: 'lead',
      entityId: lead.id,
      metadata: { businessName: lead.businessName, status: lead.status, websiteStatus: lead.websiteStatus },
      request: c.req.raw,
    })
    const previousSite = previous?.websiteUrl ? normaliseWebUrl(previous.websiteUrl)?.url ?? previous.websiteUrl : null
    const nextSite = lead.websiteUrl ? normaliseWebUrl(lead.websiteUrl)?.url ?? lead.websiteUrl : null
    if (nextSite && nextSite !== previousSite) {
      await queueSalesPrepareForWebsite(db, lead.id, lead.websiteUrl, admin.id, `website:${nextSite}:${Date.now()}`)
    } else if (nextSite) {
      const audited = await first<{ id: string }>(db, 'SELECT id FROM website_audits WHERE lead_id = ? LIMIT 1', lead.id)
      if (!audited) await queueSalesPrepareForWebsite(db, lead.id, lead.websiteUrl, admin.id, `website:${nextSite}`)
    }
    return jsonOk({ lead })
  })

  /** Activity history for one lead, read from the append-only audit log. */
  routes.get('/:id/activity', async (c) => {
    const db = requireDb(c.env)
    const exists = await getLead(db, c.req.param('id'))
    if (!exists) throw new ApiError(404, 'not_found', 'That lead does not exist.')
    const rows = await all<{ id: string; action: string; outcome: string; actor_email: string | null; metadata: string; created_at: string }>(
      db,
      "SELECT id, action, outcome, actor_email, metadata, created_at FROM audit_log WHERE entity_type = 'lead' AND entity_id = ? ORDER BY created_at DESC LIMIT 50",
      c.req.param('id'),
    )
    return jsonOk({
      activity: rows.map((row) => ({
        id: row.id,
        action: row.action,
        outcome: row.outcome,
        actorEmail: row.actor_email,
        metadata: JSON.parse(row.metadata) as Record<string, unknown>,
        createdAt: row.created_at,
      })),
    })
  })

  routes.post('/:id/status', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJson(c.req)
    const status = body.status
    if (typeof status !== 'string' || !LEAD_STATUSES.some((entry) => entry.value === status)) {
      throw new ApiError(400, 'bad_request', 'Unknown lead status.')
    }
    const current = await getLead(db, c.req.param('id'))
    if (!current) throw new ApiError(404, 'not_found', 'That lead does not exist.')
    // Archive through the one path that remembers the previous status, so it
    // can be restored exactly.
    if (status === 'archived') {
      const archived = await archiveLead(db, current.id)
      await recordAudit(db, {
        action: 'lead.archived',
        actor: { id: admin.id, email: admin.email },
        entityType: 'lead',
        entityId: current.id,
        metadata: { businessName: current.businessName },
        request: c.req.raw,
      })
      return jsonOk({ lead: archived })
    }
    const result = await changeLeadStatus(db, current.id, status as LeadStatus)
    if (result.problem) {
      return jsonError(422, 'status_not_allowed', result.problem, { fieldErrors: { status: result.problem } })
    }
    await recordAudit(db, {
      action: 'lead.status_changed',
      actor: { id: admin.id, email: admin.email },
      entityType: 'lead',
      entityId: current.id,
      metadata: { from: current.status, to: status },
      request: c.req.raw,
    })
    if (typeof body.note === 'string' && body.note.trim()) {
      await addLeadNote(db, current.id, admin.id, {
        body: body.note.trim().slice(0, 4000),
        kind: 'note',
        source: null,
        sourceUrl: null,
      })
    }
    return jsonOk({ lead: result.lead })
  })

  routes.post('/:id/archive', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const lead = await archiveLead(db, c.req.param('id'))
    if (!lead) throw new ApiError(404, 'not_found', 'That lead does not exist.')
    await recordAudit(db, {
      action: 'lead.archived',
      actor: { id: admin.id, email: admin.email },
      entityType: 'lead',
      entityId: lead.id,
      metadata: { businessName: lead.businessName },
      request: c.req.raw,
    })
    return jsonOk({ lead })
  })

  routes.post('/:id/restore', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const lead = await restoreLead(db, c.req.param('id'))
    if (!lead) throw new ApiError(404, 'not_found', 'That lead does not exist.')
    await recordAudit(db, {
      action: 'lead.restored',
      actor: { id: admin.id, email: admin.email },
      entityType: 'lead',
      entityId: lead.id,
      metadata: { status: lead.status },
      request: c.req.raw,
    })
    return jsonOk({ lead })
  })

  routes.post('/:id/notes', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJson(c.req)
    const text = typeof body.body === 'string' ? body.body.trim() : ''
    if (!text) throw new ApiError(400, 'bad_request', 'Write something before saving the note.')
    const note = await addLeadNote(db, c.req.param('id'), admin.id, {
      body: text.slice(0, 4000),
      kind: body.kind === 'note' ? 'note' : 'research',
      source: typeof body.source === 'string' ? body.source.slice(0, 80) : null,
      sourceUrl: typeof body.sourceUrl === 'string' ? normaliseWebUrl(body.sourceUrl)?.url ?? null : null,
    })
    if (!note) throw new ApiError(404, 'not_found', 'That lead does not exist.')
    await recordAudit(db, {
      action: 'lead.note_added',
      actor: { id: admin.id, email: admin.email },
      entityType: 'lead',
      entityId: c.req.param('id'),
      metadata: { kind: note.kind, chars: note.body.length },
      request: c.req.raw,
    })
    return jsonOk({ note }, { status: 201 })
  })

  routes.post('/:id/pilot', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const lead = await getLead(db, c.req.param('id'))
    if (!lead) throw new ApiError(404, 'not_found', 'That lead does not exist.')
    const body = await readJson(c.req)
    const pilotStatus = typeof body.pilotStatus === 'string' ? body.pilotStatus : 'candidate'
    const allowed = ['candidate', 'active', 'paused', 'completed', 'withdrawn']
    if (!allowed.includes(pilotStatus)) throw new ApiError(400, 'bad_request', 'Unknown pilot status.')
    const now = nowIso()
    if (body.candidate === false) {
      await run(db, 'DELETE FROM pilot_candidates WHERE lead_id = ?', c.req.param('id'))
    } else {
      await run(
        db,
        `INSERT INTO pilot_candidates (lead_id, pilot_status, notes, designated_by, designated_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(lead_id) DO UPDATE SET pilot_status = excluded.pilot_status, notes = COALESCE(excluded.notes, pilot_candidates.notes), updated_at = excluded.updated_at`,
        c.req.param('id'),
        pilotStatus,
        typeof body.notes === 'string' ? body.notes : null,
        admin.id,
        now,
        now,
      )
    }
    await recordAudit(db, {
      action: 'lead.pilot_updated',
      actor: { id: admin.id, email: admin.email },
      entityType: 'lead',
      entityId: c.req.param('id'),
      metadata: { pilotStatus },
      request: c.req.raw,
    })
    const row = await first<any>(db, 'SELECT * FROM pilot_candidates WHERE lead_id = ?', c.req.param('id'))
    return jsonOk({ pilot: row })
  })

  routes.post('/:id/permission', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const { input, errors } = parsePermissionInput(await readJson(c.req))
    if (Object.keys(errors).length) {
      return jsonError(422, 'validation_failed', 'Please check the highlighted fields.', { fieldErrors: errors })
    }
    const lead = await updatePermission(db, c.req.param('id'), admin.id, input)
    if (!lead) throw new ApiError(404, 'not_found', 'That lead does not exist.')
    await recordAudit(db, {
      action: 'lead.permission_updated',
      actor: { id: admin.id, email: admin.email },
      entityType: 'lead',
      entityId: lead.id,
      metadata: { status: input.status, channels: input.channels, withdrawn: input.withdrawn },
      request: c.req.raw,
    })
    return jsonOk({ lead })
  })

  routes.post('/:id/attachments', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const leadId = c.req.param('id')
    const lead = await getLead(db, leadId)
    if (!lead) throw new ApiError(404, 'not_found', 'That lead does not exist.')

    let form: FormData
    try {
      form = await c.req.formData()
    } catch {
      throw new ApiError(400, 'bad_request', 'Send the files as multipart form data.')
    }
    const files = form.getAll('files').filter((value): value is File => typeof File !== 'undefined' && value instanceof File)
    if (!files.length) throw new ApiError(400, 'bad_request', 'Choose at least one file.')
    if (files.length > 10) throw new ApiError(422, 'too_many_files', 'Upload at most 10 files at a time.')

    const category = String(form.get('category') ?? 'document')
    const description = form.get('description') ? String(form.get('description')).slice(0, 500) : null

    const stored = []
    for (const file of files) {
      stored.push(await storeAttachment(c.env, leadId, admin.id, file, category, description))
    }

    await recordAudit(db, {
      action: 'lead.attachment_uploaded',
      actor: { id: admin.id, email: admin.email },
      entityType: 'lead',
      entityId: leadId,
      metadata: { count: stored.length, category },
      request: c.req.raw,
    })
    return jsonOk({ attachments: stored }, { status: 201 })
  })

  routes.delete('/:id/attachments/:attachmentId', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const row = await attachmentRow(c.env, c.req.param('attachmentId'))
    if (!row || row.lead_id !== c.req.param('id')) throw new ApiError(404, 'not_found', 'That attachment does not exist.')
    await deleteAttachment(c.env, row.id)
    await recordAudit(db, {
      action: 'lead.attachment_deleted',
      actor: { id: admin.id, email: admin.email },
      entityType: 'lead',
      entityId: row.lead_id,
      metadata: { filename: row.original_filename, category: row.category },
      request: c.req.raw,
    })
    return jsonOk({ deleted: true })
  })

  routes.get('/:id/progress', async (c) => {
    const db = requireDb(c.env)
    const lead = await getLead(db, c.req.param('id'))
    if (!lead) throw new ApiError(404, 'not_found', 'Lead not found.')
    const { computeLeadProgress } = await import('../leads/progress')
    // attach channels
    const channels = await all<any>(db, 'SELECT kind, value, normalized FROM lead_contact_channels WHERE lead_id = ?', lead.id)
    ;(lead as any).channels = channels
    const item = await computeLeadProgress(db, lead)
    return jsonOk({ item })
  })

  routes.all('*', () => {
    throw new ApiError(404, 'not_found', 'Unknown lead endpoint.')
  })

  routes.onError((error) => handleLeadError(error))

  return routes
}

