import { Hono } from 'hono'

import { CATEGORIES, MENU } from '../data'
import { readConfig } from '../server/config'
import { newId, nowIso } from '../server/db/client'
import { generatePreview, approvePreview } from '../server/demo/service'
import { DEMO_CATEGORIES, DEMO_STORY, recommendedTheme, resolveDemoProducts, type DemoCategoryKey } from '../shared/demo'
import { INDEXNOW_KEY, pingIndexNow, marketingUrls } from '../shared/indexnow'
import { BUILD_ID } from '../shared/buildId'
import { recordAudit } from '../server/audit/log'
import { ensureSchema, getMigrationStatus } from '../server/db/migrator'
import { runDueJobs } from '../server/jobs/handlers'
import { ensureSchedulerQueued } from '../server/intelligence/scheduler'
import type { Env } from '../server/env'
import { applySecurityHeaders } from '../server/http/security'
import { createAdminRoutes } from '../server/routes/admin'
import { createPublicPurchaseRoutes, createMpesaCallbackRoutes } from '../server/routes/purchase'
import { createPublicCustomerRoutes } from '../server/routes/customers'
import { createPublicMegaPayRoutes } from '../server/routes/megapay'
import { createPublicCommercialRoutes } from '../server/routes/commercial'
import { createPublicRestaurantRoutes } from '../server/routes/restaurants'
import { createPublicSiteOrderRoutes } from '../server/routes/orders'
import { ensureMenuSeeded, getOrderSettings, menuForPublic } from '../server/orders/service'
import { ensureRenewalCycleQueued } from '../server/commercial/renewals'
import { emailWebhookRoutes, unsubscribeRoutes } from '../server/routes/email-public'
import { internalRoutes } from '../server/routes/internal'
import { default as whatsappBridgeRoutes } from '../server/routes/whatsapp-bridge'
import { basePrice, promoProblem, quote, type LineInput, type Method } from '../shared/pricing'
import { findPromo } from '../data'
import {
  validateContact,
  validateLines,
  validateOrder,
  validateReview,
  validateSubscribe,
  type FieldErrors,
} from '../shared/validation'
import { renderSitePage, type SiteContent } from './site'
import { findLiveSiteByRef, findLiveSiteForHost, type LiveSite } from '../server/customers/live'
import { recordApiRequest, reportIncident } from '../server/ops/monitor'
import { ensureDailyBackupQueued } from '../server/ops/backup'

// The Worker in front of the static site. The menu ships with the app; these
// routes check what a browser sends and price orders on the server. Orders are
// a demo: nothing is charged and nothing is stored. To take real orders,
// create a Stripe Checkout session in POST /api/orders (secret key via Sites
// secrets) and persist the order to D1.
//
// The sales platform (admin dashboard, audit log, background jobs) lives behind
// /api/admin and /api/internal and shares this Worker and database. Its code is
// in src/server; the storefront routes above/below are unchanged.

const app = new Hono<{ Bindings: Env }>()

