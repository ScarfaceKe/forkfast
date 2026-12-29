import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import http from 'node:http'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'

import chromium from '@sparticuz/chromium'
import { inflate } from '@sparticuz/chromium'
import { chromium as playwrightChromium, type Browser, type Page } from 'playwright-core'

import { runMigrations } from '../src/server/db/migrator'
import { createTestEnv, executionContext, stubAssets, type TestEnv } from './helpers'
import { newId, nowIso } from '../src/server/db/client'
import { generatePreview } from '../src/server/demo/service'
import { DEMO_CATEGORIES } from '../src/shared/demo'
import worker from '../src/worker'

const SAMPLES: Record<string, string> = {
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

interface ServedPage { id: string; category: string }

let context: TestEnv
let server: http.Server
let baseUrl = ''
let browser: Browser
let previews: ServedPage[] = []
const previewHtml = new Map<string, string>()

async function renderAllPreviews() {
  const db = context.env.DB!
  const env = { ...context.env, ASSETS: stubAssets } as typeof context.env
  for (const category of DEMO_CATEGORIES) {
    const businessName = SAMPLES[category.key] ?? category.label
    const leadId = newId()
    const now = nowIso()
    await db.prepare(`INSERT INTO leads (id, business_name, name_key, category, subcategory, description, business_model, offerings, website_status, website_url, website_domain, website_issues, location, town, county, shopping_mall, branch, maps_url, status, qualification, outreach_ready, sources, source_url, verification, physically_visited, contacted, priority, duplicate_of, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, '', '', 'ready_made', '[]', 'none', '', '', '[]', 'CBD', 'Nairobi', '', '', '', '', 'new', 'qualified', 1, '[]', '', 'manual', 0, 0, 50, NULL, 'test', ?, ?)`)
      .bind(leadId, businessName, businessName.toLowerCase().replace(/[^a-z0-9]+/g, ''), category.key, now, now)
      .run()
    const preview = await generatePreview(db, 'admin', leadId)
    const response = await worker.fetch(new Request(`https://forkfast.example/demo/${preview.id}`), env, executionContext)
    expect(response.status).toBe(200)
    previewHtml.set(preview.id, await response.text())
    previews.push({ id: preview.id, category: category.key })
  }
}

function startServer(): Promise<http.Server> {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const pathname = decodeURIComponent(url.pathname)
    const send = (status: number, type: string, body: string | Buffer) => {
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' })
      res.end(body)
    }
    try {
      if (pathname.startsWith('/demo/')) {
        const html = previewHtml.get(pathname.slice('/demo/'.length))
        return html ? send(200, 'text/html; charset=utf-8', html) : send(404, 'text/plain; charset=utf-8', 'Not found')
      }
      if (pathname.startsWith('/images/photos/')) {
        const file = path.resolve('public/images/photos', path.basename(pathname))
        const body = await readFile(file)
        const ext = path.extname(file).toLowerCase()
        const type = ext === '.webp' ? 'image/webp' : ext === '.png' ? 'image/png' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : 'application/octet-stream'
        return send(200, type, body)
      }
      return send(404, 'text/plain; charset=utf-8', 'Not found')
    } catch {
      return send(404, 'text/plain; charset=utf-8', 'Not found')
    }
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server))
  })
}

async function launchBrowser(): Promise<Browser> {
  const require = createRequire(import.meta.url)
  const mainPath = require.resolve('@sparticuz/chromium')
  const binDir = path.join(path.dirname(mainPath), '..', 'bin')
  const libRoot = await inflate(path.join(binDir, 'al2023.tar.br'))
  const libDir = path.join(libRoot, 'lib')
  const executablePath = await chromium.executablePath()
  return playwrightChromium.launch({
    executablePath,
    args: chromium.args,
    headless: true,
    env: {
      ...process.env,
      LD_LIBRARY_PATH: [libDir, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':'),
      FONTCONFIG_PATH: '/tmp/fonts',
    },
  })
}

function previewIdFor(categoryKey: string): string {
  const found = previews.find((p) => p.category === categoryKey)
  if (!found) throw new Error(`No preview for ${categoryKey}`)
  return found.id
}

async function openBuilder(page: Page, categoryKey: string, productName: string) {
  const id = previewIdFor(categoryKey)
  await page.goto(`${baseUrl}/demo/${id}`, { waitUntil: 'load' })
  await page.waitForSelector('.builder-card', { timeout: 15000 })
  const card = page.locator('.builder-card', { hasText: productName }).first()
  await card.getByRole('button', { name: 'Build this' }).click()
  await page.waitForSelector('.builder-overlay', { timeout: 15000 })
  await page.waitForTimeout(200)
}

async function selectTab(page: Page, tabName: string) {
  await page.locator('.group-tab', { hasText: tabName }).first().click()
  await page.waitForTimeout(100)
}

async function clickOption(page: Page, optionText: string) {
  await page.locator('button.option-card', { hasText: optionText }).first().click()
  await page.waitForTimeout(200)
}

