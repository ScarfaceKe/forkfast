import { DEMO_HERO_PHOTOS, DEMO_STYLE_THEME, DEMO_THEMES, demoPhotoForProduct } from '../shared/demo'
import { buildPreviewMenu, builderLabel, resolveBuilderType, type BuilderGroup, type BuilderProduct } from '../shared/builder'
import { builderClientJs } from './builder-client'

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
  imageUrl?: string | null
  variants: SiteMenuOption[]
  extras: SiteMenuOption[]
  builderType?: string
  builderSimple?: boolean
  groups?: BuilderGroup[]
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
  menu?: SiteMenuItem[]
  orderSettings?: SiteOrderSettings
  /** Pre-built demo menu for preview mode (optional override). */
  builderMenu?: BuilderProduct[]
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
.preview-pill,.top-link{border:1.5px solid rgba(255,255,255,.55);border-radius:999px;padding:6px 14px;font-size:13px;color:var(--on-forest-muted);text-decoration:none;white-space:nowrap;flex:none}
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

const ORDER_CSS = `.order-controls{display:grid;gap:8px;margin-top:12px}.order-controls label{display:grid;gap:4px;font-size:13px}.order-controls select,.order-controls input[type=number]{height:40px;border:1.5px solid var(--line-strong);border-radius:12px;padding:0 10px;font:inherit;font-size:16px;background:#fff}.extra-row{display:inline-flex;align-items:center;gap:6px;margin-right:10px;font-size:13px}.extra-row input{width:auto;height:auto}.order-cart{margin-top:22px;background:var(--card);border-radius:20px;padding:18px}.order-cart h3{margin:0 0 10px;font-size:20px}.order-row{display:flex;justify-content:space-between;gap:12px;padding:6px 0;font-size:14px}.order-form{display:grid;gap:10px;margin-top:16px}.order-form label{display:grid;gap:4px;font-size:14px;font-weight:500}.order-form select{height:46px;border:1.5px solid var(--line-strong);border-radius:14px;padding:0 12px;font:inherit;background:#fff}.order-remove{border:0;background:transparent;color:var(--leaf);font:inherit;cursor:pointer;text-decoration:underline}`

