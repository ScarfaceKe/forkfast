import { Hono } from 'hono'

import { CATEGORIES, MENU } from '../data'
import { readConfig } from '../server/config'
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
app.route('/api/internal', internalRoutes)
app.route('/api/public/customers', createPublicCustomerRoutes())
app.route('/api/public/megapay', createPublicMegaPayRoutes())
app.route('/api/public/commercial', createPublicCommercialRoutes())
app.route('/api/public', createPublicPurchaseRoutes())
app.route('/api/internal', createMpesaCallbackRoutes())
app.route('/api/email/unsubscribe', unsubscribeRoutes)

app.get('/preview/:leadId', async (c) => {
  const db = c.env.DB
  if (!db) return c.text('Preview unavailable.', 503)
  const lead = await db.prepare('SELECT business_name, category, town FROM leads WHERE id = ?').bind(c.req.param('leadId')).first<{ business_name: string; category: string | null; town: string | null }>()
  if (!lead) return c.text('Preview not found.', 404)
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${lead.business_name} - Forkfast preview</title></head><body style="font-family:sans-serif;max-width:640px;margin:40px auto;padding:0 16px"><h1>${lead.business_name}</h1><p>${lead.category ?? 'Food business'} in ${lead.town ?? 'Kenya'}</p><p>This is a preview concept of an online ordering website built for ${lead.business_name}. Customers could browse the menu and place orders online.</p></body></html>`
  return c.html(html)
})

app.get('/demo/:previewId', async (c) => {
  const db = c.env.DB
  if (!db) return c.text('Preview unavailable.', 503)
  const row = await db.prepare('SELECT business_name, category, theme, content, status FROM demo_previews WHERE id = ?').bind(c.req.param('previewId')).first<{ business_name: string; category: string; theme: string; content: string; status: string }>()
  if (!row) return c.text('Preview not found.', 404)
  let content: any = {}
  try { content = JSON.parse(row.content) } catch {}
  const themeColors: Record<string, { primary: string; accent: string }> = {
    'deep-green-gold': { primary: '#1f6f43', accent: '#f4c430' },
    'deep-red-gold': { primary: '#8b1a1a', accent: '#d4a017' },
    'navy-amber': { primary: '#1e3a5f', accent: '#f59e0b' },
    'chocolate-sand': { primary: '#5a3825', accent: '#d9c2a3' },
    'charcoal-flame': { primary: '#2b2b2b', accent: '#ff6a00' },
    'deep-teal-citrus': { primary: '#0f5e5e', accent: '#f5b700' },
  }
  const t = themeColors[row.theme] ?? themeColors['deep-teal-citrus']
  const previewId = c.req.param('previewId')
  const products = (content.products ?? []).map((p: any) => `<li class="product"><strong>${escapeHtml(p.name)}</strong><p>${escapeHtml(p.description ?? '')}</p><p>${p.price != null ? 'KSh ' + p.price : 'Price on request'}</p></li>`).join('')
  const themeList = Object.keys(themeColors).map((key) => `<button class="swatch" data-theme="${key}" style="background:${themeColors[key].primary};border:3px solid ${themeColors[key].accent}">${key.replace(/-/g, ' ')}</button>`).join('')
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(row.business_name)} - Preview</title><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
:root{--primary:${t.primary};--accent:${t.accent}}
*{box-sizing:border-box}
body{font-family:sans-serif;margin:0;background:#f7f7f7;color:#222}
.banner{background:var(--primary);color:#fff;padding:12px;text-align:center;font-size:13px}
header{background:var(--primary);color:#fff;padding:40px 20px;text-align:center}
main{max-width:960px;margin:20px auto;padding:0 16px}
.card{background:#fff;border:1px solid #ddd;border-radius:8px;padding:16px;margin-bottom:16px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;list-style:none;padding:0}
.product{border:1px solid #ddd;padding:12px;border-radius:8px;background:#fff}
.swatches{display:flex;flex-wrap:wrap;gap:8px}
.swatch{color:#fff;padding:8px 10px;border-radius:6px;cursor:pointer;font-size:12px;text-transform:capitalize}
.purchase{border:2px dashed #999;border-radius:8px;padding:16px;margin-top:24px}
input,select{width:100%;padding:8px;margin:6px 0;border:1px solid #ccc;border-radius:4px}
button.primary{background:var(--primary);color:#fff;border:none;padding:10px 16px;border-radius:6px;cursor:pointer}
.status{margin-top:8px;font-size:14px}
</style></head><body>
<div class="banner">PREVIEW ONLY — not a live website. Ordering and payments are disabled.</div>
<header><h1>${escapeHtml(row.business_name)}</h1><p>${escapeHtml(content.tagline ?? '')}</p></header>
<main>
<section class="card"><h2>About</h2><p>${escapeHtml(content.about ?? '')}</p><p><strong>Location:</strong> ${escapeHtml(content.location ?? '—')}</p><p><strong>Contact:</strong> ${escapeHtml(content.contactPhone ?? '—')}</p></section>
<section class="card"><h2>Menu</h2><ul class="grid">${products}</ul></section>
<section class="card"><h2>Choose your website colour</h2><div class="swatches" id="swatches">${themeList}</div></section>
<section class="purchase" id="purchase"><h2>Love your website? Make it yours.</h2><p id="price">Loading price...</p><label>Your name<input id="custName"></label><label>Business name<input id="bizName" value="${escapeHtml(row.business_name)}"></label><label>Kenyan phone (2547...)<input id="custPhone"></label><label>Email (optional)<input id="custEmail"></label><button class="primary" id="buyBtn">Proceed to checkout</button><div class="status" id="status"></div></section>
</main>
<script>
const previewId='${previewId}';
const themes=${JSON.stringify(themeColors)};
function applyTheme(key){const t=themes[key];if(!t)return;document.documentElement.style.setProperty('--primary',t.primary);document.documentElement.style.setProperty('--accent',t.accent);localStorage.setItem('forkfast-theme-'+previewId,key);fetch('/api/public/demo/'+previewId+'/theme',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({themeKey:key})}).catch(()=>{});}
document.querySelectorAll('.swatch').forEach(b=>b.addEventListener('click',()=>applyTheme(b.dataset.theme)));
const saved=localStorage.getItem('forkfast-theme-'+previewId);if(saved)applyTheme(saved);
fetch('/api/public/pricing').then(r=>r.json()).then(d=>{const p=d.data.pricing;const total=(p.standardPriceMinor+p.setupFeeMinor)/100;document.getElementById('price').textContent='Total payable: KSh '+total.toFixed(2)+' (includes setup fee). Monthly maintenance: KSh '+(p.maintenanceMonthlyMinor/100).toFixed(2)+'/month.';}).catch(()=>{document.getElementById('price').textContent='Pricing not available.';});
fetch('/api/public/demo/'+previewId+'/events',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({eventType:'opened'})}).catch(()=>{});
document.getElementById('buyBtn').addEventListener('click',async()=>{const status=document.getElementById('status');status.textContent='Starting checkout...';const body={customerName:document.getElementById('custName').value,businessName:document.getElementById('bizName').value,customerPhone:document.getElementById('custPhone').value,customerEmail:document.getElementById('custEmail').value,themeKey:localStorage.getItem('forkfast-theme-'+previewId)||'${row.theme}'};try{const r=await fetch('/api/public/demo/'+previewId+'/checkout',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const d=await r.json();if(!r.ok){status.textContent=d.error?.message||'Checkout failed.';return;}status.textContent='Checkout started. Check your phone for the M-Pesa prompt. Reference: '+d.data.checkoutRequestId;}catch(e){status.textContent='Network error.';}});
</script></body></html>`
  return c.html(html)
})

function escapeHtml(value: string): string {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404))

app.all('*', (c) => c.env.ASSETS.fetch(c.req.raw))

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url)
    const isAdminPath = url.pathname === '/admin' || url.pathname.startsWith('/admin/')

    // Administrator sign-in is password based and handled by /api/admin/auth;
    // no third-party auth wrapper sits in front of the storefront or the API.
    const response = await app.fetch(request, env, ctx)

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
      await recordAudit(db, { action: 'system.cron_tick', metadata: { ...summary, at: new Date().toISOString() } })
      // Keep the autonomous engine chain alive: if the engine is enabled and no
      // scheduler job is queued, queue one now.
      try {
        await ensureSchedulerQueued(db)
      } catch {
        // A scheduler enqueue failure must not fail the scheduled handler.
      }
    } catch (error) {
      // Log error but don't crash the scheduled handler
      console.error('Scheduled tick error:', error)
    }
  },
}
