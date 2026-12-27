import { Hono } from 'hono'

import { recordAudit } from '../audit/log'
import { requireWrite, type AdminEnv } from '../auth/guard'
import { requireDb } from '../db/client'
import { ApiError, handleApiError } from '../http/errors'
import { jsonOk } from '../http/responses'
import * as service from '../demo/service'
import * as repo from '../demo/repository'
import { isLockedTheme, DEMO_THEMES } from '../../shared/demo'

async function readJson(request: { json: () => Promise<unknown> }): Promise<Record<string, unknown>> {
  const body = await request.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
  return body as Record<string, unknown>
}

export function createDemoRoutes(): Hono<AdminEnv> {
  const routes = new Hono<AdminEnv>()

  routes.get('/', async (c) => {
    const db = requireDb(c.env)
    const status = c.req.query('status') ?? undefined
    const category = c.req.query('category') ?? undefined
    const q = c.req.query('q') ?? undefined
    const [previews, usage] = await Promise.all([repo.listPreviews(db, { status, category, q }), repo.demoUsage(db)])
    return jsonOk({ previews, usage, themes: DEMO_THEMES })
  })

  routes.get('/leads/:leadId/previews', async (c) => {
    const db = requireDb(c.env)
    const previews = await repo.previewsForLead(db, c.req.param('leadId'))
    return jsonOk({ previews })
  })

  routes.post('/generate', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJson(c.req)
    const leadId = String(body.leadId ?? '')
    const preview = await service.generatePreview(db, admin.id, leadId, {
      regenerate: Boolean(body.regenerate),
      theme: body.theme as any,
      category: typeof body.category === 'string' && body.category ? (body.category as any) : undefined,
    })
    await recordAudit(db, { action: 'demo.generated', actor: { id: admin.id, email: admin.email }, entityType: 'demo_preview', entityId: preview.id, metadata: { leadId }, request: c.req.raw })
    return jsonOk({ preview }, { status: 201 })
  })

  routes.get('/previews/:id', async (c) => {
    const db = requireDb(c.env)
    const preview = await repo.getPreview(db, c.req.param('id'))
    if (!preview) throw new ApiError(404, 'not_found', 'That preview does not exist.')
    return jsonOk({ preview, themes: DEMO_THEMES, lockedTheme: isLockedTheme(preview.category) })
  })

  routes.put('/previews/:id', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJson(c.req)
    await service.regeneratePreview(db, admin.id, c.req.param('id'), { theme: body.theme as any, content: body.content as any })
    await recordAudit(db, { action: 'demo.updated', actor: { id: admin.id, email: admin.email }, entityType: 'demo_preview', entityId: c.req.param('id'), request: c.req.raw })
    return jsonOk({ preview: await repo.getPreview(db, c.req.param('id')) })
  })

  routes.post('/previews/:id/approve', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const preview = await service.approvePreview(db, admin.id, c.req.param('id'))
    await recordAudit(db, { action: 'demo.approved', actor: { id: admin.id, email: admin.email }, entityType: 'demo_preview', entityId: preview.id, request: c.req.raw })
    return jsonOk({ preview })
  })

  routes.post('/previews/:id/reject', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJson(c.req)
    const preview = await service.rejectPreview(db, admin.id, c.req.param('id'), typeof body.note === 'string' ? body.note : undefined)
    await recordAudit(db, { action: 'demo.rejected', actor: { id: admin.id, email: admin.email }, entityType: 'demo_preview', entityId: preview.id, request: c.req.raw })
    return jsonOk({ preview })
  })

  routes.post('/previews/:id/share', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    await service.markShared(db, c.req.param('id'))
    await recordAudit(db, { action: 'demo.shared', actor: { id: admin.id, email: admin.email }, entityType: 'demo_preview', entityId: c.req.param('id'), request: c.req.raw })
    return jsonOk({ preview: await repo.getPreview(db, c.req.param('id')) })
  })

  routes.get('/usage', async (c) => jsonOk({ usage: await repo.demoUsage(requireDb(c.env)) }))

  routes.all('*', () => { throw new ApiError(404, 'not_found', 'Unknown demo endpoint.') })
  routes.onError((error) => handleApiError(error))
  return routes
}
