import { DEMO_CATEGORIES, DEMO_HERO_PHOTOS, DEMO_STYLE_THEME, DEMO_THEMES, demoMenuItems, demoOgImage, demoPhotoForProduct, recommendedTheme, resolveDemoProducts, themeByKey } from '../shared/demo'

export interface SiteProduct {
  name?: string
  description?: string | null
  price?: number | string | null
  image?: string | null
}

export interface SiteContent {
  tagline?: string | null
  about?: string | null
  location?: string | null
  contactPhone?: string | null
  deliveryNote?: string | null
  heroImage?: string | null
  products?: SiteProduct[]
}

export interface SiteMenuOption {
  name: string
  priceMinor: number
}

export interface SiteMenuItem {
  id: string
  name: string
  description?: string | null
  priceMinor: number
  category?: string | null
  image?: string | null
  variants: SiteMenuOption[]
  extras: SiteMenuOption[]
}

export interface SiteOrderSettings {
  deliveryEnabled: boolean
  collectionEnabled: boolean
  deliveryFeeMinor: number
  freeDeliveryOverMinor: number | null
  minOrderMinor: number
  deliveryAreas: { name: string; feeMinor: number }[]
}

export interface SitePageOptions {
  mode: 'preview' | 'live'
  businessName: string
  category: string
  content: SiteContent
  themeKey?: string | null
  previewId?: string
  orderRef?: string
  origin?: string
  /** Site-relative path of this page, used for the canonical and share link. */
  pagePath?: string
  menu?: SiteMenuItem[]
  orderSettings?: SiteOrderSettings
}