const BUILDER_CSS = `
.builder-head{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:16px;margin-bottom:24px}
.builder-title{margin:0;font-size:clamp(1.5rem,1.1rem + 1.3vw,2.1rem);font-weight:700;letter-spacing:-.02em}
.builder-sub{margin:6px 0 0;font-size:15px;line-height:1.6;color:var(--muted)}
.builder-cart-btn{white-space:nowrap}
.builder-grid{grid-template-columns:repeat(auto-fit,minmax(220px,1fr))}
.builder-open{min-height:44px}
.builder-overlay{position:fixed;inset:0;z-index:80;background:rgba(12,18,14,.55);display:flex;align-items:flex-end;justify-content:center;padding:0;backdrop-filter:blur(2px)}
.builder-sheet{position:relative;background:#fff;color:var(--ink);width:100%;max-width:620px;max-height:92vh;overflow-y:auto;-webkit-overflow-scrolling:touch;border-radius:24px 24px 0 0;padding:20px 18px 28px;box-shadow:0 -20px 60px -20px rgba(0,0,0,.5);animation:sheetUp .3s cubic-bezier(.22,1,.36,1) both}
@keyframes sheetUp{from{transform:translateY(40px);opacity:.4}to{transform:none;opacity:1}}
@keyframes popIn{from{transform:scale(.4);opacity:0}to{transform:scale(1);opacity:1}}
.builder-close{position:absolute;top:12px;right:12px;width:40px;height:40px;border-radius:50%;border:0;background:var(--card);font-size:24px;line-height:1;cursor:pointer;color:var(--ink);z-index:2}
.plate-stage{display:flex;flex-direction:column;align-items:center;padding:10px 0 6px}
.plate{position:relative;width:min(64vw,240px);height:min(64vw,240px);border-radius:50%;background:radial-gradient(circle at 35% 30%,#fff,#eef0ec 70%,#e2e6df);box-shadow:0 18px 30px -18px rgba(0,0,0,.35),inset 0 0 0 10px rgba(255,255,255,.65);display:flex;align-items:center;justify-content:center}
.plate-main{width:58%;height:58%;object-fit:cover;border-radius:50%;box-shadow:0 8px 18px -8px rgba(0,0,0,.4);background:#fff}
.plate-items{position:absolute;inset:0}
.plate-item{position:absolute;width:58px;height:58px;border-radius:50%;background:#fff;border:3px solid #fff;box-shadow:0 6px 14px -6px rgba(0,0,0,.45);overflow:hidden;display:flex;align-items:center;justify-content:center;font-size:9px;font-weight:600;text-align:center;line-height:1.05;animation:popIn .28s cubic-bezier(.22,1,.36,1) both;padding:2px}
.plate-item img{width:100%;height:100%;object-fit:cover;border-radius:50%;position:absolute;inset:0}
.plate-item span{position:relative;z-index:1;background:rgba(255,255,255,.82);border-radius:6px;padding:0 2px;max-width:100%}
.plate-item.slot-0{top:-8px;left:50%;transform:translateX(-50%)}
.plate-item.slot-1{top:18%;right:-6px}
.plate-item.slot-2{bottom:10%;right:2%}
.plate-item.slot-3{bottom:-8px;left:50%;transform:translateX(-50%)}
.plate-item.slot-4{bottom:10%;left:2%}
.plate-item.slot-5{top:18%;left:-6px}
.plate-tray{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:10px}
.tray-item{display:inline-flex;align-items:center;gap:6px;background:var(--card);border-radius:999px;padding:4px 10px 4px 4px;font-size:12px;font-weight:500}
.tray-item img{width:26px;height:26px;border-radius:50%;object-fit:cover}
.plate-caption{width:100%;text-align:center;margin:6px 0 0;font-size:13px;color:var(--muted)}
.builder-info h3{margin:0;font-size:22px;font-weight:700;letter-spacing:-.01em}
.builder-desc{margin:6px 0 0;font-size:15px;color:var(--muted);line-height:1.5}
.builder-price-row{display:flex;justify-content:space-between;align-items:center;margin-top:12px;font-size:15px;padding:10px 14px;background:var(--card);border-radius:12px}
.group-tabs{display:flex;gap:8px;overflow-x:auto;margin:16px -18px 0;padding:0 18px 4px;-webkit-overflow-scrolling:touch}
.group-tab{flex:none;border:1.5px solid var(--line-strong);background:#fff;color:var(--ink);border-radius:999px;padding:9px 15px;font:inherit;font-size:13px;font-weight:600;cursor:pointer}
.group-tab.active{background:var(--forest);border-color:var(--forest);color:#fff}
.group-panel{margin-top:14px}
.group-hint{margin:0 0 10px;font-size:12px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--muted)}
.option-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px}
.option-card{display:flex;align-items:center;gap:10px;text-align:left;border:1.5px solid var(--line-strong);background:#fff;border-radius:14px;padding:8px;font:inherit;cursor:pointer;transition:border-color .15s,box-shadow .15s,transform .15s}
.option-card:active{transform:scale(.98)}
.option-card.selected{border-color:var(--forest);box-shadow:0 0 0 2px var(--forest);background:var(--lime-soft)}
.option-card.disabled{opacity:.45;cursor:not-allowed}
.option-card img{width:46px;height:46px;border-radius:10px;object-fit:cover;flex:none;background:var(--card)}
.option-text{display:flex;flex-direction:column;min-width:0}
.option-text strong{font-size:13px;font-weight:600;overflow-wrap:anywhere}
.option-text small{font-size:12px;color:var(--muted)}
.group-panel input{height:44px;border:1.5px solid var(--line-strong);border-radius:12px;padding:0 12px;font:inherit;font-size:16px;width:100%;background:#fff;color:var(--ink)}
.price-breakdown{margin-top:16px;border-top:1px solid var(--line);padding-top:10px;display:grid;gap:6px}
.price-line{display:flex;justify-content:space-between;gap:12px;font-size:13px;color:var(--muted)}
.price-line.total{font-size:16px;color:var(--ink);border-top:1px solid var(--line);padding-top:8px;margin-top:2px}
.builder-footer{margin-top:14px}
.builder-footer-row{display:flex;align-items:center;gap:12px}
.qty-stepper{display:inline-flex;align-items:center;gap:4px;border:1.5px solid var(--line-strong);border-radius:999px;padding:3px;flex:none}
.qty-stepper button{width:36px;height:36px;border-radius:50%;border:0;background:var(--card);font-size:18px;cursor:pointer;color:var(--ink)}
.qty-stepper span{min-width:24px;text-align:center;font-weight:600}
.builder-msg{min-height:18px;font-size:13px;color:var(--tomato-ink,#b3261e);margin-bottom:8px}
.builder-toast{position:fixed;left:50%;bottom:24px;transform:translate(-50%,20px);background:var(--forest);color:#fff;padding:12px 18px;border-radius:999px;font-size:14px;font-weight:500;opacity:0;pointer-events:none;transition:opacity .2s,transform .2s;z-index:120;box-shadow:0 12px 24px -12px rgba(0,0,0,.5)}
.builder-toast.show{opacity:1;transform:translate(-50%,0)}
.cart-sheet .cart-line{display:flex;gap:10px;align-items:flex-start;padding:12px 0;border-bottom:1px solid var(--line)}
.cart-thumb{width:54px;height:54px;border-radius:12px;object-fit:cover;flex:none;background:var(--card)}
.cart-info{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}
.cart-info strong{font-size:14px}
.cart-opts{font-size:12px;color:var(--muted);line-height:1.4}
.cart-controls{display:inline-flex;align-items:center;gap:4px}
.cart-controls button{width:30px;height:30px;border-radius:50%;border:1px solid var(--line-strong);background:#fff;font-size:16px;cursor:pointer}
.cart-actions{display:flex;gap:12px}
.link-btn{border:0;background:transparent;color:var(--forest);font:inherit;font-size:12px;font-weight:600;cursor:pointer;padding:2px 0;text-decoration:underline}
.cart-price{font-size:14px;font-weight:600;white-space:nowrap}
.cart-subtotal{display:flex;justify-content:space-between;padding:14px 0 4px;font-size:16px}
.builder-field{display:block;margin:10px 0 4px;font-size:13px;font-weight:600}
.builder-field input,.builder-field select{width:100%;height:44px;border:1.5px solid var(--line-strong);border-radius:12px;padding:0 12px;font:inherit;font-size:16px;background:#fff;color:var(--ink)}
.demo-note{background:var(--sun);color:var(--ink);border-radius:12px;padding:12px 14px;font-size:14px;font-weight:600;margin:12px 0 0}
@media(min-width:640px){.builder-overlay{align-items:center;padding:24px}.builder-sheet{border-radius:24px;padding-bottom:22px}.group-tabs{margin:16px 0 0;padding:0}}
`

