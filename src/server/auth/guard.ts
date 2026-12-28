// The write guard shared by every admin mutation. Kept in one place so the
// leads API cannot drift from the jobs API on CSRF or role checks.
import { isSameOriginRequest } from '@freebuff/auth'
import type { Context, MiddlewareHandler } from 'hono'

import { recordAudit } from '../audit/log'
import { readConfig } from '../config'
import { requireDb } from '../db/client'
import type { Env } from '../env'
import { ApiError, forbidden, unavailable } from '../http/errors'
import type { AdminRecord } from './admin'

export type AdminEnv = { Bindings: Env; Variables: { admin: AdminRecord } }

async function assertSameOrigin(c: Context<AdminEnv>): Promise<void> {
  const config = readConfig(c.env)
  if (!config.origin) throw unavailable('config_missing', 'APP_ORIGIN must be configured before admin changes are accepted.')
  if (!isSameOriginRequest(c.req.raw, config.origin)) {
    const admin = c.get('admin')
    await recordAudit(requireDb(c.env), {
      action: 'security.csrf_rejected',
      actor: admin ? { id: admin.id, email: admin.email } : null,
      outcome: 'denied',
      metadata: { path: new URL(c.req.url).pathname },
      request: c.req.raw,
    })
    throw new ApiError(403, 'csrf_rejected', 'Cross-site request rejected.')
  }
}

/** State changes that any signed-in role may make (for example sign-out). */
export const requireSameOrigin: MiddlewareHandler<AdminEnv> = async (c, next) => {
  await assertSameOrigin(c)
  await next()
}

/** State changes: writable role, same-origin, and a known canonical origin. */
export const requireWrite: MiddlewareHandler<AdminEnv> = async (c, next) => {
  const admin = c.get('admin')
  if (admin.role === 'viewer') throw forbidden('Your administrator role is read-only.')
  await assertSameOrigin(c)
  await next()
}
