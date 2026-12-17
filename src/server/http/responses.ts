// One response shape for every sales-platform endpoint:
//   success: { ok: true, data: ... }
//   failure: { ok: false, error: { code, message, details? } }
// The existing storefront endpoints keep their original shapes.

export interface ApiErrorBody {
  ok: false
  error: { code: string; message: string; details?: unknown }
}

export function jsonOk<T>(data: T, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers)
  headers.set('Content-Type', 'application/json; charset=utf-8')
  headers.set('Cache-Control', 'private, no-store')
  return new Response(JSON.stringify({ ok: true, data }), { ...init, headers })
}

export function jsonError(status: number, code: string, message: string, details?: unknown): Response {
  const body: ApiErrorBody = { ok: false, error: { code, message, ...(details === undefined ? {} : { details }) } }
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'private, no-store',
    },
  })
}
