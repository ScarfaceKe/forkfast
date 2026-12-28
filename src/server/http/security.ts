// Security headers. The storefront's own responses are deliberately left as
// they are: its visual output must not change. The admin area gets a scoped
// CSP, and every API response gets the conservative baseline.

const BASELINE: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
}

// The dashboard is a SPA served from the same document as the storefront, so a
// CSP has to allow the fonts and inline styles both use. Cloudflare may inject
// its Web Analytics beacon script, so the Insights script and report hosts are
// allowed while everything else stays same-origin. `frame-ancestors` allows the
// Freebuff preview panel (an iframe on freebuff.com) and nothing else.
const ADMIN_CSP = [
  "default-src 'self'",
  "script-src 'self' https://static.cloudflareinsights.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self' https://cloudflareinsights.com",
  "form-action 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'self' https://freebuff.com https://*.freebuff.com",
].join('; ')

export function applySecurityHeaders(response: Response, request: Request, options: { admin: boolean; csp: boolean }): Response {
  const headers = new Headers(response.headers)
  for (const [name, value] of Object.entries(BASELINE)) headers.set(name, value)
  if (new URL(request.url).protocol === 'https:') {
    headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
  }
  if (options.admin && options.csp) headers.set('Content-Security-Policy', ADMIN_CSP)
  if (options.admin) headers.set('Cache-Control', 'private, no-store')
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

export const ADMIN_CSP_VALUE = ADMIN_CSP
