// The write guard shared by every admin mutation. Kept in one place so the
// leads API cannot drift from the jobs API on CSRF or role checks.
import { isSameOriginRequest } from '@freebuff/auth'
import type { MiddlewareHandler } from 'hono'

import { recordAudit } from '../audit/log'
import { readConfig } from '../config'
import { requireDb } from '../db/client'
import type { Env } from '../env'
import { ApiError, forbidden, unavailable } from '../http/errors'
import type { AdminRecord } from './admin'

export type AdminEnv = { Bindings: Env; Variables: { admin: AdminRecord } }

/** State changes: writable role, same-origin, and a known canonical origin. */
export const requireWrite: MiddlewareHandler<AdminEnv> = async (c, next) => {
  const admin = c.get('admin')
  if (admin.role === 'viewer') throw forbidden('Your administrator role is read-only.')
  const config = readConfig(c.env)
  if (!config.origin) throw unavailable('config_missing', 'APP_ORIGIN must be configured before admin changes are accepted.')
  if (!isSameOriginRequest(c.req.raw, config.origin)) {
    await recordAudit(requireDb(c.env), {
      action: 'security.csrf_rejected',
      actor: { id: admin.id, email: admin.email },
      outcome: 'denied',
      metadata: { path: new URL(c.req.url).pathname },
      request: c.req.raw,
    })
    throw new ApiError(403, 'csrf_rejected', 'Cross-site request rejected.')
  }
  await next()
}