const reference = (prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`

async function readBody(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = await req.json()
    return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null
  } catch {
    return null
  }
}

const invalid = (fieldErrors: FieldErrors) => Response.json({ error: 'Please check the highlighted fields.', fieldErrors }, { status: 422 })
const badJson = () => Response.json({ error: 'Send a JSON object.' }, { status: 400 })

app.get('/api/health', (c) => c.json({ ok: true }))

// Database health for the sales platform. Independent of /api/health so the
// storefront contract stays byte-for-byte the same.
app.get('/api/health/db', async (c) => {
  if (!c.env.DB) return c.json({ ok: false, db: { configured: false } }, 503)
  const started = Date.now()
  try {
    const probe = await c.env.DB.prepare('SELECT 1 AS ok').first<{ ok: number }>()
    const migrations = await getMigrationStatus(c.env.DB)
    const healthy = probe?.ok === 1 && migrations.pending.length === 0 && migrations.drifted.length === 0
    return c.json(
      {
        ok: healthy,
        db: {
          configured: true,
          latencyMs: Date.now() - started,
          migrations: {
            applied: migrations.applied.length,
            pending: migrations.pending.length,
            drifted: migrations.drifted.length,
            latest: migrations.latest,
          },
        },
      },
      healthy ? 200 : 503,
    )
  } catch {
    return c.json({ ok: false, db: { configured: true, error: 'query_failed' } }, 503)
  }
})

app.get('/api/menu', (c) =>
  c.json({
    categories: CATEGORIES,
    dishes: MENU.map((d) => ({ slug: d.slug, name: d.name, category: d.category, price: basePrice(d), listPrice: d.price })),
  }),
)

// Check a promo code against a cart. 200 with the discount, 422 when the code
// cannot be used yet (with the reason), 400 for a malformed body.
app.post('/api/promo', async (c) => {
  const body = await readBody(c.req.raw)
  if (!body) return badJson()
  const code = typeof body.code === 'string' ? body.code : ''
  const method: Method = body.method === 'pickup' ? 'pickup' : 'delivery'
  const linesError = validateLines(body.lines)
  if (linesError) return invalid({ lines: linesError })
  const lines = body.lines as LineInput[]
  const promo = findPromo(code)
  const problem = promoProblem(promo, quote(lines, method).subtotal, method)
  if (problem) return invalid({ code: problem })
  const q = quote(lines, method, code)
  return c.json({ ok: true, code: promo!.code, title: promo!.title, discount: q.discount, deliveryFee: q.deliveryFee })
})

// Demo checkout: validates the order, prices it here (never trusting the
// browser's totals) and returns a reference.
app.post('/api/orders', async (c) => {
  const body = await readBody(c.req.raw)
  if (!body) return badJson()
  const errors = validateOrder(body)
  const method = body.method as Method
  const lines = (body.lines ?? []) as LineInput[]
  let promoCode: string | undefined
  if (!errors.lines && typeof body.promo === 'string' && body.promo.trim()) {
    const problem = promoProblem(findPromo(body.promo), quote(lines, method).subtotal, method)
    if (problem) errors.promo = problem
    else promoCode = body.promo
  }
  if (Object.keys(errors).length) return invalid(errors)
  const q = quote(lines, method, promoCode, Number(body.tip ?? 0))
  return c.json({ ok: true, reference: reference('FF'), quote: { ...q, promo: q.promo?.code } }, 201)
})

app.post('/api/reviews', async (c) => {
  const body = await readBody(c.req.raw)
  if (!body) return badJson()
  const errors = validateReview(body)
  if (Object.keys(errors).length) return invalid(errors)
  return c.json({ ok: true, reference: reference('RV') }, 201)
})

app.post('/api/contact', async (c) => {
  const body = await readBody(c.req.raw)
  if (!body) return badJson()
  const errors = validateContact(body)
  if (Object.keys(errors).length) return invalid(errors)
  return c.json({ ok: true, reference: reference('MSG') }, 201)
})

app.post('/api/subscribe', async (c) => {
  const body = await readBody(c.req.raw)
  if (!body) return badJson()
  const errors = validateSubscribe(body)
  if (Object.keys(errors).length) return invalid(errors)
  return c.json({ ok: true }, 201)
})

// --- Sales platform -------------------------------------------------------
app.route('/api/admin', createAdminRoutes())
// Provider webhooks and the public one-click unsubscribe link. Both verify
// their own signature/token and never require an administrator session. The
// email webhook mounts before /api/internal: the internal router has a
// catch-all that would otherwise shadow it.
app.route('/api/internal/email/events', emailWebhookRoutes)
app.route('/api/internal/whatsapp/events', whatsappBridgeRoutes)
// Payment callback routes must be mounted before the internal catch-all.
app.route('/api/internal', createMpesaCallbackRoutes())
app.route('/api/internal', internalRoutes)
app.route('/api/public/customers', createPublicCustomerRoutes())
app.route('/api/public/megapay', createPublicMegaPayRoutes())
app.route('/api/public/commercial', createPublicCommercialRoutes())
app.route('/api/public/restaurants', createPublicRestaurantRoutes())
app.route('/api/public/sites', createPublicSiteOrderRoutes())
app.route('/api/public', createPublicPurchaseRoutes())
app.route('/api/email/unsubscribe', unsubscribeRoutes)

app.get('/preview/:leadId', async (c) => {
  const db = c.env.DB
  if (!db) return c.text('Preview unavailable.', 503)
  const lead = await db.prepare('SELECT business_name, category, town FROM leads WHERE id = ?').bind(c.req.param('leadId')).first<{ business_name: string; category: string | null; town: string | null }>()
  if (!lead) return c.text('Preview not found.', 404)
  const safe = (value: string) => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  const origin = new URL(c.req.url).origin
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${safe(lead.business_name)} - My Restaurant preview</title><meta property="og:title" content="${safe(lead.business_name)}"><meta property="og:description" content="Preview ordering website for ${safe(lead.business_name)}"><meta property="og:image" content="${origin}/images/og/restaurant.jpg"><meta property="og:type" content="website"><meta property="og:url" content="${origin}/preview/${c.req.param('leadId')}"></head><body style="font-family:sans-serif;max-width:640px;margin:40px auto;padding:0 16px"><h1>${safe(lead.business_name)}</h1><p>${safe(lead.category ?? 'Food business')} in ${safe(lead.town ?? 'Kenya')}</p><p>This is a preview concept of an online ordering website built for ${safe(lead.business_name)}. Customers could browse the menu and place orders online.</p></body></html>`
  return c.html(html)
})

