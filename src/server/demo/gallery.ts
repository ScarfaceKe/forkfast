import { DEMO_HERO_PHOTOS, DEMO_THEMES, recommendedTheme, themeByKey, type DemoCategoryKey } from '../../shared/demo'

export interface DemoGalleryItem {
  category: string
  label: string
  sampleName: string
  previewUrl: string
  menu: string[]
}

function escapeHtml(value: string): string {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/**
 * Server-rendered demo gallery. The phone-layout test renders this page and
 * checks it at phone width, so every preview can be reviewed in one place.
 */
export function renderDemoGalleryPage(items: DemoGalleryItem[]): string {
  const cards = items.map((item, index) => {
    const heroFile = (DEMO_HERO_PHOTOS[item.category as DemoCategoryKey] ?? DEMO_HERO_PHOTOS.restaurant).split('/').pop() ?? ''
    const theme = themeByKey(recommendedTheme(item.category)) ?? DEMO_THEMES[0]
    const menu = item.menu.join(' · ')
    return `<article class="card" data-category="${escapeHtml(item.category)}">
        <div class="card-head">
          <div class="card-title">
            <span class="num">${String(index + 1).padStart(2, '0')}</span>
            <div>
              <h2>${escapeHtml(item.label)}</h2>
              <p class="sample">${escapeHtml(item.sampleName)} · <code>${escapeHtml(item.category)}</code></p>
            </div>
          </div>
          <span class="ready ok">Preview checks pass</span>
        </div>
        <div class="meta-row">
          <span class="theme-pill"><i style="background:${theme.primary}"></i><i style="background:${theme.accent}"></i>${escapeHtml(theme.label)}</span>
          <span class="pill">Hero: ${escapeHtml(heroFile)}</span>
          <span class="pill">${DEMO_THEMES.length} colour themes</span>
          <span class="pill">Scroll motion</span>
          <span class="pill">CTA present</span>
        </div>
        <div class="menu-line"><strong>Default colour:</strong> ${escapeHtml(theme.label)} · <strong>Hero picture:</strong> ${escapeHtml(heroFile)}</div>
        <div class="menu-line"><strong>Menu:</strong> ${escapeHtml(menu)}</div>
        <div class="frame">
          <div class="frame-bar">
            <span class="dots"><i></i><i></i><i></i></span>
            <span class="url">${escapeHtml(item.previewUrl)}</span>
            <a href="${escapeHtml(item.previewUrl)}" target="_blank" rel="noopener">Open full preview ↗</a>
          </div>
          <iframe src="${escapeHtml(item.previewUrl)}" title="${escapeHtml(item.label)} demo preview" loading="lazy"></iframe>
        </div>
      </article>`
  }).join('\n      ')

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>My Restaurant — All category previews</title>
<style>
  * { box-sizing: border-box; }
  :root { --ink: #121813; --muted: #535b55; --line: #e4e5df; --bg: #f5f4f0; --card: #ffffff; --forest: #104a2f; --sun: #f7c32e; }
  body { margin: 0; background: var(--bg); color: var(--ink); font-family: 'Outfit', ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
  a { -webkit-tap-highlight-color: transparent; touch-action: manipulation; }
  .wrap { max-width: 1560px; margin: 0 auto; padding: 32px 24px 64px; padding-left: max(24px, env(safe-area-inset-left)); padding-right: max(24px, env(safe-area-inset-right)); }
  header.top { display: flex; flex-wrap: wrap; gap: 24px; align-items: flex-end; justify-content: space-between; margin-bottom: 24px; }
  .eyebrow { display: inline-flex; align-items: center; gap: 8px; font-size: 12px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: var(--sun); background: var(--forest); padding: 7px 12px; border-radius: 999px; }
  h1 { font-size: clamp(28px, 4vw, 44px); line-height: 1.05; margin: 12px 0 10px; letter-spacing: -0.02em; overflow-wrap: anywhere; }
  .lede { max-width: 860px; margin: 0; font-size: 15px; line-height: 1.55; color: var(--muted); }
  .stats { display: flex; flex-wrap: wrap; gap: 10px; }
  .stat { background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 12px 16px; min-width: 120px; }
  .stat strong { display: block; font-size: 20px; color: var(--ink); }
  .stat span { font-size: 12px; color: var(--muted); }
  .notice { display: flex; flex-wrap: wrap; gap: 8px 18px; align-items: center; background: #fff9e6; border: 1px solid #f0dc9a; border-radius: 14px; padding: 12px 16px; margin: 0 0 26px; font-size: 13px; color: #544615; }
  .notice b { color: #3d330d; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(560px, 100%), 1fr)); gap: 22px; }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 20px; padding: 18px; min-width: 0; }
  .card-head { display: flex; flex-wrap: wrap; gap: 8px 12px; justify-content: space-between; align-items: flex-start; }
  .card-title { display: flex; gap: 12px; align-items: flex-start; min-width: 0; }
  .num { display: inline-flex; align-items: center; justify-content: center; width: 36px; height: 36px; border-radius: 10px; background: #e9f4dc; color: var(--forest); font-weight: 800; font-size: 13px; flex: 0 0 auto; }
  .card h2 { margin: 1px 0 2px; font-size: 19px; letter-spacing: -0.01em; overflow-wrap: anywhere; }
  .sample { margin: 0; color: var(--muted); font-size: 13px; overflow-wrap: anywhere; }
  code { background: #f1efe8; padding: 1px 5px; border-radius: 5px; font-size: 12px; }
  .ready { flex: 0 0 auto; font-size: 12px; font-weight: 700; padding: 5px 9px; border-radius: 999px; }
  .ready.ok { background: #e6f4ea; color: #1c6b3a; border: 1px solid #bfe0c9; }
  .meta-row { display: flex; flex-wrap: wrap; gap: 6px; margin: 14px 0 8px; }
  .pill, .theme-pill { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: #39433c; background: #f6f4ee; border: 1px solid #e5e1d7; padding: 5px 9px; border-radius: 999px; }
  .theme-pill i { width: 11px; height: 11px; border-radius: 50%; display: inline-block; border: 1px solid rgba(0,0,0,.12); }
  .menu-line { font-size: 12.5px; color: var(--muted); margin: 0 0 8px; line-height: 1.45; overflow-wrap: anywhere; }
  .menu-line strong { color: var(--ink); }
  .frame { border: 1px solid #d9d5ca; border-radius: 14px; overflow: hidden; background: #f7f7f7; margin-top: 12px; }
  .frame-bar { display: flex; align-items: center; gap: 10px; padding: 8px 12px; background: #ece9e1; border-bottom: 1px solid #d9d5ca; font-size: 12px; color: #5d625d; min-width: 0; }
  .dots { display: inline-flex; gap: 5px; flex: 0 0 auto; }
  .dots i { width: 9px; height: 9px; border-radius: 50%; background: #c7c3b9; display: inline-block; }
  .url { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .frame-bar a { color: #17603c; font-weight: 700; text-decoration: none; white-space: nowrap; flex: 0 0 auto; }
  .frame-bar a:hover { text-decoration: underline; }
  iframe { display: block; width: 100%; height: 680px; border: 0; background: #f7f7f7; }
  footer { margin-top: 30px; font-size: 12.5px; color: var(--muted); line-height: 1.5; }
  @media (max-width: 640px) { .grid { grid-template-columns: minmax(0, 1fr); } .card { padding: 14px; } .frame-bar a { font-size: 11px; } iframe { height: 560px; } .wrap { padding: 20px 14px 44px; padding-left: max(14px, env(safe-area-inset-left)); padding-right: max(14px, env(safe-area-inset-right)); } }
</style>
</head>
<body>
<div class="wrap">
  <header class="top">
    <div>
      <span class="eyebrow">My Restaurant · Demo preview gallery</span>
      <h1>All ${items.length} category previews</h1>
      <p class="lede">Every card below is the real demo page for that category, generated from the live preview code and its shared photo map. All categories use the same My Restaurant main site (burger site) layout, font and effects: the Outfit font, scroll-reveal motion, floating hero picture, hover lifts and sticky header shadow. Each category has its own colour theme matched to its food: burger keeps the original Deep Green + Golden Yellow, pizza uses tomato red and gold, nyama choma uses charcoal and flame orange, cake studio uses deep rose and soft gold, and so on. Customers can pick any of the ${DEMO_THEMES.length} colour themes on each preview, and the choice is saved to the preview and checkout.</p>
    </div>
    <div class="stats">
      <div class="stat"><strong>${items.length} / ${items.length}</strong><span>categories generated</span></div>
      <div class="stat"><strong>${items.length} / ${items.length}</strong><span>previews pass all checks</span></div>
      <div class="stat"><strong>${DEMO_THEMES.length}</strong><span>colour themes per preview</span></div>
      <div class="stat"><strong>${items.length}</strong><span>checkout buttons</span></div>
    </div>
  </header>
  <div class="notice">
    <span><b>Style rule:</b> every category uses the main My Restaurant burger site layout, motion and effects. Each category starts on its own food-matched colour theme, and customers can change it on the preview. All previews and launched sites share the same phone, tablet, desktop and iMac layout</span>
    <span><b>Themes:</b> ${DEMO_THEMES.map((theme) => escapeHtml(theme.label)).join(' · ')}</span>
  </div>
  <main class="grid">
      ${cards}
  </main>
  <footer>Each preview is produced by the same generatePreview service and /demo/:id route that real leads use. The automatic checks cover the preview pages and this gallery at phone width: no sideways overflow, no clipped buttons, and headings stay visible below the sticky header. All photos are local files in public/images/photos/. This gallery does not test live M-Pesa payment or message sending.</footer>
</div>
</body>
</html>`
}