const LOGO_MARK = `<svg viewBox="0 0 40 40" class="mark" aria-hidden="true"><path d="M6 26c4 6 12 9 20 6" stroke="#f7c32e" stroke-width="3.4" fill="none" stroke-linecap="round"/><path d="M3 19c2 4 5 7 9 8.5" stroke="#f7c32e" stroke-width="3.4" fill="none" stroke-linecap="round" opacity=".55"/><path d="M17 5v9a4 4 0 0 0 3 3.8V33a2 2 0 0 0 4 0V17.8A4 4 0 0 0 27 14V5M22 5v8M33 5c-2.2 0-3.6 4.4-3.6 10 0 2 1 3.6 2.6 4V33a2 2 0 0 0 4 0V5z" stroke="currentColor" stroke-width="2.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`

function phoneHref(phone: string): string {
  const cleaned = String(phone ?? '').replace(/[^+\d]/g, '')
  if (/^254\d{9}$/.test(cleaned)) return '+' + cleaned
  if (/^0\d{9}$/.test(cleaned)) return '+254' + cleaned.slice(1)
  return cleaned || '#'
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
  const theme = DEMO_THEMES.find((item) => item.key === options.themeKey) ?? DEMO_THEMES.find((item) => item.key === DEMO_STYLE_THEME)!
  const palette = themePalette(theme.primary, theme.accent)
  const heroPhoto = (typeof content.heroImage === 'string' && content.heroImage.trim())
    ? content.heroImage
    : (DEMO_HERO_PHOTOS[category as keyof typeof DEMO_HERO_PHOTOS] ?? DEMO_HERO_PHOTOS.restaurant)
  const products = Array.isArray(content.products) ? content.products : []
  const productsHtml = productListHtml(category, products)
  const previewId = options.previewId ?? ''
  const phone = typeof content.contactPhone === 'string' ? content.contactPhone.trim() : ''
  const safeName = escapeHtml(businessName)

  const swatches = DEMO_THEMES.map((item) =>
    `<button type="button" class="theme-swatch${item.key === theme.key ? ' active' : ''}" data-theme="${item.key}" aria-pressed="${item.key === theme.key}"><span class="swatch-dots" aria-hidden="true"><i style="background:${item.primary}"></i><i style="background:${item.accent}"></i></span>${escapeHtml(item.label)}</button>`,
  ).join('')

  const headerAction = isPreview
    ? '<span class="preview-pill">Website preview</span>'
    : '<a class="top-link" href="#menu">Menu</a>'

  const heroCall = !isPreview && phone
    ? `<a class="btn-sun btn-ghost" href="tel:${escapeHtml(phoneHref(phone))}">Call ${escapeHtml(phone)}</a>`
    : ''

  const previewSections = isPreview
    ? `<div class="preview-banner"><div class="container">PREVIEW ONLY — not a live website. Ordering and payments are disabled.</div></div>`
    : ''

  const themeSection = isPreview
    ? `<section class="section theme-section" id="theme"><div class="container">
<div class="theme-card reveal"><div class="theme-copy"><h2>Choose your website colour</h2><p>Pick a colour theme. The layout, scroll motion, menu and photos stay the same.</p></div><div class="swatches" id="swatches">${swatches}</div></div>
</div></section>`
    : ''

  const orderRef = options.orderRef ?? ''

  // Universal product builder: one engine for previews and live websites.
  const builderMenu: BuilderProduct[] = isPreview
    ? buildPreviewMenu(category, products, demoPhotoForProduct)
    : (options.menu ?? []).map((item, idx) => ({
        id: item.id,
        name: item.name,
        description: item.description ?? null,
        imageUrl: item.imageUrl ?? demoPhotoForProduct(category, item.name, idx),
        priceMinor: item.priceMinor,
        category: item.category ?? null,
        builderType: item.builderSimple ? 'generic' : resolveBuilderType(item.builderType, category, item.name),
        groups: item.builderSimple ? [] : (item.groups ?? []),
      }))
  const pageType = resolveBuilderType('auto', category)
  const previewHeadings: Record<string, string> = {
    plate: 'Build Your Perfect Meal',
    burger: 'Build Your Perfect Burger',
    pizza: 'Build Your Perfect Pizza',
    shawarma: 'Build Your Perfect Wrap',
    cake: 'Design Your Perfect Cake',
    drink: 'Build Your Perfect Drink',
    generic: 'Build Your Perfect Order',
  }
  const builderHeading = isPreview ? (previewHeadings[pageType] ?? 'Build Your Perfect Meal') : 'Order online'
  const builderSection = `<section class="section" id="${isPreview ? 'build' : 'order'}"><div class="container">
<div class="section-head reveal" style="text-align:left;margin-bottom:22px"><p class="eyebrow">${isPreview ? 'Interactive Website Preview — Try Building Your Order' : builderLabel(pageType)}</p><h2>${escapeHtml(builderHeading)}</h2><p>${isPreview ? 'Select a dish, add sides, drinks and sauces, watch your plate and price update, then add it to the cart. This is a working demonstration using sample prices.' : 'Choose a dish, customise it and watch the price update. Every selection is checked on the server before you pay.'}</p></div>
<div id="orderApp"><p>Loading menu...</p></div>
</div></section>`
  const builderScript = builderClientJs({
    mode: isPreview ? 'preview' : 'live',
    ref: isPreview ? previewId : orderRef,
    menu: builderMenu,
    settings: options.orderSettings ?? { deliveryEnabled: true, collectionEnabled: true, deliveryFeeMinor: 0, freeDeliveryOverMinor: null, minOrderMinor: 0, deliveryAreas: [] },
  })

  const purchaseSection = isPreview
    ? `<section class="purchase-band" id="purchase"><div class="container purchase-grid">
<div class="purchase-copy reveal"><p class="eyebrow">Get this website</p><h2>Ready to sell online like this?</h2><p id="price" class="price-line">Loading price...</p></div>
<div class="purchase-card reveal"><label>Your name<input id="custName" autocomplete="name"></label><label>Business name<input id="bizName" autocomplete="organization" value="${safeName}"></label><label>Kenyan phone (2547...)<input id="custPhone" type="tel" inputmode="tel" autocomplete="tel"></label><label>Email (optional)<input id="custEmail" type="email" inputmode="email" autocomplete="email"></label><button class="btn-sun buy" id="buyBtn" type="button">Do you want this website for your business?</button><div class="status" id="status" role="status" aria-live="polite"></div></div>
</div></section>`
    : ''

  const footerText = isPreview
    ? `Website preview for ${safeName}. This page follows the Forkfast main site style.`
    : `© ${new Date().getFullYear()} ${safeName}. All rights reserved.`
  const footerBrand = isPreview ? 'Forkfast' : safeName

  const commonScript = `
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
document.querySelectorAll('.theme-swatch').forEach(function(b){b.addEventListener('click',function(){applyTheme(b.dataset.theme,true);});});
${commonScript}
fetch('/api/public/pricing').then(r=>r.json()).then(d=>{const p=d.data.pricing;const total=(p.standardPriceMinor+p.setupFeeMinor)/100;document.getElementById('price').textContent='Total payable: KSh '+total.toFixed(2)+' (monthly subscription plus setup fee). '+(p.maintenanceMonthlyMinor>0?'Monthly maintenance: KSh '+(p.maintenanceMonthlyMinor/100).toFixed(2)+'/month.':'Monthly maintenance and basic support are included.');}).catch(()=>{document.getElementById('price').textContent='Pricing not available.';});
fetch('/api/public/demo/'+previewId+'/events',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({eventType:'opened'})}).catch(()=>{});
document.getElementById('buyBtn').addEventListener('click',async()=>{const status=document.getElementById('status');status.textContent='Starting checkout...';const body={customerName:document.getElementById('custName').value,businessName:document.getElementById('bizName').value,customerPhone:document.getElementById('custPhone').value,customerEmail:document.getElementById('custEmail').value,themeKey:themeKey};try{const r=await fetch('/api/public/demo/'+previewId+'/checkout',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const d=await r.json();if(!r.ok){status.textContent=d.error?.message||'Checkout failed.';return;}status.textContent='Checkout started. Check your phone for the M-Pesa prompt. Reference: '+d.data.checkoutRequestId;}catch(e){status.textContent='Network error.';}});`
    : commonScript

  const tabTitle = isPreview
    ? `<title>${safeName} - Preview</title>`
    : `<title>${safeName}</title>`

  return `<!doctype html><html lang="en"><head><meta charset="utf-8">${tabTitle}<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="${theme.primary}">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Outfit:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<style>
:root{--forest:${palette.forest};--forest-2:${palette.forest2};--leaf:${palette.leaf};--leaf-2:${palette.leaf2};--sun:${palette.sun};--sun-2:${palette.sun2};--lime:${palette.lime};--lime-soft:${palette.limeSoft};--card:#f4f4f1;--card-2:#ebebe6;--line:#e4e5df;--line-strong:#cfd1c8;--ink:#121813;--muted:#535b55;--on-forest-muted:rgba(255,255,255,.78)}
${SITE_CSS}${ORDER_CSS}${BUILDER_CSS}</style></head><body${isPreview ? '' : ' data-live-site="true"'}>
<header class="topbar"><div class="container topbar-inner"><span class="brand">${LOGO_MARK}<span>${safeName}</span></span>${headerAction}</div></header>
${previewSections}
<section class="hero"><div class="container hero-grid">
<div class="hero-copy"><h1><span class="accent">Order online</span><br>${safeName}</h1><p class="hero-body">${escapeHtml(content.tagline ?? '')}</p><div class="hero-actions"><a class="btn-sun" href="#menu">See the menu</a>${heroCall}</div></div>
<div class="hero-visual"><img class="hero-photo" src="${escapeHtml(heroPhoto)}" alt="${safeName} hero photo" width="440" height="440" decoding="async"><svg class="sparkle" viewBox="0 0 40 40" aria-hidden="true"><path d="M20 2c2 9 6 13 16 15-10 2-14 6-16 16-2-10-6-14-16-16C14 15 18 11 20 2z" fill="var(--sun)" transform="rotate(12 20 20)"/></svg></div>
</div></section>
<section class="section" id="menu"><div class="container">
<div class="section-head reveal"><h2>Our menu</h2><p>Browse our dishes. Prices are shown where available.</p></div>
<ul class="menu-grid">${productsHtml}</ul>
</div></section>
${builderSection}
<section class="section" id="about"><div class="container">
<div class="about-card reveal"><div class="about-copy"><h2>About ${safeName}</h2><p>${escapeHtml(content.about ?? '')}</p></div>
<dl class="facts"><div><dt>Location</dt><dd>${escapeHtml(content.location ?? '—')}</dd></div><div><dt>Contact</dt><dd>${escapeHtml(content.contactPhone ?? '—')}</dd></div><div><dt>Delivery note</dt><dd>${escapeHtml(content.deliveryNote ?? '—')}</dd></div></dl></div>
</div></section>
${themeSection}
${purchaseSection}
<footer class="footer"><div class="container footer-inner"><span class="brand">${LOGO_MARK}<span>${escapeHtml(footerBrand)}</span></span><p>${footerText}</p></div></footer>
<script>
${isPreview ? previewScript : commonScript}
${builderScript}
</script></body></html>`
}
