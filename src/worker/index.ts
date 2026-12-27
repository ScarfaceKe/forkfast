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
import { DEMO_HERO_PHOTOS, DEMO_STYLE_THEME, DEMO_THEMES, demoPhotoForProduct } from '../shared/demo'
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
  const previewId = c.req.param('previewId')
  const category = row.category as string
  const heroPhoto = (typeof content.heroImage === 'string' && content.heroImage.trim())
    ? content.heroImage
    : (DEMO_HERO_PHOTOS[category as keyof typeof DEMO_HERO_PHOTOS] ?? DEMO_HERO_PHOTOS.restaurant)
  const products = (content.products ?? []).map((p: any, index: number) => {
    const img = (typeof p.image === 'string' && p.image)
      ? p.image
      : demoPhotoForProduct(category, p.name, index)
    return `<li class="dish reveal" style="transition-delay:${Math.min(index, 5) * 60}ms"><div class="dish-photo"><img src="${img}" alt="${escapeHtml(p.name)}" loading="lazy"></div><div class="dish-body"><h3>${escapeHtml(p.name)}</h3><p>${escapeHtml(p.description ?? '')}</p><span class="price">${p.price != null ? 'KSh ' + p.price : 'Price on request'}</span></div></li>`
  }).join('')
  const initialTheme = DEMO_THEMES.find((theme) => theme.key === row.theme) ?? DEMO_THEMES.find((theme) => theme.key === DEMO_STYLE_THEME)!
  const themeSwatches = DEMO_THEMES.map((theme) => `<button type="button" class="theme-swatch${theme.key === initialTheme.key ? ' active' : ''}" data-theme="${theme.key}" aria-pressed="${theme.key === initialTheme.key}"><span class="swatch-dots" aria-hidden="true"><i style="background:${theme.primary}"></i><i style="background:${theme.accent}"></i></span>${escapeHtml(theme.label)}</button>`).join('')
  const logoMark = `<svg viewBox="0 0 40 40" class="mark" aria-hidden="true"><path d="M6 26c4 6 12 9 20 6" stroke="#f7c32e" stroke-width="3.4" fill="none" stroke-linecap="round"/><path d="M3 19c2 4 5 7 9 8.5" stroke="#f7c32e" stroke-width="3.4" fill="none" stroke-linecap="round" opacity=".55"/><path d="M17 5v9a4 4 0 0 0 3 3.8V33a2 2 0 0 0 4 0V17.8A4 4 0 0 0 27 14V5M22 5v8M33 5c-2.2 0-3.6 4.4-3.6 10 0 2 1 3.6 2.6 4V33a2 2 0 0 0 4 0V5z" stroke="currentColor" stroke-width="2.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(row.business_name)} - Preview</title><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Outfit:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<style>
:root{--forest:${initialTheme.primary};--forest-2:color-mix(in srgb,var(--forest) 72%,#000);--leaf:color-mix(in srgb,var(--forest) 84%,#fff);--leaf-2:color-mix(in srgb,var(--forest) 72%,#fff);--sun:${initialTheme.accent};--sun-2:color-mix(in srgb,var(--sun) 78%,#fff);--lime:color-mix(in srgb,var(--sun) 45%,#fff);--lime-soft:color-mix(in srgb,var(--sun) 16%,#fff);--card:#f4f4f1;--card-2:#ebebe6;--line:#e4e5df;--line-strong:#cfd1c8;--ink:#121813;--muted:#535b55;--on-forest-muted:rgba(255,255,255,.78)}
*{box-sizing:border-box}
html{scroll-behavior:smooth}
body{margin:0;font-family:'Outfit',ui-sans-serif,system-ui,-apple-system,sans-serif;background:#fff;color:var(--ink);-webkit-font-smoothing:antialiased}
img{display:block}
.container{width:100%;max-width:1200px;margin:0 auto;padding:0 clamp(16px,5vw,64px)}
.topbar{position:sticky;top:0;z-index:30;background:var(--forest);color:#fff;transition:box-shadow .26s cubic-bezier(.22,1,.36,1)}
.topbar.scrolled{box-shadow:0 10px 30px -18px rgba(0,0,0,.6)}
.topbar-inner{display:flex;align-items:center;justify-content:space-between;gap:16px;height:72px}
.brand{display:inline-flex;align-items:center;gap:10px;font-weight:600;font-size:20px;letter-spacing:-.02em;color:inherit;text-decoration:none}
.mark{width:32px;height:32px}
.preview-pill{border:1.5px solid rgba(255,255,255,.55);border-radius:999px;padding:6px 14px;font-size:13px;color:var(--on-forest-muted)}
.preview-banner{background:var(--sun);color:var(--ink);font-size:13px;font-weight:600;padding:8px 0;text-align:center}
.hero{background:var(--forest);color:#fff;overflow:hidden}
.hero-grid{display:grid;grid-template-columns:1.1fr .9fr;gap:clamp(24px,5vw,64px);align-items:center;padding-top:clamp(40px,6vw,72px);padding-bottom:clamp(40px,6vw,72px)}
.hero h1{margin:0;font-size:clamp(2.4rem,1.4rem+4vw,4.6rem);line-height:1.02;letter-spacing:-.03em;font-weight:700}
.accent{color:var(--sun)}
.hero-body{margin:24px 0 0;max-width:460px;font-size:17px;line-height:1.7;color:var(--on-forest-muted)}
.btn-sun{display:inline-flex;align-items:center;justify-content:center;border:0;border-radius:999px;background:var(--sun);color:var(--ink);font:inherit;font-weight:600;font-size:16px;min-height:52px;padding:0 28px;text-decoration:none;cursor:pointer;transition:background .15s ease,transform .15s ease,box-shadow .15s ease;margin-top:28px}
.btn-sun:hover{background:var(--sun-2);box-shadow:0 10px 24px -10px color-mix(in srgb,var(--sun) 90%,transparent)}
.btn-sun:active{transform:translateY(1px) scale(.98)}
@keyframes fadeUp{from{opacity:0;transform:translateY(24px)}to{opacity:1;transform:none}}
@keyframes floaty{0%,100%{transform:translateY(0) rotate(0)}50%{transform:translateY(-12px) rotate(-1.5deg)}}
@keyframes spinSlow{to{transform:rotate(360deg)}}
.hero-copy{animation:fadeUp .7s cubic-bezier(.22,1,.36,1) both}
.hero-visual{position:relative;display:flex;justify-content:center;animation:fadeUp .8s .1s cubic-bezier(.22,1,.36,1) both}
.hero-visual::before{content:'';position:absolute;inset:8% 4% 0;border-radius:50%;background:radial-gradient(closest-side,color-mix(in srgb,var(--sun) 32%,transparent),transparent)}
.hero-photo{position:relative;width:100%;max-width:440px;aspect-ratio:1/1;object-fit:cover;border-radius:36px;box-shadow:0 30px 40px -20px rgba(0,0,0,.55);animation:floaty 6s ease-in-out infinite}
.sparkle{position:absolute;bottom:-4%;left:-2%;width:44px;height:44px;z-index:2;pointer-events:none;animation:spinSlow 14s linear infinite}
.reveal{opacity:0;transform:translateY(18px);transition:opacity .55s cubic-bezier(.22,1,.36,1),transform .55s cubic-bezier(.22,1,.36,1)}
.reveal.in{opacity:1;transform:none}
.section{padding:clamp(44px,6vw,80px) 0;scroll-margin-top:88px}
.section-head{text-align:center;margin-bottom:36px}
.section-head h2{margin:0;font-size:clamp(1.9rem,1.2rem+1.8vw,2.6rem);line-height:1.1;font-weight:600;letter-spacing:-.02em}
.section-head p{margin:12px auto 0;max-width:560px;color:var(--muted);font-size:16px;line-height:1.6}
.menu-grid{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:20px}
.dish{display:flex;flex-direction:column;background:var(--card);border-radius:20px;padding:18px;transition:transform .26s cubic-bezier(.22,1,.36,1),background-color .26s,box-shadow .26s}
.dish:hover{transform:translateY(-4px);background:var(--card-2);box-shadow:0 1px 2px rgba(18,24,19,.04),0 10px 30px -14px rgba(18,24,19,.18)}
.dish-photo{background:#fff;border-radius:14px;overflow:hidden;aspect-ratio:16/10}
.dish-photo img{width:100%;height:100%;object-fit:cover;transition:transform .52s cubic-bezier(.22,1,.36,1)}
.dish:hover .dish-photo img{transform:scale(1.06) rotate(-1.5deg)}
.dish-body{padding-top:14px}
.dish-body h3{margin:0;font-size:18px;line-height:1.25;font-weight:600;letter-spacing:-.01em}
.dish-body p{margin:6px 0 0;font-size:14px;line-height:1.5;color:var(--muted)}
.price{display:inline-block;margin-top:12px;font-size:15px;font-weight:600;color:var(--leaf)}
.about-card{display:grid;grid-template-columns:1.2fr .8fr;gap:clamp(24px,4vw,48px);background:var(--lime-soft);border-radius:28px;padding:clamp(24px,4vw,48px);transition:background-color .3s ease}
.theme-card{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:24px;background:var(--card);border-radius:24px;padding:clamp(22px,3vw,36px)}
.theme-copy{max-width:440px}
.theme-copy h2{margin:0;font-size:clamp(1.5rem,1.1rem+1.2vw,2rem);font-weight:600;letter-spacing:-.02em}
.theme-copy p{margin:8px 0 0;font-size:15px;line-height:1.55;color:var(--muted)}
.swatches{display:flex;flex-wrap:wrap;gap:10px;align-items:center}
.theme-swatch{display:inline-flex;align-items:center;gap:8px;border:1.5px solid var(--line-strong);background:#fff;color:var(--ink);border-radius:999px;padding:9px 14px;font:inherit;font-size:13px;font-weight:500;cursor:pointer;transition:transform .2s cubic-bezier(.22,1,.36,1),border-color .2s,box-shadow .2s}
.theme-swatch:hover{transform:translateY(-2px);border-color:var(--forest)}
.theme-swatch.active{border-color:var(--forest);box-shadow:0 0 0 2px var(--forest)}
.swatch-dots{display:inline-flex;gap:3px}
.swatch-dots i{display:block;width:14px;height:14px;border-radius:50%;border:1px solid rgba(0,0,0,.12)}
.about-card h2{margin:0 0 12px;font-size:clamp(1.5rem,1.1rem+1.2vw,2rem);font-weight:600;letter-spacing:-.02em}
.about-copy p{margin:0;font-size:16px;line-height:1.65;color:var(--muted)}
.facts{margin:0;display:grid;gap:14px}
.facts div{background:#fff;border-radius:16px;padding:14px 16px;transition:transform .26s cubic-bezier(.22,1,.36,1),box-shadow .26s}
.facts div:hover{transform:translateY(-2px);box-shadow:0 10px 30px -14px rgba(18,24,19,.18)}
.facts dt{font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
.facts dd{margin:4px 0 0;font-size:15px;line-height:1.45}
.purchase-band{background:var(--forest);color:#fff;padding:clamp(44px,6vw,80px) 0;scroll-margin-top:88px}
.purchase-grid{display:grid;grid-template-columns:1fr 1fr;gap:clamp(24px,5vw,64px);align-items:center}
.eyebrow{margin:0;color:var(--sun);font-weight:600;font-size:15px;letter-spacing:.04em;text-transform:uppercase}
.purchase-copy h2{margin:10px 0 0;font-size:clamp(1.9rem,1.3rem+2vw,2.9rem);line-height:1.1;font-weight:600;letter-spacing:-.02em}
.price-line{margin:18px 0 0;font-size:16px;line-height:1.6;color:var(--on-forest-muted)}
.purchase-card{background:#fff;color:var(--ink);border-radius:24px;padding:clamp(20px,3vw,32px);display:grid;gap:12px;transition:box-shadow .3s}
.purchase-card:hover{box-shadow:0 24px 50px -20px rgba(0,0,0,.35)}
.purchase-card label{display:grid;gap:6px;font-size:14px;font-weight:500}
input{width:100%;height:46px;padding:0 14px;border:1.5px solid var(--line-strong);border-radius:14px;background:#fff;color:var(--ink);font:inherit;font-size:15px}
input:focus{outline:3px solid var(--leaf);outline-offset:1px}
.buy{width:100%;margin-top:4px;min-height:56px;height:auto;padding:12px 20px;font-size:16px;line-height:1.25}
.status{min-height:20px;font-size:14px;color:var(--muted)}
.footer{background:var(--forest-2);color:var(--on-forest-muted);padding:28px 0}
.footer-inner{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px}
.footer .brand{color:#fff;font-size:18px}
.footer p{margin:0;font-size:14px}
@media(max-width:800px){.hero-grid,.about-card,.purchase-grid{grid-template-columns:1fr}.hero-visual{order:-1}.hero-photo{max-width:320px}.topbar-inner{height:auto;min-height:72px;padding-top:8px;padding-bottom:8px}.brand{font-size:17px;gap:8px}.mark{width:28px;height:28px}.preview-pill{font-size:11px;padding:5px 10px;white-space:nowrap}.hero-grid{padding-top:28px;padding-bottom:36px}.section{padding:36px 0}.about-card{padding:22px}.theme-card{padding:20px}.theme-swatch{font-size:12px;padding:8px 12px}.swatches{gap:8px}.purchase-card{padding:18px}.footer{padding:22px 0}}
@media(max-width:360px){.brand{font-size:15px}.preview-pill{font-size:10px;padding:4px 8px}}
@media (prefers-reduced-motion: reduce){*{animation:none!important;transition:none!important}html{scroll-behavior:auto}.reveal{opacity:1;transform:none}.dish:hover{transform:none}.dish:hover .dish-photo img{transform:none}}
</style></head><body>
<header class="topbar"><div class="container topbar-inner"><span class="brand">${logoMark}<span>${escapeHtml(row.business_name)}</span></span><span class="preview-pill">Website preview</span></div></header>
<div class="preview-banner"><div class="container">PREVIEW ONLY — not a live website. Ordering and payments are disabled.</div></div>
<section class="hero"><div class="container hero-grid">
<div class="hero-copy"><h1><span class="accent">Order online</span><br>${escapeHtml(row.business_name)}</h1><p class="hero-body">${escapeHtml(content.tagline ?? '')}</p><a class="btn-sun" href="#menu">See the menu</a></div>
<div class="hero-visual"><img class="hero-photo" src="${heroPhoto}" alt="${escapeHtml(row.business_name)} hero photo"><svg class="sparkle" viewBox="0 0 40 40" aria-hidden="true"><path d="M20 2c2 9 6 13 16 15-10 2-14 6-16 16-2-10-6-14-16-16C14 15 18 11 20 2z" fill="var(--sun)" transform="rotate(12 20 20)"/></svg></div>
</div></section>
<section class="section" id="menu"><div class="container">
<div class="section-head reveal"><h2>Our menu</h2><p>Browse our dishes. Prices are shown where available.</p></div>
<ul class="menu-grid">${products}</ul>
</div></section>
<section class="section" id="about"><div class="container">
<div class="about-card reveal"><div class="about-copy"><h2>About ${escapeHtml(row.business_name)}</h2><p>${escapeHtml(content.about ?? '')}</p></div>
<dl class="facts"><div><dt>Location</dt><dd>${escapeHtml(content.location ?? '—')}</dd></div><div><dt>Contact</dt><dd>${escapeHtml(content.contactPhone ?? '—')}</dd></div><div><dt>Delivery note</dt><dd>${escapeHtml(content.deliveryNote ?? '—')}</dd></div></dl></div>
</div></section>
<section class="section theme-section" id="theme"><div class="container">
<div class="theme-card reveal"><div class="theme-copy"><h2>Choose your website colour</h2><p>Pick a colour theme. The layout, scroll motion, menu and photos stay the same.</p></div><div class="swatches" id="swatches">${themeSwatches}</div></div>
</div></section>
<section class="purchase-band" id="purchase"><div class="container purchase-grid">
<div class="purchase-copy reveal"><p class="eyebrow">Get this website</p><h2>Ready to sell online like this?</h2><p id="price" class="price-line">Loading price...</p></div>
<div class="purchase-card reveal"><label>Your name<input id="custName"></label><label>Business name<input id="bizName" value="${escapeHtml(row.business_name)}"></label><label>Kenyan phone (2547...)<input id="custPhone"></label><label>Email (optional)<input id="custEmail"></label><button class="btn-sun buy" id="buyBtn" type="button">Do you want this website for your business?</button><div class="status" id="status"></div></div>
</div></section>
<footer class="footer"><div class="container footer-inner"><span class="brand">${logoMark}<span>Forkfast</span></span><p>Website preview for ${escapeHtml(row.business_name)}. This page follows the Forkfast main site style.</p></div></footer>
<script>
const previewId='${previewId}';
const themes=${JSON.stringify(Object.fromEntries(DEMO_THEMES.map((theme) => [theme.key, { primary: theme.primary, accent: theme.accent }])))};
let themeKey='${initialTheme.key}';
function applyTheme(key,persist){const t=themes[key];if(!t)return;themeKey=key;const root=document.documentElement;root.style.setProperty('--forest',t.primary);root.style.setProperty('--sun',t.accent);document.querySelectorAll('.theme-swatch').forEach(function(b){const on=b.dataset.theme===key;b.classList.toggle('active',on);b.setAttribute('aria-pressed',on?'true':'false');});if(persist){try{localStorage.setItem('forkfast-theme-'+previewId,key);}catch(e){}fetch('/api/public/demo/'+previewId+'/theme',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({themeKey:key})}).catch(function(){});}}
try{const saved=localStorage.getItem('forkfast-theme-'+previewId);if(saved&&themes[saved])applyTheme(saved,false);}catch(e){}
document.querySelectorAll('.theme-swatch').forEach(function(b){b.addEventListener('click',function(){applyTheme(b.dataset.theme,true);});});
const topbar=document.querySelector('.topbar');
function onScroll(){topbar.classList.toggle('scrolled',window.scrollY>12);}
onScroll();window.addEventListener('scroll',onScroll,{passive:true});
if('IntersectionObserver' in window){const io=new IntersectionObserver(function(entries){entries.forEach(function(entry){if(entry.isIntersecting){entry.target.classList.add('in');io.unobserve(entry.target);}});},{rootMargin:'0px 0px -60px 0px',threshold:0.05});document.querySelectorAll('.reveal').forEach(function(el){io.observe(el);});}else{document.querySelectorAll('.reveal').forEach(function(el){el.classList.add('in');});}
fetch('/api/public/pricing').then(r=>r.json()).then(d=>{const p=d.data.pricing;const total=(p.standardPriceMinor+p.setupFeeMinor)/100;document.getElementById('price').textContent='Total payable: KSh '+total.toFixed(2)+' (includes setup fee). Monthly maintenance: KSh '+(p.maintenanceMonthlyMinor/100).toFixed(2)+'/month.';}).catch(()=>{document.getElementById('price').textContent='Pricing not available.';});
fetch('/api/public/demo/'+previewId+'/events',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({eventType:'opened'})}).catch(()=>{});
document.getElementById('buyBtn').addEventListener('click',async()=>{const status=document.getElementById('status');status.textContent='Starting checkout...';const body={customerName:document.getElementById('custName').value,businessName:document.getElementById('bizName').value,customerPhone:document.getElementById('custPhone').value,customerEmail:document.getElementById('custEmail').value,themeKey:themeKey};try{const r=await fetch('/api/public/demo/'+previewId+'/checkout',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const d=await r.json();if(!r.ok){status.textContent=d.error?.message||'Checkout failed.';return;}status.textContent='Checkout started. Check your phone for the M-Pesa prompt. Reference: '+d.data.checkoutRequestId;}catch(e){status.textContent='Network error.';}});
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