app.get('/demo/:previewId', async (c) => {
  const db = c.env.DB
  if (!db) return c.text('Preview unavailable.', 503)
  const row = await db.prepare('SELECT business_name, category, theme, content, status FROM demo_previews WHERE id = ?').bind(c.req.param('previewId')).first<{ business_name: string; category: string; theme: string; content: string; status: string }>()
  if (!row) return c.text('Preview not found.', 404)
  let content: SiteContent = {}
  try { content = JSON.parse(row.content) } catch {}
  const category = row.category as DemoCategoryKey
  const story = DEMO_STORY[category]
  // Old demo previews stored only the sample products of that time. Replace
  // those with the current category menu, while keeping admin-written custom
  // menus.
  content.products = resolveDemoProducts(category, content.products)
  if (story) {
    if (!content.tagline || /^Order online from /.test(content.tagline)) content.tagline = story.tagline
    if (!content.about || /^A preview of an online ordering website/.test(content.about)) content.about = story.about
  }
  if (!content.location) content.location = 'Nairobi, Kenya'
  if (!content.deliveryNote) content.deliveryNote = 'Delivery and collection available.'
  const origin = new URL(c.req.url).origin
  return c.html(renderSitePage({
    mode: 'preview',
    businessName: row.business_name,
    category: row.category,
    content,
    themeKey: row.theme,
    previewId: c.req.param('previewId'),
    origin,
    pagePath: `/demo/${c.req.param('previewId')}`,
  }))
})

