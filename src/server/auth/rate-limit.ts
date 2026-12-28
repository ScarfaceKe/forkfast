// Database-backed rate limiting. A per-isolate Map loses state on cold start
// and does not coordinate between isolates, so authentication, OTP and other
// sensitive actions also consume a durable bucket in D1.

export interface RateLimitResult {
  allowed: boolean
  count: number
  limit: number
  retryAfterSeconds: number
}

async function bucketKey(key: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`forkfast-rate-v1:${key}`))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

/** Fixed-window counter. Counts this request as one attempt. */
export async function consumeRateLimit(
  db: D1Database,
  key: string,
  options: { limit: number; windowSeconds: number },
): Promise<RateLimitResult> {
  const hashed = await bucketKey(key)
  const now = Date.now()
  const nowIso = new Date(now).toISOString()
  const resetIso = new Date(now + options.windowSeconds * 1000).toISOString()
  try {
    const row = await db
      .prepare(
        `INSERT INTO auth_rate_limits (bucket_key, count, reset_at, updated_at)
         VALUES (?, 1, ?, ?)
         ON CONFLICT(bucket_key) DO UPDATE SET
           count = CASE WHEN reset_at <= ? THEN 1 ELSE count + 1 END,
           reset_at = CASE WHEN reset_at <= ? THEN ? ELSE reset_at END,
           updated_at = ?
         RETURNING count, reset_at`,
      )
      .bind(hashed, resetIso, nowIso, nowIso, nowIso, resetIso, nowIso)
      .first<{ count: number; reset_at: string }>()
    const count = row?.count ?? 1
    const retryAfterSeconds = Math.max(1, Math.ceil((Date.parse(row?.reset_at ?? resetIso) - now) / 1000))
    return { allowed: count <= options.limit, count, limit: options.limit, retryAfterSeconds }
  } catch {
    // Never turn a metrics/limit table problem into an open door: fail closed
    // only when the action itself is sensitive, by reporting not allowed.
    return { allowed: false, count: options.limit + 1, limit: options.limit, retryAfterSeconds: options.windowSeconds }
  }
}

export async function resetRateLimit(db: D1Database, key: string): Promise<void> {
  try {
    await db.prepare('DELETE FROM auth_rate_limits WHERE bucket_key = ?').bind(await bucketKey(key)).run()
  } catch {
    // Best effort.
  }
}

/** Pseudonymous client address for rate-limit keys and logs. */
export function clientAddress(request: Request): string {
  return request.headers.get('cf-connecting-ip') ?? request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown'
}