async function newPage(width: number, height: number, reduced = true) {
  const ctx = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 2,
    isMobile: width < 640,
    hasTouch: width < 640,
    reducedMotion: reduced ? 'reduce' : 'no-preference',
  })
  await ctx.route('**/*', (route) => {
    const url = route.request().url()
    if (url.startsWith(baseUrl) || url.startsWith('data:')) return route.continue()
    return route.abort()
  })
  return { ctx, page: await ctx.newPage() }
}

beforeAll(async () => {
  context = await createTestEnv({ MPESA_TEST_MODE: 'true' } as any)
  await runMigrations(context.env.DB!)
  await renderAllPreviews()
  server = await startServer()
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Test server did not start.')
  baseUrl = `http://127.0.0.1:${address.port}`
  browser = await launchBrowser()
}, 240000)

afterAll(async () => {
  await browser?.close().catch(() => undefined)
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()))
  await context?.dispose()
})

describe('builder visual regression', () => {
  it('mobile builder modal does not overflow the viewport', async () => {
    const { ctx, page } = await newPage(390, 844)
    try {
      await openBuilder(page, 'pizza', 'Margherita (Medium)')
      const overflow = await page.evaluate(() => {
        const cw = document.documentElement.clientWidth
        const scrollWidth = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth)
        const sheet = document.querySelector('.builder-sheet') as HTMLElement | null
        const sheetRect = sheet ? sheet.getBoundingClientRect() : null
        return { cw, scrollWidth, sheetWidth: sheetRect ? Math.round(sheetRect.width) : 0, viewport: window.innerWidth }
      })
      expect(overflow.scrollWidth, `page scrolls sideways (${overflow.scrollWidth} > ${overflow.cw})`).toBeLessThanOrEqual(overflow.cw + 1)
      expect(overflow.sheetWidth, `sheet wider than viewport (${overflow.sheetWidth} > ${overflow.viewport})`).toBeLessThanOrEqual(overflow.viewport + 1)
    } finally {
      await ctx.close()
    }
  })

  it('pizza toppings render as small circles inside the pizza', async () => {
    const { ctx, page } = await newPage(1280, 900)
    try {
      await openBuilder(page, 'pizza', 'Pepperoni (Large)')
      await selectTab(page, 'Toppings')
      await clickOption(page, 'Pepperoni')
      await page.waitForSelector('.vl-pizza-meat, .vl-pizza-topping, .vl-pizza-veg, .vl-pizza-extra-cheese', { timeout: 10000 })
      const report = await page.evaluate(() => {
        const pizza = document.querySelector('.visual-pizza') as HTMLElement | null
        const pr = pizza ? pizza.getBoundingClientRect() : null
        const nodes = [...document.querySelectorAll('.vl-pizza-meat, .vl-pizza-topping, .vl-pizza-veg, .vl-pizza-extra-cheese')]
        const bad = nodes.filter((n) => {
          const r = (n as HTMLElement).getBoundingClientRect()
          if (r.width > 40 || r.height > 40 || r.width < 8 || r.height < 8) return true
          if (!pr) return false
          return r.right > pr.right + 2 || r.left < pr.left - 2 || r.bottom > pr.bottom + 2 || r.top < pr.top - 2
        })
        return { count: nodes.length, bad: bad.length }
      })
      expect(report.count, 'no pizza topping layers rendered').toBeGreaterThan(0)
      expect(report.bad, 'pizza topping layer is oversized or outside the pizza').toBe(0)
    } finally {
      await ctx.close()
    }
  })

  it('wrap fillings stay inside the wrap', async () => {
    const { ctx, page } = await newPage(1280, 900)
    try {
      await openBuilder(page, 'shawarma', 'Chicken Shawarma')
      await selectTab(page, 'Protein')
      await clickOption(page, 'Chicken')
      await selectTab(page, 'Sauces')
      await clickOption(page, 'Garlic')
      await selectTab(page, 'Vegetables')
      await clickOption(page, 'Lettuce')
      await selectTab(page, 'Extras')
      await clickOption(page, 'Cheese')
      await page.waitForSelector('.vl-wrap', { timeout: 10000 })
      const report = await page.evaluate(() => {
        const wrap = document.querySelector('.visual-wrap') as HTMLElement | null
        const wr = wrap ? wrap.getBoundingClientRect() : null
        const fillings = [...document.querySelectorAll('.vl-wrap')].filter((n) => !n.classList.contains('vl-wrap-open') && !n.classList.contains('vl-wrap-fold'))
        const outside = fillings.filter((n) => {
          const r = (n as HTMLElement).getBoundingClientRect()
          if (!wr) return false
          return r.left < wr.left - 2 || r.right > wr.right + 2 || r.top < wr.top - 2 || r.bottom > wr.bottom + 2
        })
        return { count: fillings.length, outside: outside.length }
      })
      expect(report.count, 'no wrap filling layers rendered').toBeGreaterThanOrEqual(3)
      expect(report.outside, 'a wrap filling rendered outside the wrap').toBe(0)
    } finally {
      await ctx.close()
    }
  })

  it('drink layers render with visible ice', async () => {
    const { ctx, page } = await newPage(1280, 900)
    try {
      await openBuilder(page, 'cafe', 'Coffee')
      await selectTab(page, 'Size')
      // Size required; default none? click Medium
      await clickOption(page, 'Medium')
      await selectTab(page, 'Milk')
      await clickOption(page, 'Oat')
      await selectTab(page, 'Flavour')
      await clickOption(page, 'Vanilla')
      await selectTab(page, 'Fruit')
      await clickOption(page, 'Mango')
      await selectTab(page, 'Ice level')
      await clickOption(page, 'Normal')
      await selectTab(page, 'Garnish')
      await clickOption(page, 'Mint')
      await page.waitForSelector('.vl-liquid', { timeout: 10000 })
      await page.waitForSelector('.glass-ice', { timeout: 10000 })
      const report = await page.evaluate(() => {
        const liquid = document.querySelector('.vl-liquid') as HTMLElement | null
        const ice = document.querySelector('.glass-ice') as HTMLElement | null
        const cubes = document.querySelectorAll('.glass-ice .vl-ice')
        const glass = document.querySelector('.visual-glass') as HTMLElement | null
        const liquidHeight = liquid ? parseFloat(liquid.style.height || '0') : 0
        const iceVisible = !!ice && getComputedStyle(ice).display !== 'none' && (ice as HTMLElement).getClientRects().length > 0
        return { hasLiquid: !!liquid, liquidHeight, iceVisible, cubes: cubes.length, hasGlass: !!glass }
      })
      expect(report.hasLiquid, 'drink liquid layer missing').toBe(true)
      expect(report.liquidHeight, 'drink liquid too short').toBeGreaterThanOrEqual(34)
      expect(report.iceVisible, 'drink ice container not visible').toBe(true)
      expect(report.cubes, 'drink ice cubes missing').toBeGreaterThan(0)
    } finally {
      await ctx.close()
    }
  })

  it('dessert renders a cup base', async () => {
    const { ctx, page } = await newPage(1280, 900)
    try {
      await openBuilder(page, 'cafe', 'Dessert')
      await page.waitForSelector('.vl-cup, .vl-scoopbase', { timeout: 10000 })
      const report = await page.evaluate(() => {
        const base = document.querySelector('.vl-cup, .vl-scoopbase') as HTMLElement | null
        const r = base ? base.getBoundingClientRect() : null
        return { present: !!base, visible: !!base && getComputedStyle(base).display !== 'none' && (base as HTMLElement).getClientRects().length > 0, width: r ? Math.round(r.width) : 0, height: r ? Math.round(r.height) : 0 }
      })
      expect(report.present, 'dessert cup base missing').toBe(true)
      expect(report.visible, 'dessert cup base not visible').toBe(true)
      expect(report.width, 'dessert cup base too narrow').toBeGreaterThan(60)
      expect(report.height, 'dessert cup base too short').toBeGreaterThan(60)
    } finally {
      await ctx.close()
    }
  })

  it('plate items are centred and labels are visible', async () => {
    const { ctx, page } = await newPage(1280, 900)
    try {
      await openBuilder(page, 'chicken', 'Chicken Combo')
      await page.waitForSelector('.vl-plate-item.slot-main', { timeout: 10000 })
      const report = await page.evaluate(() => {
        const wrap = document.querySelector('.visual-plate-wrap') as HTMLElement | null
        const main = document.querySelector('.vl-plate-item.slot-main') as HTMLElement | null
        const wr = wrap ? wrap.getBoundingClientRect() : null
        const mr = main ? main.getBoundingClientRect() : null
        const label = main ? (main.querySelector('span') as HTMLElement | null) : null
        const lr = label ? label.getBoundingClientRect() : null
        const centerXDiff = wr && mr ? Math.abs((wr.left + wr.width / 2) - (mr.left + mr.width / 2)) : 999
        const centerYDiff = wr && mr ? Math.abs((wr.top + wr.height / 2) - (mr.top + mr.height / 2)) : 999
        return {
          hasMain: !!main,
          centerXDiff: Math.round(centerXDiff),
          centerYDiff: Math.round(centerYDiff),
          labelVisible: !!label && getComputedStyle(label).display !== 'none' && !!lr && lr.width > 0 && lr.height > 0,
        }
      })
      expect(report.hasMain, 'plate main item missing').toBe(true)
      expect(report.centerXDiff, 'plate main item off-centre horizontally').toBeLessThan(8)
      expect(report.centerYDiff, 'plate main item off-centre vertically').toBeLessThan(8)
      expect(report.labelVisible, 'plate item label not visible').toBe(true)
    } finally {
      await ctx.close()
    }
  })
})