// Public demo entry point: ensures a demo preview exists for the requested
// category (creating a system lead and preview on first use) then redirects.
app.get('/demo/category/:category', async (c) => {
  const db = c.env.DB
  if (!db) return c.text('Preview unavailable.', 503)
  const category = c.req.param('category')
  if (!DEMO_CATEGORIES.some((item) => item.key === category)) return c.text('Unknown category.', 404)
  const existing = await db.prepare('SELECT id, theme FROM demo_previews WHERE category = ? ORDER BY updated_at DESC LIMIT 1').bind(category).first<{ id: string; theme: string }>()
  if (existing) {
    // The category demo always opens on the colour theme that matches its food
    // (burger stays orange-free green + gold). A customer can still pick any
    // other theme on the preview page and that choice is saved.
    const wanted = recommendedTheme(category)
    if (category !== 'burger' && existing.theme !== wanted) {
      await db.prepare('UPDATE demo_previews SET theme = ? WHERE id = ?').bind(wanted, existing.id).run()
    }
    return c.redirect(`/demo/${existing.id}`, 302)
  }
  const sampleNames: Record<string, string> = {
    burger: "Mama Njeri's Burger House",
    pizza: 'Pizza Roma',
    chicken: 'Crispy Chicken Point',
    shawarma: 'Shawarma Hub',
    'nyama-choma': 'Nyama Choma Spot',
    fish: 'Fish Point Grill',
    restaurant: 'Home Taste Restaurant',
    bakery: 'Fresh Oven Bakery',
    'cake-studio': 'Sweet Cake Studio',
    pastry: 'Pastry Corner',
    cafe: 'Cafe Kisima',
  }
  const businessName = sampleNames[category] ?? category
  const leadId = newId()
  const now = nowIso()
  await db.prepare(`INSERT INTO leads (id, business_name, name_key, category, subcategory, description, business_model, offerings, website_status, website_url, website_domain, website_issues, location, town, county, shopping_mall, branch, maps_url, status, qualification, outreach_ready, sources, source_url, verification, physically_visited, contacted, priority, duplicate_of, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, '', '', 'ready_made', '[]', 'none', '', '', '[]', 'CBD', 'Nairobi', '', '', '', '', 'draft', 'incomplete', 0, '[]', '', 'manual', 0, 0, 0, NULL, 'system', ?, ?)`).bind(leadId, businessName, businessName.toLowerCase().replace(/[^a-z0-9]+/g, ''), category, now, now).run()
  await db.prepare("INSERT INTO lead_permissions (lead_id, status, channels, created_at, updated_at) VALUES (?, 'not_obtained', '[]', ?, ?)").bind(leadId, now, now).run()
  const story = DEMO_STORY[category as DemoCategoryKey]
  const preview = await generatePreview(db, 'system', leadId, {
    category: category as any,
    content: { businessName, ...(story ? { tagline: story.tagline, about: story.about } : {}) },
    status: 'draft',
  })
  await approvePreview(db, 'system', preview.id)
  return c.redirect(`/demo/${preview.id}`, 302)
})


async function liveSiteHtml(db: D1Database, site: LiveSite, origin = ''): Promise<string> {
  await ensureMenuSeeded(db, site.websiteId)
  const [menu, settings] = await Promise.all([menuForPublic(db, site.websiteId), getOrderSettings(db, site.websiteId)])
  return renderSitePage({
    mode: 'live',
    businessName: site.businessName,
    category: site.category,
    content: site.content,
    themeKey: site.themeKey,
    orderRef: site.subdomain || site.websiteId,
    menu: menu.map((item) => ({
      id: item.id,
      name: item.name,
      description: item.description,
      priceMinor: item.priceMinor,
      category: item.category,
      variants: item.variants,
      extras: item.extras,
    })),
    orderSettings: settings,
    origin,
  })
}

// Public live website for a purchased and launched customer. It uses the same
// layout, theme and motion as the approved preview, without the preview labels,
// theme picker or checkout form.
app.get('/site/:ref', async (c) => {
  const db = c.env.DB
  if (!db) return c.text('Website unavailable.', 503)
  const site = await findLiveSiteByRef(db, c.req.param('ref'))
  if (!site) return c.text('Website not found or not live yet.', 404)
  return c.html(await liveSiteHtml(db, site, new URL(c.req.url).origin))
})

// SEO: robots.txt and sitemap.xml for every host (marketing site and live sites).
app.get('/robots.txt', (c) => {
  const origin = new URL(c.req.url).origin
  const body = `User-agent: *\nAllow: /\n\nSitemap: ${origin}/sitemap.xml\n`
  return c.text(body, 200, { 'Content-Type': 'text/plain; charset=utf-8' })
})