export function escapeHtml(value: string): string {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function parseHex(color: string): [number, number, number] {
  const hex = color.replace('#', '')
  const full = hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex.padEnd(6, '0').slice(0, 6)
  return [parseInt(full.slice(0, 2), 16) || 0, parseInt(full.slice(2, 4), 16) || 0, parseInt(full.slice(4, 6), 16) || 0]
}

/** Mixes two hex colours. weight is the share of the first colour (0..1). */
export function mixHex(base: string, other: string, weight: number): string {
  const a = parseHex(base)
  const b = parseHex(other)
  const w = Math.max(0, Math.min(1, weight))
  return '#' + a.map((channel, index) => {
    const value = Math.round(channel * w + b[index] * (1 - w))
    return value.toString(16).padStart(2, '0')
  }).join('')
}

/** Plain hex derived colours, so older iPhone and Android browsers work without color-mix(). */
export function themePalette(primary: string, accent: string) {
  return {
    forest: primary,
    forest2: mixHex(primary, '#000000', 0.72),
    leaf: mixHex(primary, '#ffffff', 0.84),
    leaf2: mixHex(primary, '#ffffff', 0.72),
    sun: accent,
    sun2: mixHex(accent, '#ffffff', 0.78),
    lime: mixHex(accent, '#ffffff', 0.45),
    limeSoft: mixHex(accent, '#ffffff', 0.16),
  }
}

const SITE_CSS = `
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;text-size-adjust:100%;scroll-behavior:smooth}
body{margin:0;font-family:'Outfit',ui-sans-serif,system-ui,-apple-system,sans-serif;background:#fff;color:var(--ink);-webkit-font-smoothing:antialiased;overflow-wrap:break-word}
img{display:block;max-width:100%}
a,button{-webkit-tap-highlight-color:transparent;touch-action:manipulation}
.container{width:100%;max-width:1200px;margin:0 auto;padding:0 20px;padding:0 clamp(16px,5vw,64px);padding-left:max(clamp(16px,5vw,64px),env(safe-area-inset-left));padding-right:max(clamp(16px,5vw,64px),env(safe-area-inset-right))}
.topbar{position:-webkit-sticky;position:sticky;top:0;z-index:30;background:var(--forest);color:#fff;transition:box-shadow .26s cubic-bezier(.22,1,.36,1);padding-top:env(safe-area-inset-top)}
.topbar.scrolled{box-shadow:0 10px 30px -18px rgba(0,0,0,.6)}
.topbar-inner{display:flex;align-items:center;justify-content:space-between;gap:16px;height:72px}
.brand{display:inline-flex;align-items:center;gap:10px;font-weight:600;font-size:20px;letter-spacing:-.02em;color:inherit;text-decoration:none;min-width:0}
.brand span{overflow-wrap:anywhere}
.mark{width:32px;height:32px;flex:none}
.preview-pill,.top-link{border:1.5px solid rgba(255,255,255,.55);border-radius:999px;padding:6px 14px;font-size:13px;color:var(--on-forest-muted);text-decoration:none;white-space:nowrap;flex:none;background:transparent;font-family:inherit;line-height:1.25;cursor:pointer}
button.top-link:hover,.top-link:hover{border-color:#fff;color:#fff}
.preview-banner{background:var(--sun);color:var(--ink);font-size:13px;font-weight:600;padding:8px 0;text-align:center}
.hero{background:var(--forest);color:#fff;overflow:hidden}
.hero-grid{display:grid;grid-template-columns:1.1fr .9fr;gap:clamp(24px,5vw,64px);align-items:center;padding-top:clamp(40px,6vw,72px);padding-bottom:clamp(40px,6vw,72px)}
.hero h1{margin:0;font-size:clamp(2.4rem,1.4rem + 4vw,4.6rem);line-height:1.02;letter-spacing:-.03em;font-weight:700;overflow-wrap:anywhere}
.accent{color:var(--sun)}
.hero-body{margin:24px 0 0;max-width:460px;font-size:17px;line-height:1.7;color:var(--on-forest-muted)}
.hero-actions{display:flex;flex-wrap:wrap;align-items:center;gap:12px;margin-top:28px}
.btn-sun{display:inline-flex;align-items:center;justify-content:center;border:0;border-radius:999px;background:var(--sun);color:var(--ink);font:inherit;font-weight:600;font-size:16px;min-height:52px;padding:0 28px;text-decoration:none;cursor:pointer;transition:background .15s ease,transform .15s ease,box-shadow .15s ease;margin-top:28px}
.hero-actions .btn-sun{margin-top:0}
.btn-ghost{background:transparent;color:#fff;border:1.5px solid rgba(255,255,255,.55);padding:0 22px}
.btn-ghost:hover{background:rgba(255,255,255,.1)}
.btn-sun:active{transform:translateY(1px) scale(.98)}
@keyframes fadeUp{from{opacity:0;transform:translateY(24px)}to{opacity:1;transform:none}}
@keyframes floaty{0%,100%{transform:translateY(0) rotate(0)}50%{transform:translateY(-12px) rotate(-1.5deg)}}
@keyframes spinSlow{to{transform:rotate(360deg)}}
.hero-copy{animation:fadeUp .7s cubic-bezier(.22,1,.36,1) both}
.hero-visual{position:relative;display:flex;justify-content:center;animation:fadeUp .8s .1s cubic-bezier(.22,1,.36,1) both}
.hero-visual::before{content:'';position:absolute;inset:8% 4% 0;border-radius:50%;background:radial-gradient(closest-side,rgba(247,195,46,.32),transparent);background:radial-gradient(closest-side,color-mix(in srgb,var(--sun) 32%,transparent),transparent)}
.hero-photo{position:relative;width:100%;max-width:440px;height:auto;aspect-ratio:1/1;object-fit:cover;border-radius:36px;box-shadow:0 30px 40px -20px rgba(0,0,0,.55);animation:floaty 6s ease-in-out infinite}
.sparkle{position:absolute;bottom:-4%;left:-2%;width:44px;height:44px;z-index:2;pointer-events:none;animation:spinSlow 14s linear infinite}
.reveal{opacity:0;transform:translateY(18px);transition:opacity .55s cubic-bezier(.22,1,.36,1),transform .55s cubic-bezier(.22,1,.36,1)}
.reveal.in{opacity:1;transform:none}
.section{padding:clamp(44px,6vw,80px) 0;scroll-margin-top:88px}
.section-head{text-align:center;margin-bottom:36px}
.section-head h2{margin:0;font-size:clamp(1.9rem,1.2rem + 1.8vw,2.6rem);line-height:1.1;font-weight:600;letter-spacing:-.02em}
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
.theme-copy h2{margin:0;font-size:clamp(1.5rem,1.1rem + 1.2vw,2rem);font-weight:600;letter-spacing:-.02em}
.theme-copy p{margin:8px 0 0;font-size:15px;line-height:1.55;color:var(--muted)}
.swatches{display:flex;flex-wrap:wrap;gap:10px;align-items:center}
.theme-swatch{display:inline-flex;align-items:center;gap:8px;border:1.5px solid var(--line-strong);background:#fff;color:var(--ink);border-radius:999px;padding:9px 14px;font:inherit;font-size:13px;font-weight:500;cursor:pointer;transition:transform .2s cubic-bezier(.22,1,.36,1),border-color .2s,box-shadow .2s}
.theme-swatch:hover{transform:translateY(-2px);border-color:var(--forest)}
.theme-swatch.active{border-color:var(--forest);box-shadow:0 0 0 2px var(--forest)}
.swatch-dots{display:inline-flex;gap:3px}
.swatch-dots i{display:block;width:14px;height:14px;border-radius:50%;border:1px solid rgba(0,0,0,.12)}
.about-card h2{margin:0 0 12px;font-size:clamp(1.5rem,1.1rem + 1.2vw,2rem);font-weight:600;letter-spacing:-.02em}
.about-copy p{margin:0;font-size:16px;line-height:1.65;color:var(--muted)}
.facts{margin:0;display:grid;gap:14px}
.facts div{background:#fff;border-radius:16px;padding:14px 16px;transition:transform .26s cubic-bezier(.22,1,.36,1),box-shadow .26s}
.facts div:hover{transform:translateY(-2px);box-shadow:0 10px 30px -14px rgba(18,24,19,.18)}
.facts dt{font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
.facts dd{margin:4px 0 0;font-size:15px;line-height:1.45;overflow-wrap:anywhere}
.purchase-band{background:var(--forest);color:#fff;padding:clamp(44px,6vw,80px) 0;scroll-margin-top:88px}
.purchase-grid{display:grid;grid-template-columns:1fr 1fr;gap:clamp(24px,5vw,64px);align-items:center}
.eyebrow{margin:0;color:var(--sun);font-weight:600;font-size:15px;letter-spacing:.04em;text-transform:uppercase}
.purchase-copy h2{margin:10px 0 0;font-size:clamp(1.9rem,1.3rem + 2vw,2.9rem);line-height:1.1;font-weight:600;letter-spacing:-.02em}
.price-line{margin:18px 0 0;font-size:16px;line-height:1.6;color:var(--on-forest-muted)}
.purchase-card{background:#fff;color:var(--ink);border-radius:24px;padding:clamp(20px,3vw,32px);display:grid;gap:12px;transition:box-shadow .3s}
.purchase-card:hover{box-shadow:0 24px 50px -20px rgba(0,0,0,.35)}
.purchase-card label{display:grid;gap:6px;font-size:14px;font-weight:500}
input{width:100%;height:46px;padding:0 14px;border:1.5px solid var(--line-strong);border-radius:14px;background:#fff;color:var(--ink);font:inherit;font-size:16px;-webkit-appearance:none;appearance:none}
input:focus{outline:3px solid var(--leaf);outline-offset:1px}
.buy{width:100%;margin-top:4px;min-height:56px;height:auto;padding:12px 20px;font-size:16px;line-height:1.25}
.status{min-height:20px;font-size:14px;color:var(--muted)}
.footer{background:var(--forest-2);color:var(--on-forest-muted);padding:28px 0;padding-bottom:max(28px,env(safe-area-inset-bottom))}
.footer-inner{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px}
.footer .brand{color:#fff;font-size:18px}
.footer p{margin:0;font-size:14px}
@media(hover:hover){.btn-sun:hover{background:var(--sun-2);box-shadow:0 10px 24px -10px rgba(0,0,0,.35);box-shadow:0 10px 24px -10px color-mix(in srgb,var(--sun) 90%,transparent)}}
@media(max-width:800px){.hero-grid,.about-card,.purchase-grid{grid-template-columns:1fr}.hero-visual{order:-1}.hero-photo{max-width:320px}.topbar-inner{height:auto;min-height:72px;padding-top:8px;padding-bottom:8px}.brand{font-size:17px;gap:8px}.mark{width:28px;height:28px}.preview-pill,.top-link{font-size:11px;padding:5px 10px}.hero-actions{gap:10px}.hero-grid{padding-top:28px;padding-bottom:36px}.section{padding:36px 0}.about-card{padding:22px}.theme-card{padding:20px}.theme-swatch{font-size:12px;padding:8px 12px}.swatches{gap:8px}.purchase-card{padding:18px}.footer{padding:22px 0;padding-bottom:max(22px,env(safe-area-inset-bottom))}}
@media(max-width:360px){.brand{font-size:15px}.preview-pill,.top-link{font-size:10px;padding:4px 8px}}
@media(max-width:950px) and (orientation:landscape) and (max-height:500px){.hero-grid{grid-template-columns:1fr 1fr;gap:20px;padding-top:18px;padding-bottom:22px}.hero-visual{order:0}.hero-photo{max-width:220px}.hero h1{font-size:2.1rem}.hero-body{margin-top:12px;font-size:15px}.hero-actions{margin-top:16px}.section{padding:28px 0}}
@media(min-width:1600px){.container{max-width:1320px}.menu-grid{grid-template-columns:repeat(auto-fit,minmax(250px,1fr))}}
@media (prefers-reduced-motion: reduce){*{animation:none!important;transition:none!important}html{scroll-behavior:auto}.reveal{opacity:1;transform:none}.dish:hover{transform:none}.dish:hover .dish-photo img{transform:none}}
`

const RICH_CSS = `
.hero-eyebrow{margin:0 0 14px;font-size:13px;font-weight:600;letter-spacing:.14em;text-transform:uppercase;color:var(--sun)}
.hero-badges{display:flex;flex-wrap:wrap;gap:8px 20px;margin:22px 0 0;padding:0;list-style:none;font-size:14px;color:var(--on-forest-muted)}
.hero-badges li{display:inline-flex;align-items:center;gap:6px}
.hero-badges b{color:var(--sun);font-weight:600}
.nav-links{display:flex;align-items:center;gap:22px;margin-left:auto}
.nav-links a{color:var(--on-forest-muted);text-decoration:none;font-size:14px;font-weight:500;white-space:nowrap}
.nav-links a:hover{color:#fff}
.topbar-actions{display:flex;align-items:center;gap:10px;flex:none}
.perks{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px}
.perk{background:var(--card);border-radius:18px;padding:16px 18px}
.perk strong{display:block;font-size:15px;font-weight:600}
.perk span{display:block;margin-top:4px;font-size:13px;line-height:1.45;color:var(--muted)}
.offers-band{background:var(--card-2)}
.offers-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:18px}
.offer-card{background:var(--card);border-radius:20px;padding:22px;display:flex;flex-direction:column;gap:8px;transition:transform .26s cubic-bezier(.22,1,.36,1),background-color .26s,box-shadow .26s}
.offer-card:hover{transform:translateY(-4px);background:#fff;box-shadow:0 10px 30px -14px rgba(18,24,19,.18)}
.offer-tag{align-self:flex-start;background:var(--sun);color:var(--ink);font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;padding:4px 10px;border-radius:999px}
.offer-card h3{margin:0;font-size:19px;font-weight:600;letter-spacing:-.01em}
.offer-card p{margin:0;font-size:14px;line-height:1.55;color:var(--muted)}
.offer-code{font-size:13px;font-weight:600;color:var(--leaf)}
.reviews-band{background:var(--lime-soft)}
.reviews-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:18px}
.review-card{margin:0;background:#fff;border-radius:20px;padding:22px;display:flex;flex-direction:column;gap:10px;box-shadow:0 1px 2px rgba(18,24,19,.04)}
.stars{color:var(--sun);font-size:15px;letter-spacing:2px}
.review-card blockquote{margin:0;font-size:15px;line-height:1.6;color:var(--ink)}
.review-card figcaption{margin-top:auto;font-size:13px;font-weight:600;color:var(--muted)}
.contact-card{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:22px 32px;background:var(--card);border-radius:24px;padding:clamp(22px,3vw,36px)}
.contact-copy{max-width:560px}
.contact-copy h2{margin:0;font-size:clamp(1.6rem,1.2rem + 1.4vw,2.1rem);line-height:1.15;font-weight:600;letter-spacing:-.02em}
.contact-copy p{margin:10px 0 0;font-size:16px;line-height:1.6;color:var(--muted)}
.contact-side{display:grid;gap:10px;justify-items:start}
.contact-note{margin:0;font-size:14px;line-height:1.5;color:var(--muted)}
.btn-whatsapp{display:inline-flex;align-items:center;justify-content:center;gap:10px;min-height:52px;border-radius:999px;background:#1b9e4b;color:#fff;font-weight:600;font-size:16px;padding:0 26px;text-decoration:none;transition:background .15s ease,transform .15s ease,box-shadow .15s ease;white-space:nowrap}
.btn-whatsapp svg{width:20px;height:20px;flex:none;fill:currentColor}
.btn-whatsapp:hover{background:#157a39;box-shadow:0 10px 24px -10px rgba(0,0,0,.35)}
.btn-whatsapp:active{transform:translateY(1px) scale(.98)}
.footer-grid{display:grid;grid-template-columns:1.4fr 1fr 1fr 1fr;gap:28px}
.footer h4{margin:0 0 12px;color:#fff;font-size:13px;font-weight:600;letter-spacing:.06em;text-transform:uppercase}
.footer-cols a,.footer-cols p{display:block;margin:0 0 8px;color:var(--on-forest-muted);text-decoration:none;font-size:14px;line-height:1.5}
.footer-cols a:hover{color:#fff}
.footer-blurb{margin:12px 0 0;max-width:300px;font-size:14px;line-height:1.6}
.footer-bottom{display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px;margin-top:28px;padding-top:18px;border-top:1px solid rgba(255,255,255,.15);font-size:13px;color:var(--on-forest-muted)}
.footer-bottom p{margin:0}
.buy{display:flex;align-items:center;justify-content:center;text-align:center;text-decoration:none;line-height:1.25}
.purchase-note{margin:0;font-size:14px;line-height:1.6;color:var(--on-forest-muted)}
@media(max-width:980px){.nav-links{display:none}}
@media(max-width:900px){.perks{grid-template-columns:repeat(2,minmax(0,1fr))}.offers-grid,.reviews-grid{grid-template-columns:1fr}.footer-grid{grid-template-columns:1fr 1fr}}
@media(max-width:520px){.perks{grid-template-columns:1fr}.footer-grid{grid-template-columns:1fr}.contact-side{width:100%}.btn-whatsapp{width:100%}}
`
const ORDER_CSS = `.order-controls{display:grid;gap:8px;margin-top:12px}.order-controls label{display:grid;gap:4px;font-size:13px}.order-controls select,.order-controls input[type=number]{height:40px;border:1.5px solid var(--line-strong);border-radius:12px;padding:0 10px;font:inherit;font-size:16px;background:#fff}.extra-row{display:inline-flex;align-items:center;gap:6px;margin-right:10px;font-size:13px}.extra-row input{width:auto;height:16px}.order-cart{margin-top:22px;background:var(--card);border-radius:20px;padding:18px;scroll-margin-top:96px}.order-cart h3{margin:0 0 10px;font-size:20px}.order-row{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px 12px;padding:8px 0;font-size:14px}.order-row-label{flex:1 1 170px;min-width:0;overflow-wrap:anywhere;font-weight:500}.order-side{display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:8px}.order-actions{display:inline-flex;align-items:center;gap:4px}.order-qty{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;border:1.5px solid var(--line-strong);border-radius:999px;background:#fff;color:var(--ink);font:inherit;font-size:17px;line-height:1;cursor:pointer}.order-qty[disabled]{opacity:.4;cursor:default}.order-qty-num{min-width:22px;text-align:center;font-weight:600}.order-remove{border:0;background:transparent;color:var(--forest);font:inherit;font-size:13px;font-weight:600;cursor:pointer;text-decoration:underline;min-height:32px;padding:0 4px}.order-form{display:grid;gap:10px;margin-top:16px}.order-form label{display:grid;gap:4px;font-size:14px;font-weight:500}.order-form select{height:46px;border:1.5px solid var(--line-strong);border-radius:14px;padding:0 12px;font:inherit;font-size:16px;background:#fff}.order-summary{margin-top:4px;background:#fff;border-radius:14px;padding:8px 14px}.order-total{font-weight:700;font-size:16px;border-top:1px solid var(--line);margin-top:2px;padding-top:10px}.demo-order-note{margin:-18px auto 26px;max-width:620px;text-align:center;font-size:14px;line-height:1.55;color:var(--muted)}.order-confirm{background:#fff;border-radius:18px;padding:20px;display:grid;gap:10px}.order-confirm h3{margin:0;font-size:22px;color:var(--forest)}.order-confirm p{margin:0;font-size:15px;line-height:1.55;color:var(--muted)}.confirm-lead{color:var(--ink)!important;font-weight:600}.confirm-receipt{align-self:start;background:var(--lime-soft);border-radius:12px;padding:10px 14px;font-size:14px;font-weight:600;overflow-wrap:anywhere}.confirm-rows{display:grid;gap:2px}.confirm-note{font-size:13px!important}.order-confirm .btn-sun{margin-top:4px;width:100%}.try-band{padding:22px 0 0}.try-card{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:18px 28px;background:var(--lime-soft);border-radius:24px;padding:clamp(20px,3vw,30px)}.try-copy{flex:1 1 320px;min-width:0;max-width:640px}.try-copy .eyebrow{color:var(--forest);font-size:13px}.try-copy h2{margin:6px 0 0;font-size:clamp(1.4rem,1.05rem + 1.2vw,2rem);line-height:1.15;font-weight:600;letter-spacing:-.02em}.try-copy p{margin:8px 0 0;font-size:15px;line-height:1.55;color:var(--muted)}.try-actions{display:flex;flex-wrap:wrap;align-items:center;gap:12px 16px;flex:1 1 auto;justify-content:flex-end}.try-actions .btn-sun{margin-top:0}.try-link{color:var(--forest);font-weight:600;font-size:15px;text-decoration:underline}.cart-bar{position:fixed;left:50%;bottom:max(12px,env(safe-area-inset-bottom));transform:translateX(-50%);z-index:40;display:flex;align-items:center;gap:14px;background:var(--forest);color:#fff;border-radius:999px;padding:8px 8px 8px 18px;box-shadow:0 14px 34px -12px rgba(0,0,0,.55);font-size:14px;font-weight:600;max-width:calc(100% - 24px);white-space:nowrap}.cart-bar[hidden]{display:none}.cart-bar-btn{border:0;border-radius:999px;background:var(--sun);color:var(--ink);font:inherit;font-weight:700;min-height:40px;padding:0 18px;cursor:pointer;flex:none}@media(max-width:520px){.try-actions{width:100%;justify-content:flex-start}.try-actions .btn-sun{flex:1 1 auto}.order-cart{padding:14px}}`

const LOGO_MARK = `<svg viewBox="0 0 40 40" class="mark" aria-hidden="true"><path d="M6 26c4 6 12 9 20 6" stroke="#f7c32e" stroke-width="3.4" fill="none" stroke-linecap="round"/><path d="M3 19c2 4 5 7 9 8.5" stroke="#f7c32e" stroke-width="3.4" fill="none" stroke-linecap="round" opacity=".55"/><path d="M17 5v9a4 4 0 0 0 3 3.8V33a2 2 0 0 0 4 0V17.8A4 4 0 0 0 27 14V5M22 5v8M33 5c-2.2 0-3.6 4.4-3.6 10 0 2 1 3.6 2.6 4V33a2 2 0 0 0 4 0V5z" stroke="currentColor" stroke-width="2.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`

function phoneHref(phone: string): string {
  const cleaned = String(phone ?? '').replace(/[^+\d]/g, '')
  if (/^254\d{9}$/.test(cleaned)) return '+' + cleaned
  if (/^0\d{9}$/.test(cleaned)) return '+254' + cleaned.slice(1)
  return cleaned || '#'
}

/** Digits for a wa.me link. Empty when the phone cannot be used on WhatsApp. */
function whatsappDigits(phone: string): string {
  const cleaned = String(phone ?? '').replace(/[^+\d]/g, '')
  if (/^\+?254\d{9}$/.test(cleaned)) return '254' + cleaned.slice(-9)
  if (/^0\d{9}$/.test(cleaned)) return '254' + cleaned.slice(1)
  const digits = cleaned.replace(/\D/g, '')
  return digits.length >= 9 ? digits : ''
}

function productListHtml(category: string, products: SiteProduct[]): string {
  return products.map((p, index) => {
    const name = String(p?.name ?? 'Menu item')
    const img = (typeof p?.image === 'string' && p.image) ? p.image : demoPhotoForProduct(category, name, index)
    const price = p?.price != null && p.price !== '' ? 'KSh ' + p.price : 'Price on request'
    return `<li class="dish reveal" style="transition-delay:${Math.min(index, 5) * 60}ms"><div class="dish-photo"><img src="${escapeHtml(img)}" alt="${escapeHtml(name)}" loading="lazy" decoding="async"></div><div class="dish-body"><h3>${escapeHtml(name)}</h3><p>${escapeHtml(p?.description ?? '')}</p><span class="price">${escapeHtml(price)}</span></div></li>`
  }).join('')
}

export function renderSitePage(options: SitePageOptions): string {
  const { mode, businessName, category, content } = options
  const isPreview = mode === 'preview'
  const theme = DEMO_THEMES.find((item) => item.key === options.themeKey) ?? themeByKey(recommendedTheme(category)) ?? DEMO_THEMES.find((item) => item.key === DEMO_STYLE_THEME)!
  const palette = themePalette(theme.primary, theme.accent)
  const heroPhoto = (typeof content.heroImage === 'string' && content.heroImage.trim())
    ? content.heroImage
    : (DEMO_HERO_PHOTOS[category as keyof typeof DEMO_HERO_PHOTOS] ?? DEMO_HERO_PHOTOS.restaurant)
  const origin = (options.origin ?? '').replace(/\/+$/, '')
  const customHero = typeof content.heroImage === 'string' ? content.heroImage.trim() : ''
  const sharePhoto = customHero && !customHero.toLowerCase().endsWith('.webp') ? customHero : demoOgImage(category)
  const ogImage = sharePhoto.startsWith('http') ? sharePhoto : (origin ? `${origin}${sharePhoto.startsWith('/') ? '' : '/'}${sharePhoto}` : sharePhoto)
  const pageUrl = origin ? `${origin}${options.pagePath && options.pagePath.startsWith('/') ? options.pagePath : '/'}` : (options.pagePath ?? '')
  const ogDescription = escapeHtml((content.tagline ?? '').trim() || `Order from ${businessName} online.`)
  const storedProducts = Array.isArray(content.products) ? content.products : []
  // Preview pages show the current category menu, and the same priced items
  // feed the demo cart and test checkout.
  const products = isPreview ? resolveDemoProducts(category, storedProducts) : storedProducts
  const productsHtml = productListHtml(category, products)
  const previewId = options.previewId ?? ''
  const previewMenu = isPreview ? demoMenuItems(category, storedProducts) : []
  const phone = typeof content.contactPhone === 'string' ? content.contactPhone.trim() : ''
  const safeName = escapeHtml(businessName)

  const swatches = DEMO_THEMES.map((item) =>
    `<button type="button" class="theme-swatch${item.key === theme.key ? ' active' : ''}" data-theme="${item.key}" aria-pressed="${item.key === theme.key}"><span class="swatch-dots" aria-hidden="true"><i style="background:${item.primary}"></i><i style="background:${item.accent}"></i></span>${escapeHtml(item.label)}</button>`,
  ).join('')

  const headerAction = `<nav class="nav-links" aria-label="Main menu"><a href="#top">Home</a><a href="#menu">Menu &amp; flavors</a><a href="#order">Order online</a><a href="#offers">Offers</a><a href="#reviews">Reviews</a><a href="#about">About us</a><a href="#contact">Contact</a></nav><div class="topbar-actions">` +
    (isPreview
      ? '<span class="preview-pill">Website preview</span>'
      : '<a class="top-link" href="#order">Order online</a>') +
    '<button type="button" class="top-link" id="mrSoundToggle" aria-pressed="false" aria-label="Sound off. Tap to turn on.">Sound: Off</button></div>'

  const heroCall = isPreview
    ? '<a class="btn-sun btn-ghost" href="#order">Start an order</a>'
    : phone
      ? `<a class="btn-sun btn-ghost" href="tel:${escapeHtml(phoneHref(phone))}">Call ${escapeHtml(phone)}</a>`
      : '<a class="btn-sun btn-ghost" href="#offers">See today\'s offers</a>'

  const previewSections = isPreview
    ? `<div class="preview-banner"><div class="container">PREVIEW ONLY — demo website. Try the menu, cart and test checkout. No real payment is taken.</div></div>`
    : ''

  const trySection = isPreview
    ? `<section class="try-band" id="try"><div class="container"><div class="try-card reveal">
<div class="try-copy"><p class="eyebrow">Try the real experience</p><h2>Add two items to the cart. Then check out.</h2><p>Use the menu and cart the same way your customers will. Pick items, change the quantity, remove an item, and try a test checkout. No real payment is taken.</p></div>
<div class="try-actions"><button class="btn-sun" id="tryTwoBtn" type="button">Add 2 items to cart</button><a class="try-link" href="#order">Open the menu and cart</a></div>
</div></div></section>`
    : ''

  const WHATSAPP_NUMBER = '254740413458'
  const displayPhone = phone || '+254 700 000 000'
  const categoryLabel = DEMO_CATEGORIES.find((item) => item.key === category)?.label ?? 'restaurant'
  const waMessage = `Hello My Restaurant! I like the ${businessName} website demo. I want a complete website like this for my business. Please share the pricing and next steps.`
  const waHref = `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(waMessage)}`

  // Contact section: customers message the business directly on WhatsApp. When a
  // demo preview has no business phone yet, the message goes to My Restaurant.
  const businessWhatsApp = whatsappDigits(phone)
  const contactNumber = businessWhatsApp || WHATSAPP_NUMBER
  const contactMessage = businessWhatsApp
    ? `Hello ${businessName}, I would like to ask about your menu and place an order.`
    : `Hello My Restaurant, I am looking at the ${businessName} website demo and I have a question.`
  const contactHref = `https://wa.me/${contactNumber}?text=${encodeURIComponent(contactMessage)}`
  const contactNote = businessWhatsApp
    ? `${phone} · ${content.location ?? 'Nairobi, Kenya'}`
    : `${content.location ?? 'Nairobi, Kenya'} · Demo preview`
  const contactSection = `<section class="section" id="contact"><div class="container">
<div class="contact-card reveal"><div class="contact-copy"><h2>Contact us</h2><p>Have a question about the menu, prices, delivery or your order? Send us a WhatsApp message and we will reply as soon as we can.</p></div>
<div class="contact-side"><a class="btn-whatsapp" id="contactWhatsApp" href="${escapeHtml(contactHref)}" target="_blank" rel="noreferrer"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z"/></svg>Chat on WhatsApp</a><p class="contact-note">${escapeHtml(contactNote)}</p></div></div>
</div></section>`

  const perksSection = `<section class="section" style="padding-top:26px" aria-label="Why order from us"><div class="container"><div class="perks reveal">
<div class="perk"><strong>Made fresh to order</strong><span>Every meal is prepared when you order, never sitting under a lamp.</span></div>
<div class="perk"><strong>Fast delivery &amp; collection</strong><span>Hot food at your door in about 25 to 35 minutes, or ready to collect.</span></div>
<div class="perk"><strong>Secure M-Pesa payment</strong><span>Pay safely from your phone, or pay cash on delivery.</span></div>
<div class="perk"><strong>Friendly local service</strong><span>A neighbourhood kitchen that treats every customer like a regular.</span></div>
</div></div></section>`

  const offersSection = `<section class="section offers-band" id="offers"><div class="container">
<div class="section-head reveal"><h2>Offers &amp; deals</h2><p>Save on your favourite meals. Offers are valid while stocks last.</p></div>
<div class="offers-grid">
<article class="offer-card reveal"><span class="offer-tag">Save 15%</span><h3>Family Feast Deal</h3><p>Order two mains and two sides and save 15% on your total. Perfect for dinner with the family.</p><span class="offer-code">Use code FAMILY15</span></article>
<article class="offer-card reveal" style="transition-delay:80ms"><span class="offer-tag">Free delivery</span><h3>Free Delivery Over KSh 1,500</h3><p>Spend KSh 1,500 or more within our delivery area and delivery is on us.</p><span class="offer-code">No code needed</span></article>
<article class="offer-card reveal" style="transition-delay:160ms"><span class="offer-tag">Weekday lunch</span><h3>Lunch Combo</h3><p>Any main, fries and a cold drink from KSh 850, Monday to Friday between 11am and 3pm.</p><span class="offer-code">Dine in, collect or delivery</span></article>
</div></div></section>`

  const reviewsSection = `<section class="section reviews-band" id="reviews"><div class="container">
<div class="section-head reveal"><h2>What our customers say</h2><p>Real feedback from customers who ordered from us.</p></div>
<div class="reviews-grid">
<figure class="review-card reveal"><div class="stars" aria-label="5 out of 5 stars">★★★★★</div><blockquote>“Ordered for the first time and the food arrived hot and well packed. The website was so easy to use. I will definitely order again.”</blockquote><figcaption>Wanjiku M. · Nairobi</figcaption></figure>
<figure class="review-card reveal" style="transition-delay:80ms"><div class="stars" aria-label="5 out of 5 stars">★★★★★</div><blockquote>“Great ${escapeHtml(categoryLabel.toLowerCase())} and very fair prices. The delivery was faster than I expected and everything tasted fresh.”</blockquote><figcaption>Brian O. · Nairobi</figcaption></figure>
<figure class="review-card reveal" style="transition-delay:160ms"><div class="stars" aria-label="5 out of 5 stars">★★★★★</div><blockquote>“My family loves the food here. Ordering online saves me so much time on busy evenings, and payment with M-Pesa is quick.”</blockquote><figcaption>Amina K. · Nairobi</figcaption></figure>
</div></div></section>`

  const themeSection = isPreview
    ? `<section class="section theme-section" id="theme"><div class="container">
<div class="theme-card reveal"><div class="theme-copy"><h2>Choose your website colour</h2><p>We picked a colour theme that matches your food. You can change it to any theme you like. The layout, scroll motion, menu and photos stay the same.</p></div><div class="swatches" id="swatches">${swatches}</div></div>
</div></section>`
    : ''

  const orderRef = options.orderRef ?? ''
  const orderingEnabled = isPreview ? Boolean(previewId && previewMenu.length) : Boolean(orderRef)
  const orderSection = orderingEnabled
    ? `<section class="section" id="order"><div class="container">
<div class="section-head reveal"><h2>Order online</h2><p>${isPreview ? 'Try it yourself. Add items to your cart, change the quantity or remove an item, then check out with a test order. No real payment is taken.' : 'Add items to your cart, choose delivery or collection, and pay with M-Pesa.'}</p></div>
${isPreview ? '<p class="demo-order-note reveal">Demo checkout: every step works like the real website. The M-Pesa message is simulated for this test.</p>' : ''}
<div id="orderApp"><p>Loading menu...</p></div>
</div></section>`
    : ''
  const orderMenu = options.menu && options.menu.length ? options.menu : previewMenu
  const menuData = JSON.stringify(orderMenu).replace(/</g, '\\u003c')
  const defaultOrderSettings = { deliveryEnabled: true, collectionEnabled: true, deliveryFeeMinor: 0, freeDeliveryOverMinor: null as number | null, minOrderMinor: 0, deliveryAreas: [] as { name: string; feeMinor: number }[] }
  const orderSettings = isPreview
    ? { ...defaultOrderSettings, deliveryFeeMinor: 10000, freeDeliveryOverMinor: 150000 }
    : (options.orderSettings ?? defaultOrderSettings)
  const settingsData = JSON.stringify(orderSettings).replace(/</g, '\\u003c')
  const orderScript = orderingEnabled
    ? `
(function(){
var ref=${JSON.stringify(orderRef)};
var previewId=${JSON.stringify(previewId)};
var isDemo=${isPreview ? 'true' : 'false'};
var menu=${menuData};
var settings=${settingsData};
var cart=[];
var lastOrder=null;
var app=document.getElementById('orderApp');
if(!app)return;
function money(m){return 'KSh '+Number(m/100).toLocaleString('en-KE',{maximumFractionDigits:2});}
function el(tag,attrs,text){var e=document.createElement(tag);if(attrs)Object.keys(attrs).forEach(function(k){if(k==='class')e.className=attrs[k];else if(k==='disabled'){if(attrs[k])e.setAttribute('disabled','disabled');}else e.setAttribute(k,attrs[k]);});if(text!=null)e.textContent=text;return e;}
if(!menu.length){app.textContent='Online ordering menu coming soon.';return;}
var cartBar=el('div',{'class':'cart-bar',id:'cartBar',role:'status','aria-live':'polite'});
cartBar.hidden=true;document.body.appendChild(cartBar);
function scrollToCart(){var target=document.getElementById('orderCart');if(!target)return;try{target.scrollIntoView({behavior:'smooth',block:'start'});}catch(e){target.scrollIntoView();}}
function addEntry(item,variants,extras,q){lastOrder=null;cart.push({menuItemId:item.id,name:item.name,quantity:q,variants:variants,extras:extras});}
function deliveryFeeFor(sub,method,areaName){if(method!=='delivery')return 0;var fee=Number(settings.deliveryFeeMinor||0);if(settings.deliveryAreas&&settings.deliveryAreas.length){var found=null;settings.deliveryAreas.forEach(function(a){if(!found&&String(a.name).toLowerCase()===String(areaName||'').toLowerCase())found=a;});fee=found?Number(found.feeMinor||0):0;}if(settings.freeDeliveryOverMinor!=null&&sub>=settings.freeDeliveryOverMinor)fee=0;return fee;}
function normalisePhone(v){var d=String(v||'').replace(/[^0-9]/g,'');if(d.indexOf('0')===0)return '254'+d.slice(1);if(d.length===9)return '254'+d;return d;}
var grid=el('div',{'class':'menu-grid'});
menu.forEach(function(item){
var card=el('div',{'class':'dish'});
if(item.image){var photo=el('div',{'class':'dish-photo'});photo.appendChild(el('img',{src:item.image,alt:item.name,loading:'lazy',decoding:'async'}));card.appendChild(photo);}
var body=el('div',{'class':'dish-body'});
body.appendChild(el('h3',null,item.name));
if(item.description)body.appendChild(el('p',null,item.description));
body.appendChild(el('span',{'class':'price'},money(item.priceMinor)));
var controls=el('div',{'class':'order-controls'});
var variantSelect=null;
if(item.variants&&item.variants.length){var vl=el('label',null,'Option');variantSelect=el('select');variantSelect.appendChild(el('option',{value:''},'Standard'));item.variants.forEach(function(v){variantSelect.appendChild(el('option',{value:v.name},v.name+' (+'+money(v.priceMinor)+')'));});vl.appendChild(variantSelect);variantSelect.addEventListener('change',function(){window.mrPlay&&window.mrPlay('selection');});controls.appendChild(vl);}
var extraBoxes=[];
if(item.extras&&item.extras.length){var xl=el('label',null,'Extras');item.extras.forEach(function(x){var row=el('span',{'class':'extra-row'});var cb=el('input',{type:'checkbox'});cb.value=x.name;cb.addEventListener('change',function(){window.mrPlay&&window.mrPlay('selection');});row.appendChild(cb);row.appendChild(document.createTextNode(' '+x.name+' (+'+money(x.priceMinor)+')'));xl.appendChild(row);extraBoxes.push(cb);});controls.appendChild(xl);}
var ql=el('label',null,'Quantity');var qty=el('input',{type:'number',min:'1',max:'50',value:'1'});ql.appendChild(qty);controls.appendChild(ql);
var addBtn=el('button',{'class':'btn-sun',type:'button'},'Add to cart');addBtn.style.minHeight='44px';addBtn.style.padding='0 18px';addBtn.style.fontSize='14px';addBtn.style.marginTop='8px';
addBtn.addEventListener('click',function(){var variants=[];if(variantSelect&&variantSelect.value)variants.push(variantSelect.value);var extras=[];extraBoxes.forEach(function(cb){if(cb.checked)extras.push(cb.value);});var q=Math.max(1,Math.min(50,parseInt(qty.value,10)||1));addEntry(item,variants,extras,q);qty.value='1';if(variantSelect)variantSelect.value='';extraBoxes.forEach(function(cb){cb.checked=false;});renderCart();window.mrPlay&&window.mrPlay(extras.length||variants.length?'customisationComplete':'addToCart');});
controls.appendChild(addBtn);body.appendChild(controls);card.appendChild(body);grid.appendChild(card);
});
app.appendChild(grid);
var cartBox=el('div',{'class':'order-cart',id:'orderCart'});app.appendChild(cartBox);
var formBox=el('div',{'class':'order-cart'});app.appendChild(formBox);
function priceOf(entry){var item=menu.filter(function(m){return m.id===entry.menuItemId;})[0];if(!item)return 0;var p=item.priceMinor;(item.variants||[]).forEach(function(v){if(entry.variants.indexOf(v.name)>=0)p+=v.priceMinor;});(item.extras||[]).forEach(function(x){if(entry.extras.indexOf(x.name)>=0)p+=x.priceMinor;});return p*entry.quantity;}
function paintCartBar(subtotal,count){
cartBar.innerHTML='';
if(!count){cartBar.hidden=true;return;}
cartBar.hidden=false;
cartBar.appendChild(el('span',null,count+(count===1?' item':' items')+' · '+money(subtotal)));
var view=el('button',{'class':'cart-bar-btn',type:'button'},'View cart');
view.addEventListener('click',function(){scrollToCart();});
cartBar.appendChild(view);
}
function renderConfirmation(){
formBox.innerHTML='';
var box=el('div',{'class':'order-confirm'});
box.appendChild(el('h3',null,'Order confirmed!'));
box.appendChild(el('p',{'class':'confirm-lead'},'Thank you, '+lastOrder.customerName+'. Order '+lastOrder.orderNumber+' is confirmed.'));
box.appendChild(el('span',{'class':'confirm-receipt'},'Demo M-Pesa receipt: '+lastOrder.receipt));
box.appendChild(el('p',null,(lastOrder.fulfilment==='delivery'?'Delivery':'Collection')+' · '+lastOrder.items.map(function(i){return i.name+' x '+i.quantity;}).join(', ')));
var rows=el('div',{'class':'confirm-rows'});
rows.appendChild(el('div',{'class':'order-row'},'Subtotal '+money(lastOrder.subtotalMinor)));
rows.appendChild(el('div',{'class':'order-row'},(lastOrder.fulfilment==='delivery'?'Delivery ':'Collection ')+(lastOrder.deliveryFeeMinor?money(lastOrder.deliveryFeeMinor):'Free')));
rows.appendChild(el('div',{'class':'order-row order-total'},'Total paid '+money(lastOrder.totalMinor)));
box.appendChild(rows);
box.appendChild(el('p',{'class':'confirm-note'},'This was a demo order. No money was taken. On your live website, the customer pays with M-Pesa and the order goes straight to your kitchen.'));
var again=el('button',{'class':'btn-sun',type:'button'},'Start another test order');
again.addEventListener('click',function(){lastOrder=null;renderCart();scrollToCart();});
box.appendChild(again);
formBox.appendChild(box);
}
function renderCart(){
cartBox.innerHTML='';cartBox.appendChild(el('h3',null,'Your cart'));
if(!cart.length){
paintCartBar(0,0);
if(lastOrder){renderConfirmation();return;}
cartBox.appendChild(el('p',null,'Your cart is empty. Add something from the menu.'));formBox.innerHTML='';return;
}
var subtotal=0;
cart.forEach(function(entry,index){
var line=priceOf(entry);subtotal+=line;
var row=el('div',{'class':'order-row'});
row.appendChild(el('span',{'class':'order-row-label'},entry.name+' x '+entry.quantity+(entry.variants.length?' ('+entry.variants.join(', ')+')':'')+(entry.extras.length?' + '+entry.extras.join(', '):'')));
var side=el('span',{'class':'order-side'});
side.appendChild(el('span',{'class':'order-line-price'},money(line)));
var actions=el('span',{'class':'order-actions'});
var minus=el('button',{'class':'order-qty',type:'button','aria-label':'Decrease '+entry.name},'−');minus.disabled=entry.quantity<=1;minus.addEventListener('click',function(){if(entry.quantity<=1)return;entry.quantity-=1;renderCart();window.mrPlay&&window.mrPlay('qtyDown');});
var qtyNum=el('span',{'class':'order-qty-num'},String(entry.quantity));
var plus=el('button',{'class':'order-qty',type:'button','aria-label':'Increase '+entry.name},'+');plus.disabled=entry.quantity>=50;plus.addEventListener('click',function(){if(entry.quantity>=50)return;entry.quantity+=1;renderCart();window.mrPlay&&window.mrPlay('qtyUp');});
var rm=el('button',{'class':'order-remove',type:'button','aria-label':'Remove '+entry.name},'Remove');rm.addEventListener('click',function(){cart.splice(index,1);renderCart();window.mrPlay&&window.mrPlay('removeFromCart');});
actions.appendChild(minus);actions.appendChild(qtyNum);actions.appendChild(plus);actions.appendChild(rm);
side.appendChild(actions);row.appendChild(side);cartBox.appendChild(row);
});
cartBox.appendChild(el('div',{'class':'order-row'},'Subtotal '+money(subtotal)));
paintCartBar(subtotal,cart.length);
renderForm(subtotal);
}
function renderForm(subtotal){
formBox.innerHTML='';formBox.appendChild(el('h3',null,'Checkout'));
var form=el('div',{'class':'order-form'});
function field(labelText,node){var l=el('label',null,labelText);l.appendChild(node);return l;}
var name=el('input',{type:'text',autocomplete:'name',required:'required',placeholder:'e.g. Jane Wanjiku'});
var phone=el('input',{type:'tel',inputmode:'tel',placeholder:'0712 345 678',required:'required'});
var fulfilment=el('select');
if(settings.deliveryEnabled!==false)fulfilment.appendChild(el('option',{value:'delivery'},'Delivery'));
if(settings.collectionEnabled!==false)fulfilment.appendChild(el('option',{value:'collection'},'Collection'));
var area=null;
if(settings.deliveryAreas&&settings.deliveryAreas.length){area=el('select');var blank=el('option',{value:''},'Choose area');area.appendChild(blank);settings.deliveryAreas.forEach(function(a){var o=el('option',{value:a.name},a.name+' ('+money(a.feeMinor)+')');area.appendChild(o);});}
var address=el('input',{type:'text',placeholder:'House, street and area'});address.autocomplete='street-address';
var notes=el('input',{type:'text',placeholder:'Notes (optional)'});
form.appendChild(field('Your name',name));form.appendChild(field('Phone (M-Pesa)',phone));form.appendChild(field('Delivery or collection',fulfilment));if(area)form.appendChild(field('Delivery area',area));
var addressLabel=field('Delivery address',address);form.appendChild(addressLabel);form.appendChild(field('Notes',notes));
var summary=el('div',{'class':'order-summary'});
function paintSummary(){var f=deliveryFeeFor(subtotal,fulfilment.value,area?area.value:'');summary.innerHTML='';summary.appendChild(el('div',{'class':'order-row'},'Subtotal '+money(subtotal)));summary.appendChild(el('div',{'class':'order-row'},(fulfilment.value==='delivery'?'Delivery ':'Collection ')+(f?money(f):'Free')));summary.appendChild(el('div',{'class':'order-row order-total'},'Total '+money(subtotal+f)));}
var payBtn=el('button',{'class':'btn-sun',type:'button'},isDemo?'Place test order and pay':'Place order and pay');payBtn.style.marginTop='4px';
var status=el('div',{'class':'status'});status.setAttribute('role','status');status.setAttribute('aria-live','polite');
function syncFulfilment(){var d=fulfilment.value==='delivery';addressLabel.style.display=d?'grid':'none';if(area)area.parentElement.style.display=d?'grid':'none';paintSummary();}
fulfilment.addEventListener('change',syncFulfilment);if(area)area.addEventListener('change',paintSummary);
syncFulfilment();
payBtn.addEventListener('click',function(){
if(!cart.length){status.textContent='Your cart is empty.';window.mrPlay&&window.mrPlay('warning');return;}
var msg='';
if(!name.value.trim())msg='Please enter your name.';
else if(!/^254[17][0-9]{8}$/.test(normalisePhone(phone.value)))msg='Enter a valid Kenyan mobile number, for example 0712345678.';
else if(fulfilment.value==='delivery'&&area&&!area.value)msg='Choose your delivery area.';
else if(fulfilment.value==='delivery'&&!address.value.trim())msg='Please enter your delivery address.';
if(msg){status.textContent=msg;window.mrPlay&&window.mrPlay('warning');return;}
var customerName=name.value.trim();
var method=fulfilment.value;
var unitSubtotal=cart.reduce(function(sum,c){return sum+priceOf(c);},0);
var fee=deliveryFeeFor(unitSubtotal,method,area?area.value:'');
var total=unitSubtotal+fee;
payBtn.disabled=true;status.textContent=isDemo?'Placing your test order...':'Placing order...';
var payload={customerName:customerName,customerPhone:phone.value,fulfilment:method,deliveryAddress:method==='delivery'?address.value:null,deliveryArea:method==='delivery'&&area?area.value:null,notes:notes.value,items:cart.map(function(c){return {menuItemId:c.menuItemId,quantity:c.quantity,variants:c.variants,extras:c.extras};})};
var demoOrderUrl=${JSON.stringify(isPreview ? '/api/public/demo/' + encodeURIComponent(previewId) + '/orders' : '')};
var url=isDemo?demoOrderUrl:'/api/public/sites/'+ref+'/orders';
fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}).then(function(r){return r.json().then(function(d){return {ok:r.ok,d:d};});}).then(function(res){
if(!res.ok){status.textContent=(res.d&&res.d.error&&res.d.error.message)||'Order failed. Please try again.';window.mrPlay&&window.mrPlay('error');payBtn.disabled=false;return;}
var order=res.d.data.order;
if(isDemo){
status.textContent='Order '+order.orderNumber+' placed. Total '+money(order.totalMinor)+'. Sending M-Pesa request to '+customerName+' on '+phone.value.trim()+'...';window.mrPlay&&window.mrPlay('orderPlaced');
setTimeout(function(){
lastOrder={orderNumber:order.orderNumber,customerName:customerName,totalMinor:order.totalMinor,subtotalMinor:order.subtotalMinor,deliveryFeeMinor:order.deliveryFeeMinor,fulfilment:method,items:order.items,receipt:'DEMO-'+Math.random().toString(36).slice(2,8).toUpperCase()};
cart=[];renderCart();window.mrPlay&&window.mrPlay('paymentSuccess');
},1300);
return;
}
status.textContent='Order '+order.orderNumber+' placed. Total '+money(order.totalMinor)+'. Starting M-Pesa payment...';window.mrPlay&&window.mrPlay('orderPlaced');
return fetch('/api/public/sites/'+ref+'/orders/'+order.id+'/pay',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:order.trackingToken})}).then(function(r){return r.json().then(function(d){return {ok:r.ok,d:d};});}).then(function(pay){
if(pay.ok&&pay.d.data.success){status.textContent=status.textContent+' '+pay.d.data.message+' Check your phone and enter your M-Pesa PIN.';cart=[];renderCart();window.mrPlay&&window.mrPlay('paymentInitiated');}
else{status.textContent=status.textContent+' '+((pay.d&&pay.d.error&&pay.d.error.message)||(pay.d&&pay.d.data&&pay.d.data.message)||'Payment could not start.');window.mrPlay&&window.mrPlay('paymentFailed');}
payBtn.disabled=false;
});
}).catch(function(){status.textContent='Network error. Please try again.';window.mrPlay&&window.mrPlay('error');payBtn.disabled=false;});
});
form.appendChild(summary);form.appendChild(payBtn);form.appendChild(status);formBox.appendChild(form);
}
renderCart();
var tryTwo=document.getElementById('tryTwoBtn');
if(tryTwo){tryTwo.addEventListener('click',function(){if(!menu.length)return;menu.slice(0,2).forEach(function(item){addEntry(item,[],[],1);});renderCart();window.mrPlay&&window.mrPlay('customisationComplete');scrollToCart();});}
})();`
    : ''

  const purchaseSection = isPreview
    ? `<section class="purchase-band" id="purchase"><div class="container purchase-grid">
<div class="purchase-copy reveal"><p class="eyebrow">Get this website</p><h2>Like what you see? Let\'s build one for your business!</h2><p class="price-line">Your business name, your menu, your photos and your colours on a complete restaurant website like this one.</p><p class="purchase-note">Monthly package: KSh 5,000 setup plus KSh 5,000 per month. Lifetime package: KSh 30,000 once. Message us on WhatsApp and we will set it up for you.</p></div>
<div class="purchase-card reveal"><label>Your name<input id="custName" autocomplete="name"></label><label>Business name<input id="bizName" autocomplete="organization" value="${safeName}"></label><label>Kenyan phone (2547...)<input id="custPhone" type="tel" inputmode="tel" autocomplete="tel"></label><label>Email (optional)<input id="custEmail" type="email" inputmode="email" autocomplete="email"></label><a class="btn-sun buy" id="buyBtn" href="${escapeHtml(waHref)}" target="_blank" rel="noreferrer">Do you want this website for your business? Chat on WhatsApp</a><div class="status" id="status" role="status" aria-live="polite">No payment is taken on this page. We reply on WhatsApp.</div></div>
</div></section>`
    : ''

  const footerText = isPreview
    ? `Website preview for ${safeName}. This page follows the My Restaurant main site style.`
    : `© ${new Date().getFullYear()} ${safeName}. All rights reserved.`
  const footerBrand = isPreview ? 'My Restaurant' : safeName
  const footerBlurb = isPreview
    ? 'This is a live demo of a complete restaurant website built by My Restaurant.'
    : `Order online from ${businessName} for delivery or collection.`
  const footerHtml = `<footer class="footer"><div class="container">
<div class="footer-grid">
<div><span class="brand">${LOGO_MARK}<span>${escapeHtml(footerBrand)}</span></span><p class="footer-blurb">${escapeHtml(footerBlurb)}</p></div>
<div class="footer-cols"><h4>Explore</h4><a href="#menu">Menu &amp; flavors</a><a href="#offers">Offers</a><a href="#reviews">Reviews</a><a href="#about">About us</a><a href="#contact">Contact</a></div>
<div class="footer-cols"><h4>Contact</h4><p>${escapeHtml(displayPhone)}</p><p>${escapeHtml(content.location ?? 'Nairobi, Kenya')}</p></div>
<div class="footer-cols"><h4>Opening hours</h4><p>Mon–Thu: 11:00–23:00</p><p>Fri–Sat: 11:00–01:00</p><p>Sun: 12:00–22:00</p></div>
</div>
<div class="footer-bottom"><p>${escapeHtml(footerText)}</p><p>${isPreview ? 'Demo website by My Restaurant' : 'Website by My Restaurant'}</p></div>
</div></footer>`

  const SOUND_SCRIPT = `
(function(){
var KEY='my-restaurant-sound-v1';
function readState(){try{var raw=localStorage.getItem(KEY);if(!raw)return {enabled:false,volume:0.6};var p=JSON.parse(raw);var en=p&&p.enabled&&p.enabled.customer===true;var vol=p&&typeof p.volume==='number'?Math.min(1,Math.max(0,p.volume)):0.6;return {enabled:en,volume:vol};}catch(e){return {enabled:false,volume:0.6};}}
var state=readState();
var ctx=null,master=null,active=0,last={};
var recipes={addToCart:[[523,0,.09,.5],[784,.07,.14,.45]],removeFromCart:[[420,0,.1,.4],[280,.07,.14,.32]],qtyUp:[[660,0,.07,.3]],qtyDown:[[392,0,.07,.28]],selection:[[700,0,.07,.32,'triangle']],customisationComplete:[[523,0,.08,.36],[659,.07,.08,.36],[880,.14,.16,.38]],openCart:[[320,0,.14,.26,0,480]],clearCart:[[520,0,.09,.28],[380,.08,.09,.26],[260,.16,.14,.24]],success:[[660,0,.1,.4],[880,.09,.18,.42]],error:[[240,0,.12,.34,'triangle'],[180,.11,.16,.3,'triangle']],warning:[[440,0,.1,.32],[392,.11,.14,.3]],paymentInitiated:[[440,0,.09,.34],[554,.08,.12,.34]],paymentSuccess:[[523,0,.12,.4],[659,.09,.12,.38],[784,.18,.12,.38],[1046,.27,.3,.4]],paymentFailed:[[330,0,.14,.36,'triangle'],[247,.13,.22,.32,'triangle']],orderPlaced:[[523,0,.1,.38],[659,.08,.1,.38],[784,.16,.2,.4]],notification:[[880,0,.1,.34],[1174,.11,.16,.32]],websiteEnquiry:[[587,0,.1,.38],[784,.08,.1,.38],[988,.16,.2,.4]],navigation:[[420,0,.06,.24]],saveComplete:[[600,0,.08,.34],[800,.07,.14,.34]],purchaseSuccess:[[523,0,.12,.42],[659,.09,.12,.4],[784,.18,.12,.4],[1046,.27,.32,.42]]};
function gainFor(){return Math.pow(state.volume,1.4)*0.5;}
function ensure(){if(ctx)return ctx;try{var C=window.AudioContext||window.webkitAudioContext;if(!C)return null;ctx=new C();master=ctx.createGain();master.gain.value=gainFor();master.connect(ctx.destination);return ctx;}catch(e){return null;}}
function play(name,force){try{if(!force&&(!state.enabled||state.volume<=0))return false;var c=ensure();if(!c||!master)return false;if(c.state==='suspended')c.resume();var steps=recipes[name];if(!steps)return false;var now=c.currentTime,stamp=Date.now();if(!force&&stamp-(last[name]||0)<45)return false;if(active>8)return false;last[name]=stamp;active++;var left=steps.length;steps.forEach(function(s){var o=c.createOscillator(),g=c.createGain();o.type=s[4]||'sine';var start=now+s[1],end=start+s[2],peak=Math.max(0.0001,(s[3]||0.35)*0.6);o.frequency.setValueAtTime(s[0],start);if(s[5])o.frequency.exponentialRampToValueAtTime(Math.max(1,s[5]),end);g.gain.setValueAtTime(0.0001,start);g.gain.exponentialRampToValueAtTime(peak,start+Math.min(0.02,s[2]/3));g.gain.exponentialRampToValueAtTime(0.0001,end);o.connect(g);g.connect(master);o.start(start);o.stop(end+0.02);o.onended=function(){left--;if(left<=0)active=Math.max(0,active-1);try{o.disconnect();g.disconnect();}catch(e){}};});return true;}catch(e){return false;}}
window.mrPlay=function(name){return play(name,false);};
window.mrPreviewSound=function(name){return play(name,true);};
function paint(){var btn=document.getElementById('mrSoundToggle');if(!btn)return;btn.textContent=state.enabled?'Sound: On':'Sound: Off';btn.setAttribute('aria-pressed',state.enabled?'true':'false');btn.setAttribute('aria-label',state.enabled?'Sound on. Tap to turn off.':'Sound off. Tap to turn on.');}
function persist(){try{var raw=localStorage.getItem(KEY);var p=raw?JSON.parse(raw):{};var enabled=Object.assign({customer:false,restaurant:false,admin:false},p&&p.enabled?p.enabled:{});enabled.customer=state.enabled;localStorage.setItem(KEY,JSON.stringify({enabled:enabled,volume:state.volume}));}catch(e){}}
var toggle=document.getElementById('mrSoundToggle');if(toggle){toggle.addEventListener('click',function(){state.enabled=!state.enabled;persist();paint();if(state.enabled)play('selection',true);});paint();}
})();
`

  const commonScript = `
${SOUND_SCRIPT}
const topbar=document.querySelector('.topbar');
function onScroll(){if(topbar)topbar.classList.toggle('scrolled',window.scrollY>12);}
onScroll();window.addEventListener('scroll',onScroll,{passive:true});
if('IntersectionObserver' in window){const io=new IntersectionObserver(function(entries){entries.forEach(function(entry){if(entry.isIntersecting){entry.target.classList.add('in');io.unobserve(entry.target);}});},{rootMargin:'0px 0px -60px 0px',threshold:0.05});document.querySelectorAll('.reveal').forEach(function(el){io.observe(el);});}else{document.querySelectorAll('.reveal').forEach(function(el){el.classList.add('in');});}
document.querySelectorAll('a[href^="#"]').forEach(function(a){a.addEventListener('click',function(ev){const id=a.getAttribute('href');if(!id||id.length<2)return;const target=document.querySelector(id);if(!target)return;ev.preventDefault();const bar=document.querySelector('.topbar');const offset=(bar?bar.getBoundingClientRect().height:0)+16;const top=target.getBoundingClientRect().top+window.pageYOffset-offset;const reduce=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;try{window.scrollTo({top:top,behavior:reduce?'auto':'smooth'});}catch(e){window.scrollTo(0,top);}if(history.replaceState)history.replaceState(null,'',id);});});
`

  const previewScript = isPreview
    ? `const previewId='${previewId}';
const themes=${JSON.stringify(Object.fromEntries(DEMO_THEMES.map((item) => [item.key, { primary: item.primary, accent: item.accent }])))};
let themeKey='${theme.key}';
function parseHex(c){c=String(c||'').replace('#','');if(c.length===3)c=c.split('').map(function(x){return x+x;}).join('');return [parseInt(c.slice(0,2),16)||0,parseInt(c.slice(2,4),16)||0,parseInt(c.slice(4,6),16)||0];}
function mixHex(a,b,w){var x=parseHex(a),y=parseHex(b);return '#'+x.map(function(v,i){var n=Math.round(v*w+y[i]*(1-w));return n.toString(16).padStart(2,'0');}).join('');}
function applyTheme(key,persist){const t=themes[key];if(!t)return;themeKey=key;const root=document.documentElement;root.style.setProperty('--forest',t.primary);root.style.setProperty('--forest-2',mixHex(t.primary,'#000000',0.72));root.style.setProperty('--leaf',mixHex(t.primary,'#ffffff',0.84));root.style.setProperty('--leaf-2',mixHex(t.primary,'#ffffff',0.72));root.style.setProperty('--sun',t.accent);root.style.setProperty('--sun-2',mixHex(t.accent,'#ffffff',0.78));root.style.setProperty('--lime',mixHex(t.accent,'#ffffff',0.45));root.style.setProperty('--lime-soft',mixHex(t.accent,'#ffffff',0.16));document.querySelectorAll('.theme-swatch').forEach(function(b){const on=b.dataset.theme===key;b.classList.toggle('active',on);b.setAttribute('aria-pressed',on?'true':'false');});if(persist){try{localStorage.setItem('forkfast-theme-'+previewId,key);}catch(e){}fetch('/api/public/demo/'+previewId+'/theme',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({themeKey:key})}).catch(function(){});}}
try{const saved=localStorage.getItem('forkfast-theme-'+previewId);if(saved&&themes[saved])applyTheme(saved,false);}catch(e){}
document.querySelectorAll('.theme-swatch').forEach(function(b){b.addEventListener('click',function(){applyTheme(b.dataset.theme,true);window.mrPlay&&window.mrPlay('selection');});});
${commonScript}
fetch('/api/public/demo/'+previewId+'/events',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({eventType:'opened'})}).catch(()=>{});
(function(){
var wa=document.getElementById('buyBtn');
if(!wa)return;
function clean(v){return (v||'').trim();}
function refresh(){
var name=clean(document.getElementById('custName').value);
var biz=clean(document.getElementById('bizName').value)||'a food business';
var phone=clean(document.getElementById('custPhone').value);
var msg='Hello My Restaurant! I like the '+biz+' website demo. I want a complete website like this for my business.'+(name?' My name is '+name+'.':'')+(phone?' My phone is '+phone+'.':'')+' My preferred colours: '+themeKey+'. Please share the pricing and next steps.';
wa.href='https://wa.me/${WHATSAPP_NUMBER}?text='+encodeURIComponent(msg);
}
['custName','bizName','custPhone'].forEach(function(id){var el=document.getElementById(id);if(el)el.addEventListener('input',refresh);});
refresh();
wa.addEventListener('click',function(){window.mrPlay&&window.mrPlay('websiteEnquiry');var st=document.getElementById('status');if(st)st.textContent='Opening WhatsApp...';});
})();`
    : commonScript

  const tabTitle = isPreview
    ? `<title>${safeName} - Preview</title>`
    : `<title>${safeName}</title>`

  return `<!doctype html><html lang="en"><head><meta charset="utf-8">${tabTitle}<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="${theme.primary}">
<meta name="description" content="${ogDescription}"><meta name="robots" content="index, follow"><link rel="canonical" href="${escapeHtml(pageUrl)}">
<meta property="og:title" content="${safeName}"><meta property="og:description" content="${ogDescription}"><meta property="og:image" content="${escapeHtml(ogImage)}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:type" content="website"><meta property="og:url" content="${escapeHtml(pageUrl)}"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:image" content="${escapeHtml(ogImage)}">
<script type="application/ld+json">${JSON.stringify({"@context":"https://schema.org","@type":"Restaurant","name":businessName,"url":origin||undefined,"description":(content.tagline||`Order from ${businessName} online.`),"image":ogImage,"telephone":phone||undefined,"address":{"@type":"PostalAddress","addressLocality":(typeof content.location === 'string' ? content.location : 'Nairobi'),"addressCountry":"KE"},"servesCuisine":category})}</script>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Outfit:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<style>
:root{--forest:${palette.forest};--forest-2:${palette.forest2};--leaf:${palette.leaf};--leaf-2:${palette.leaf2};--sun:${palette.sun};--sun-2:${palette.sun2};--lime:${palette.lime};--lime-soft:${palette.limeSoft};--card:#f4f4f1;--card-2:#ebebe6;--line:#e4e5df;--line-strong:#cfd1c8;--ink:#121813;--muted:#535b55;--on-forest-muted:rgba(255,255,255,.78)}
${SITE_CSS}${ORDER_CSS}${RICH_CSS}</style></head><body${isPreview ? '' : ' data-live-site="true"'}>
<header class="topbar"><div class="container topbar-inner"><a class="brand" href="#top">${LOGO_MARK}<span>${safeName}</span></a>${headerAction}</div></header>
${previewSections}
<section class="hero" id="top"><div class="container hero-grid">
<div class="hero-copy"><p class="hero-eyebrow">Fresh &bull; Made to order &bull; Delivered hot</p><h1><span class="accent">Order online</span><br>${safeName}</h1><p class="hero-body">${escapeHtml(content.tagline ?? '')}</p>
<ul class="hero-badges"><li><b>★ 4.9</b> from 320+ customers</li><li><b>25–35 min</b> delivery</li><li><b>M-Pesa</b> &amp; cash on delivery</li></ul>
<div class="hero-actions"><a class="btn-sun" href="#menu">Browse the menu</a>${heroCall}</div></div>
<div class="hero-visual"><img class="hero-photo" src="${escapeHtml(heroPhoto)}" alt="${safeName} hero photo" width="440" height="440" loading="eager" fetchpriority="high" decoding="async"><svg class="sparkle" viewBox="0 0 40 40" aria-hidden="true"><path d="M20 2c2 9 6 13 16 15-10 2-14 6-16 16-2-10-6-14-16-16C14 15 18 11 20 2z" fill="var(--sun)" transform="rotate(12 20 20)"/></svg></div>
</div></section>
${trySection}
${perksSection}
<section class="section" id="menu"><div class="container">
<div class="section-head reveal"><h2>Menu &amp; flavors</h2><p>Explore our full menu. Every dish is freshly prepared and priced in Kenyan shillings.</p></div>
<ul class="menu-grid">${productsHtml}</ul>
</div></section>
${orderSection}
${offersSection}
${reviewsSection}
<section class="section" id="about"><div class="container">
<div class="about-card reveal"><div class="about-copy"><h2>About ${safeName}</h2><p>${escapeHtml(content.about ?? '')}</p></div>
<dl class="facts"><div><dt>Location</dt><dd>${escapeHtml(content.location ?? 'Nairobi, Kenya')}</dd></div><div><dt>Contact</dt><dd>${escapeHtml(displayPhone)}</dd></div><div><dt>Delivery note</dt><dd>${escapeHtml(content.deliveryNote ?? 'Delivery and collection available.')}</dd></div><div><dt>Opening hours</dt><dd>Mon–Thu 11:00–23:00 · Fri–Sat 11:00–01:00 · Sun 12:00–22:00</dd></div><div><dt>Payments</dt><dd>M-Pesa, card and cash on delivery</dd></div></dl></div>
</div></section>
${contactSection}
${themeSection}
${purchaseSection}
${footerHtml}
<script>
${isPreview ? previewScript + orderScript : commonScript + orderScript}
</script></body></html>`
}
