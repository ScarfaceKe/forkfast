// AI provider monitoring API. Mounted at /api/admin/ai behind the admin
// session middleware. No route ever returns an API key or provider payload.
import { Hono } from 'hono'

import { recordAudit } from '../audit/log'
import { requireWrite, type AdminEnv } from '../auth/guard'
import { requireDb } from '../db/client'
import { jsonOk } from '../http/responses'
import { getAiDashboard } from '../ai/dashboard'
import { probeProviderConnections } from '../ai/recovery'

export function createAiRoutes(): Hono<AdminEnv> {
  const routes = new Hono<AdminEnv>()

  /** Read-only provider and router monitor; any admin role. */
  routes.get('/dashboard', async (c) => {
    const db = requireDb(c.env)
    return jsonOk(await getAiDashboard(c.env, db))
  })

  /**
   * Re-checks provider authentication and model availability using the free
   * GET /models endpoint. Does not generate content, change billing, buy
   * credits or enable a paid model.
   */
  routes.post('/refresh', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const probes = await probeProviderConnections(c.env, db).catch((error) => [
      { provider: 'all', ok: false, status: 'error', message: error instanceof Error ? error.message.slice(0, 200) : 'Probe failed.' },
    ])
    await recordAudit(db, {
      action: 'ai.providers_refreshed',
      actor: { id: admin.id, email: admin.email },
      entityType: 'ai_router',
      entityId: 'providers',
      metadata: { probes: probes.map((probe) => ({ provider: probe.provider, ok: probe.ok, status: probe.status })) },
      request: c.req.raw,
    })
    return jsonOk({ probes, dashboard: await getAiDashboard(c.env, db) })
  })

  return routes
}