app.get('/sitemap.xml', (c) => {
  const requestUrl = new URL(c.req.url)
  const origin = requestUrl.origin
  const host = requestUrl.hostname.toLowerCase()
  let appHost = ''
  try {
    const config = readConfig(c.env)
    if (config.origin) appHost = new URL(config.origin).hostname.toLowerCase()
  } catch {}
  const isMarketingHost =
    !appHost ||
    host === appHost ||
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host.endsWith('.freebuff.site') ||
    host.endsWith('.workers.dev')
  const urls = [`${origin}/`]
  if (isMarketingHost) {
    // Public demo pages (one per food category) so search engines can discover
    // and index the live, interactive demos.
    const demoCategories = DEMO_CATEGORIES.map((item) => item.key)
    for (const key of demoCategories) urls.push(`${origin}/demo/category/${key}`)
    // Crawlable landing pages targeting high-value search queries.
    for (const slug of ['restaurant-website-kenya', 'restaurant-website-cost-kenya', 'online-ordering-system-kenya']) urls.push(`${origin}/${slug}/`)
    // Blog and guides.
    urls.push(`${origin}/blog/`)
    urls.push(`${origin}/blog/rss.xml`)
    for (const slug of ['how-to-get-restaurant-website-kenya', 'best-online-ordering-system-kenya', 'why-restaurant-needs-website-kenya', 'restaurant-website-cost-kenya', 'mpesa-online-ordering-restaurants-kenya', 'increase-restaurant-sales-online-kenya', 'restaurant-website-design-kenya', 'restaurant-delivery-ordering-system-kenya', 'take-food-orders-online-kenya', 'restaurant-menu-online-kenya', 'small-restaurant-website-kenya', 'rank-restaurant-google-kenya', 'monthly-vs-lifetime-restaurant-website-kenya']) urls.push(`${origin}/blog/${slug}/`)
  }
  const entries = urls.map((u) => `  <url><loc>${u}</loc><changefreq>weekly</changefreq><priority>${u === `${origin}/` ? '1.0' : '0.8'}</priority></url>`).join('\n')
  const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`
  return c.text(body, 200, { 'Content-Type': 'application/xml; charset=utf-8' })
})

// IndexNow: serves the verification key file for any host and exposes an endpoint
// that pings Bing (and other IndexNow engines) with changed URLs.
app.get(`/${INDEXNOW_KEY}.txt`, (c) => {
  return c.text(INDEXNOW_KEY, 200, { 'Content-Type': 'text/plain; charset=utf-8' })
})

app.post('/api/indexnow', async (c) => {
  const body = await c.req.json().catch(() => ({} as any))
  const requestOrigin = new URL(c.req.url).origin.replace(/\/+$/, '')
  const host = (typeof body?.host === 'string' && body.host) || new URL(c.req.url).hostname
  const urlList = Array.isArray(body?.urlList) && body.urlList.length ? body.urlList : [`${requestOrigin}/`]
  const keyLocation = `${requestOrigin}/${INDEXNOW_KEY}.txt`
  try {
    const res = await fetch('https://api.indexnow.org/indexnow', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ host, key: INDEXNOW_KEY, keyLocation, urlList }),
    })
    const text = await res.text().catch(() => '')
    return c.json({ ok: res.ok, status: res.status, body: text.slice(0, 500) })
  } catch (err) {
    return c.json({ ok: false, error: String(err) }, 500)
  }
})

app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404))

app.all('*', async (c) => {
  const method = c.req.method
  if ((method === 'GET' || method === 'HEAD') && c.env.DB) {
    let host = ''
    let path = ''
    try { const parsed = new URL(c.req.url); host = parsed.hostname.toLowerCase(); path = parsed.pathname } catch {}
    let appHost = ''
    try {
      const config = readConfig(c.env)
      if (config.origin) appHost = new URL(config.origin).hostname.toLowerCase()
    } catch {}
    const isLocal = host === 'localhost' || host === '127.0.0.1' || host.endsWith('.freebuff.site')
    const isAsset = path.startsWith('/assets/') || path.startsWith('/images/') || /\.[a-z0-9]{2,5}$/i.test(path)
    if (host && !isLocal && host !== appHost && !isAsset) {
      try {
        const site = await findLiveSiteForHost(c.env.DB, host)
        if (site) return c.html(await liveSiteHtml(c.env.DB, site, new URL(c.req.url).origin))
      } catch {
        // A missing or not-yet-migrated database must not block static assets.
      }
    }
  }
  return c.env.ASSETS.fetch(c.req.raw)
})

async function isMarketingHost(host: string, env: Env): Promise<boolean> {
  let appHost = ''
  try {
    const config = readConfig(env)
    if (config.origin) appHost = new URL(config.origin).hostname.toLowerCase()
  } catch {}
  if (!appHost) return true
  if (host === appHost) return true
  if (host === 'localhost' || host === '127.0.0.1') return true
  if (host.endsWith('.freebuff.site') || host.endsWith('.workers.dev')) return true
  return false
}

let contentChangeChecked = false

async function pingIndexNowIfContentChanged(env: Env, origin: string): Promise<void> {
  if (BUILD_ID === 'dev') return
  if (!env.DB) return
  let host = ''
  try { host = new URL(origin).hostname.toLowerCase() } catch { return }
  if (!(await isMarketingHost(host, env))) return
  if (contentChangeChecked) return
  contentChangeChecked = true
  try {
    const row = await env.DB.prepare("SELECT value FROM system_settings WHERE key = 'indexnow_content_version'").first<{ value: string }>()
    let last = ''
    try { last = row ? (JSON.parse(row.value)?.version ?? '') : '' } catch {}
    if (last === BUILD_ID) return
    const cleanOrigin = origin.replace(/\/+$/, '')
    await Promise.all([
      pingIndexNow(cleanOrigin, marketingUrls(cleanOrigin)).catch(() => {}),
      env.DB.prepare("INSERT INTO system_settings (key, value, updated_at, updated_by) VALUES ('indexnow_content_version', ?, ?, 'system') ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").bind(JSON.stringify({ version: BUILD_ID }), nowIso()).run().catch(() => {}),
    ])
  } catch {
    // Never break the request flow.
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url)
    const isAdminPath = url.pathname === '/admin' || url.pathname.startsWith('/admin/')

    // Redirect www to the apex domain so visitors who type www still reach the site.
    const host = url.hostname.toLowerCase()
    if (host === 'www.myrestaurant.cc.cd') {
      url.hostname = 'myrestaurant.cc.cd'
      return Response.redirect(url.toString(), 301)
    }

    // Administrator sign-in is password based and handled by /api/admin/auth;
    // no third-party auth wrapper sits in front of the storefront or the API.
    // Automatic IndexNow ping when marketing content changes (deploy). The daily
    // cron remains the fallback when no request triggers this first.
    if (request.method === 'GET') {
      try {
        ctx.waitUntil(pingIndexNowIfContentChanged(env, url.origin))
      } catch {
        // waitUntil may be unavailable in some test harnesses; ignore.
      }
    }
    const startedAt = Date.now()
    let response: Response
    try {
      response = await app.fetch(request, env, ctx)
    } catch (error) {
      if (env.DB && url.pathname.startsWith('/api/')) {
        const task = Promise.all([
          recordApiRequest(env.DB, { path: url.pathname, status: 500, durationMs: Date.now() - startedAt }),
          reportIncident(env.DB, {
            fingerprint: `api.unhandled_error:${url.pathname.split('/').slice(0, 4).join('/')}`,
            severity: 'high',
            title: 'Unhandled API error',
            detail: { path: url.pathname, message: error instanceof Error ? error.message : String(error) },
            request,
          }),
        ]).catch(() => undefined)
        ctx.waitUntil(task)
      }
      throw error
    }

    if (env.DB && url.pathname.startsWith('/api/')) {
      const task = Promise.all([
        recordApiRequest(env.DB, { path: url.pathname, status: response.status, durationMs: Date.now() - startedAt }),
        response.status >= 500
          ? reportIncident(env.DB, {
              fingerprint: `api.server_error:${url.pathname.split('/').slice(0, 4).join('/')}`,
              severity: 'high',
              title: 'API returned a server error',
              detail: { path: url.pathname, status: response.status },
              request,
            })
          : Promise.resolve(),
      ]).catch(() => undefined)
      ctx.waitUntil(task)
    }

    return applySecurityHeaders(response, request, {
      admin: isAdminPath,
      csp: readConfig(env).appEnv !== 'development',
    })
  },

  async scheduled(_controller: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
    // Run due jobs when the cron trigger fires (every minute)
    try {
      const db = env.DB
      if (!db) return
      await ensureSchema(db)
      // Run due jobs with a limit of 10, similar to the /tick endpoint
      const summary = await runDueJobs(db, env, { worker: `tick:${crypto.randomUUID().slice(0, 8)}`, limit: 10 })
      // D1 counts every row and index entry written. Record the tick only when
      // it claimed work, so idle ticks do not spend the daily write allowance.
      if (summary.claimed > 0) {
        await recordAudit(db, { action: 'system.cron_tick', metadata: { ...summary, at: new Date().toISOString() } })
      }
      // Keep the autonomous engine chain alive: if the engine is enabled and no
      // scheduler job is queued, queue one now.
      try {
        await ensureSchedulerQueued(db)
      } catch {
        // A scheduler enqueue failure must not fail the scheduled handler.
      }
      // Queue one verified daily backup (idempotent per UTC day).
      try {
        await ensureDailyBackupQueued(db)
      } catch {
        // A backup enqueue failure must not fail the scheduled handler.
      }
      // Queue one daily renewal invoice/reminder pass (never starts a payment).
      try {
        await ensureRenewalCycleQueued(db)
      } catch {
        // A renewal enqueue failure must not fail the scheduled handler.
      }
      // Ping IndexNow at most once per day for the marketing site URLs.
      try {
        const today = new Date().toISOString().slice(0, 10)
        const row = await db.prepare("SELECT value FROM system_settings WHERE key = 'indexnow_last_ping'").first<{ value: string }>()
        let last = ''
        try { last = row ? (JSON.parse(row.value)?.date ?? '') : '' } catch {}
        if (last !== today) {
          const origin = (env.APP_ORIGIN ?? '').trim().replace(/\/+$/, '')
          if (origin) {
            // Fire and forget; do not block the cron tick.
            pingIndexNow(origin, marketingUrls(origin)).catch(() => {})
            await db.prepare("INSERT INTO system_settings (key, value, updated_at, updated_by) VALUES ('indexnow_last_ping', ?, ?, 'system') ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").bind(JSON.stringify({ date: today }), nowIso()).run()
          }
        }
      } catch {
        // IndexNow ping failure must not fail the scheduled handler.
      }
      // Clean up WhatsApp auth key rows from old sessions once per day, in a
      // small batch. Clearing the auth state switches epoch instead of deleting
      // thousands of rows at once.
      try {
        const day = new Date().toISOString().slice(0, 10)
        const marker = await db.prepare("SELECT value FROM system_settings WHERE key = 'whatsapp_auth_sweep_day'").first<{ value: string }>()
        let swept = ''
        try { swept = marker ? (JSON.parse(marker.value)?.date ?? '') : '' } catch {}
        if (swept !== day) {
          const epochRow = await db.prepare("SELECT value FROM whatsapp_auth_state WHERE key = '__epoch__'").first<{ value: string }>()
          if (epochRow?.value) {
            const stale = await db
              .prepare("SELECT key FROM whatsapp_auth_state WHERE key <> '__epoch__' AND key NOT LIKE ? LIMIT 400")
              .bind(`${epochRow.value}|%`)
              .all<{ key: string }>()
            const rows = stale.results ?? []
            const statement = db.prepare('DELETE FROM whatsapp_auth_state WHERE key = ?')
            for (let i = 0; i < rows.length; i += 100) {
              await db.batch(rows.slice(i, i + 100).map((row) => statement.bind(row.key)))
            }
            await db.prepare("INSERT INTO system_settings (key, value, updated_at, updated_by) VALUES ('whatsapp_auth_sweep_day', ?, ?, 'system') ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").bind(JSON.stringify({ date: day }), nowIso()).run()
          }
        }
      } catch {
        // Auth cleanup must not fail the scheduled handler.
      }
    } catch (error) {
      // Log error but don't crash the scheduled handler
      console.error('Scheduled tick error:', error)
      if (env.DB) {
        try {
          await reportIncident(env.DB, {
            fingerprint: 'scheduler.cron_failure',
            severity: 'critical',
            title: 'Scheduled job runner failed',
            detail: { message: error instanceof Error ? error.message : String(error) },
          })
        } catch {
          // Never throw from the scheduled handler.
        }
      }
    }
  },
}
