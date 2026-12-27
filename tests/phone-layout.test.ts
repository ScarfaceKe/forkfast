import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import http from 'node:http'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'

import chromium from '@sparticuz/chromium'
import { inflate } from '@sparticuz/chromium'
import { chromium as playwrightChromium, type Browser } from 'playwright-core'

import { runMigrations } from '../src/server/db/migrator'
import { createTestEnv, executionContext, stubAssets, type TestEnv } from './helpers'
import { newId, nowIso } from '../src/server/db/client'
import { generatePreview, approvePreview } from '../src/server/demo/service'
import { startCheckout, simulatePayment } from '../src/server/purchase/service'
import * as purchaseRepo from '../src/server/purchase/repository'
import * as customerRepo from '../src/server/customers/repository'
import { runQualityCheck } from '../src/server/customers/service'
import { renderDemoGalleryPage, type DemoGalleryItem } from '../src/server/demo/gallery'
import { DEMO_CATEGORIES } from '../src/shared/demo'
import worker from '../src/worker'

// Automated phone-width layout checks for every category preview, the gallery
// and a purchased live site page, in a real headless Chromium. The suite fails
// when a page scrolls sideways, when a button or form field is clipped, or when
// a heading is hidden under the sticky header after an anchor jump or scroll.

const PHONES = [
  { name: 'iPhone 14 (390px)', width: 390, height: 844 },
  { name: 'small Android (320px)', width: 320, height: 640 },
]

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

interface ServedPage {
  id: string
  category: string
  businessName: string
}

let context: TestEnv
let server: http.Server
let baseUrl = ''
let browser: Browser
let previews: ServedPage[] = []
let galleryHtml = ''
const previewHtml = new Map<string, string>()
let liveSubdomain = ''
let liveHtml = ''

async function renderAllPreviews() {
  const db = context.env.DB!
  const env = { ...context.env, ASSETS: stubAssets } as typeof context.env
  const items: DemoGalleryItem[] = []
  let phoneSuffix = 80
  for (const category of DEMO_CATEGORIES) {
    const businessName = SAMPLES[category.key] ?? category.label
    const leadId = newId()
    const now = nowIso()
    await db.prepare(`INSERT INTO leads (id, business_name, name_key, category, subcategory, description, business_model, offerings, website_status, website_url, website_domain, website_issues, location, town, county, shopping_mall, branch, maps_url, status, qualification, outreach_ready, sources, source_url, verification, physically_visited, contacted, priority, duplicate_of, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, '', '', 'ready_made', '[]', 'none', '', '', '[]', 'CBD', 'Nairobi', '', '', '', '', 'new', 'qualified', 1, '[]', '', 'manual', 0, 0, 50, NULL, 'test', ?, ?)`)
      .bind(leadId, businessName, businessName.toLowerCase().replace(/[^a-z0-9]+/g, ''), category.key, now, now)
      .run()
    const preview = await generatePreview(db, 'admin', leadId, {
      content: { contactPhone: `+2547123456${String(phoneSuffix++).padStart(2, '0')}` },
    })
    const response = await worker.fetch(new Request(`https://forkfast.example/demo/${preview.id}`), env, executionContext)
    expect(response.status).toBe(200)
    previewHtml.set(preview.id, await response.text())
    previews.push({ id: preview.id, category: category.key, businessName })

    let menu: string[] = []
    try {
      const content = JSON.parse(preview.content) as { products?: Array<{ name?: string }> }
      menu = (content.products ?? []).map((p) => String(p.name ?? '')).filter(Boolean)
    } catch {}
    items.push({
      category: category.key,
      label: category.label,
      sampleName: businessName,
      previewUrl: `/demo/${preview.id}`,
      menu,
    })
  }
  galleryHtml = renderDemoGalleryPage(items)

  // Create a purchased and launched website so the live page is checked too.
  const livePreviewId = previews[0].id
  await approvePreview(db, 'admin', livePreviewId)
  await purchaseRepo.updatePricing(db, { standardPriceMinor: 500000, setupFeeMinor: 500000, active: true, paymentMethods: ['mpesa'] }, 'admin')
  const checkout = await startCheckout(context.env, db, livePreviewId, {
    customerName: 'Jane Buyer',
    customerPhone: '254712345678',
    customerEmail: 'jane-phone-check@example.com',
    themeKey: 'navy-amber',
  })
  await simulatePayment(db, checkout.purchaseId)
  const website = await customerRepo.findWebsiteByPurchase(db, checkout.purchaseId)
  if (!website) throw new Error('Website was not created.')
  if (!website.subdomain) throw new Error('Website subdomain was not created.')
  await customerRepo.getOrCreateOnboarding(db, website.id, website.customerId)
  await customerRepo.updateOnboarding(db, website.id, {
    businessName: 'Live Burger Place',
    businessDescription: 'Juicy burgers cooked fresh in Nairobi.',
    productsJson: JSON.stringify([{ name: 'Classic Beef Burger', description: 'Beef patty and cheese.', price: null }]),
    productPricesJson: JSON.stringify({ 'Classic Beef Burger': 850 }),
    phone: '254712345678',
    location: 'Nairobi CBD',
    deliveryArrangements: 'Delivery available around town.',
  })
  await runQualityCheck(db, website.id)
  const url = `https://${website.subdomain}.forkfast.app`
  await customerRepo.updateWebsite(db, website.id, { productionUrl: url, baseUrl: url, status: 'live' })
  await customerRepo.updateWebsiteStatus(db, website.id, 'live', 'Launched for phone layout test', 'admin')
  const liveResponse = await worker.fetch(new Request(`https://forkfast.example/site/${website.subdomain}`), env, executionContext)
  expect(liveResponse.status).toBe(200)
  liveSubdomain = website.subdomain
  liveHtml = await liveResponse.text()
  expect(liveHtml).toContain('data-live-site="true"')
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
      if (pathname === '/' || pathname === '/gallery') return send(200, 'text/html; charset=utf-8', galleryHtml)
      if (pathname.startsWith('/demo/')) {
        const html = previewHtml.get(pathname.slice('/demo/'.length))
        return html ? send(200, 'text/html; charset=utf-8', html) : send(404, 'text/plain; charset=utf-8', 'Not found')
      }
      if (pathname === `/site/${liveSubdomain}`) {
        return send(200, 'text/html; charset=utf-8', liveHtml)
      }
      if (pathname === '/api/public/pricing') {
        return send(200, 'application/json', JSON.stringify({
          ok: true,
          data: { pricing: { standardPriceMinor: 500000, setupFeeMinor: 500000, maintenanceMonthlyMinor: 500000, currency: 'KES', active: true } },
        }))
      }
      if (pathname.startsWith('/api/public/demo/')) {
        if (pathname.endsWith('/checkout')) {
          return send(503, 'application/json', JSON.stringify({ ok: false, error: { message: 'Checkout is disabled in the layout test.' } }))
        }
        return send(200, 'application/json', JSON.stringify({ ok: true }))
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
  // @sparticuz/chromium only unpacks its NSS libraries on Amazon Linux, so unpack them here.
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

beforeAll(async () => {
  context = await createTestEnv({ MPESA_TEST_MODE: 'true' } as any)
  await runMigrations(context.env.DB!)
  await renderAllPreviews()
  server = await startServer()
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Test server did not start.')
  baseUrl = `http://127.0.0.1:${address.port}`
  browser = await launchBrowser()
})

afterAll(async () => {
  await browser?.close().catch(() => undefined)
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()))
  await context?.dispose()
})

async function newPhonePage(width: number, height: number) {
  const pageContext = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
  })
  await pageContext.route('**/*', (route) => {
    const url = route.request().url()
    if (url.startsWith(baseUrl) || url.startsWith('data:')) return route.continue()
    return route.abort()
  })
  return { pageContext, page: await pageContext.newPage() }
}

function describeOffender(el: { tag: string; cls: string; left: number; right: number; text: string }) {
  const name = el.cls ? `${el.tag}.${el.cls}` : el.tag
  return `${name} "${el.text}" (left ${el.left}, right ${el.right})`
}

describe('phone-width layout checks', () => {
  it.each(PHONES)('every demo preview page fits $name without overflow, clipped controls or hidden headings', async ({ width, height }) => {
    const { pageContext, page } = await newPhonePage(width, height)
    try {
      for (const preview of previews) {
        await page.goto(`${baseUrl}/demo/${preview.id}`, { waitUntil: 'load' })
        await page.waitForSelector('.topbar')

        const layout = await page.evaluate(() => {
          const cw = document.documentElement.clientWidth
          const scrollWidth = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth)
          const isVisible = (el: Element) => {
            const style = getComputedStyle(el)
            const rect = el.getBoundingClientRect()
            return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0
          }
          const label = (el: Element) => ({
            tag: el.tagName.toLowerCase(),
            cls: String(el.className || '').slice(0, 40),
            text: String(el.textContent || '').trim().slice(0, 36),
          })
          const offenders: Array<ReturnType<typeof label> & { left: number; right: number }> = []
          for (const el of document.querySelectorAll('body *')) {
            if (!isVisible(el)) continue
            const rect = el.getBoundingClientRect()
            if (rect.right > cw + 0.5 || rect.left < -0.5) {
              offenders.push({ ...label(el), left: Math.round(rect.left), right: Math.round(rect.right) })
            }
          }
          const clippedControls: Array<ReturnType<typeof label> & { reason: string }> = []
          for (const el of document.querySelectorAll('button, a.btn-sun, input')) {
            if (!isVisible(el)) continue
            const rect = el.getBoundingClientRect()
            const reasons: string[] = []
            if (rect.left < -0.5 || rect.right > cw + 0.5) reasons.push('outside screen width')
            if (el instanceof HTMLElement) {
              if (el.scrollHeight > el.clientHeight + 1) reasons.push(`text clipped vertically (${el.scrollHeight} > ${el.clientHeight})`)
              if (el.tagName !== 'INPUT' && el.scrollWidth > el.clientWidth + 1) reasons.push(`text clipped horizontally (${el.scrollWidth} > ${el.clientWidth})`)
            }
            const style = getComputedStyle(el)
            if (style.fontSize && el instanceof HTMLInputElement && parseFloat(style.fontSize) < 16) {
              reasons.push(`input font is ${style.fontSize}, which zooms iPhone Safari`)
            }
            if (reasons.length) clippedControls.push({ ...label(el), reason: reasons.join('; ') })
          }
          return { cw, scrollWidth, offenders, clippedControls }
        })

        const info = `${preview.category} preview at ${width}px`
        expect(layout.scrollWidth, `${info} scrolls sideways (${layout.scrollWidth} > ${layout.cw})`).toBeLessThanOrEqual(layout.cw)
        expect(layout.offenders.map(describeOffender), `${info} has elements outside the screen`).toEqual([])
        expect(layout.clippedControls.map((c) => `${c.tag} "${c.text}": ${c.reason}`), `${info} has clipped controls`).toEqual([])

        // Tapping "See the menu" must show the menu heading below the sticky header.
        await page.locator('a.btn-sun[href="#menu"]').first().click()
        await page.waitForTimeout(120)
        const anchorCheck = await page.evaluate(() => {
          const bar = document.querySelector('.topbar')!.getBoundingClientRect()
          const heading = document.querySelector('#menu .section-head h2')!.getBoundingClientRect()
          return {
            barTop: Math.round(bar.top),
            barBottom: Math.round(bar.bottom),
            headingTop: Math.round(heading.top),
            viewport: window.innerHeight,
            clear: heading.top >= bar.bottom - 1 && heading.top < window.innerHeight,
          }
        })
        expect(anchorCheck.barTop, `${info} sticky header moved off the top`).toBeLessThanOrEqual(1)
        expect(anchorCheck.clear, `${info} menu heading hidden under sticky header after "See the menu" (heading ${anchorCheck.headingTop}, header bottom ${anchorCheck.barBottom})`).toBe(true)

        // Each section also keeps its heading clear when scrolled to directly.
        const sections = [
          { id: 'menu', heading: '.section-head h2' },
          { id: 'about', heading: '.about-copy h2' },
          { id: 'theme', heading: '.theme-copy h2' },
          { id: 'purchase', heading: '.purchase-copy h2' },
        ]
        for (const section of sections) {
          await page.evaluate((id) => {
            const target = document.querySelector(id)
            if (target) target.scrollIntoView()
          }, `#${section.id}`)
          await page.waitForTimeout(40)
          const check = await page.evaluate(({ id, heading }) => {
            const bar = document.querySelector('.topbar')!.getBoundingClientRect()
            const h = document.querySelector(`${id} ${heading}`)!.getBoundingClientRect()
            return { barBottom: Math.round(bar.bottom), top: Math.round(h.top), viewport: window.innerHeight, clear: h.top >= bar.bottom - 1 && h.top < window.innerHeight }
          }, { id: `#${section.id}`, heading: section.heading })
          expect(check.clear, `${info} ${section.id} heading hidden under sticky header (heading ${check.top}, header bottom ${check.barBottom})`).toBe(true)
        }
      }
    } finally {
      await pageContext.close()
    }
  })

  it.each(PHONES)('the purchased live site page fits $name without overflow, clipped controls or hidden headings', async ({ width, height }) => {
    const { pageContext, page } = await newPhonePage(width, height)
    try {
      const response = await page.goto(`${baseUrl}/site/${liveSubdomain}`, { waitUntil: 'load' })
      expect(response?.status()).toBe(200)
      await page.waitForSelector('.topbar')

      const layout = await page.evaluate(() => {
        const cw = document.documentElement.clientWidth
        const scrollWidth = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth)
        const isVisible = (el: Element) => {
          const style = getComputedStyle(el)
          const rect = el.getBoundingClientRect()
          return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0
        }
        const label = (el: Element) => ({
          tag: el.tagName.toLowerCase(),
          cls: String(el.className || '').slice(0, 40),
          text: String(el.textContent || '').trim().slice(0, 36),
        })
        const offenders: Array<ReturnType<typeof label> & { left: number; right: number }> = []
        for (const el of document.querySelectorAll('body *')) {
          if (!isVisible(el)) continue
          const rect = el.getBoundingClientRect()
          if (rect.right > cw + 0.5 || rect.left < -0.5) {
            offenders.push({ ...label(el), left: Math.round(rect.left), right: Math.round(rect.right) })
          }
        }
        const clippedControls: Array<ReturnType<typeof label> & { reason: string }> = []
        for (const el of document.querySelectorAll('button, a, input')) {
          if (!isVisible(el)) continue
          const rect = el.getBoundingClientRect()
          const reasons: string[] = []
          if (rect.left < -0.5 || rect.right > cw + 0.5) reasons.push('outside screen width')
          if (el instanceof HTMLElement) {
            if (el.tagName !== 'INPUT' && el.scrollHeight > el.clientHeight + 1) reasons.push(`text clipped vertically (${el.scrollHeight} > ${el.clientHeight})`)
            if (el.tagName !== 'INPUT' && el.scrollWidth > el.clientWidth + 1) reasons.push(`text clipped horizontally (${el.scrollWidth} > ${el.clientWidth})`)
          }
          const style = getComputedStyle(el)
          if (el instanceof HTMLInputElement && style.fontSize && parseFloat(style.fontSize) < 16) {
            reasons.push(`input font is ${style.fontSize}, which zooms iPhone Safari`)
          }
          if (reasons.length) clippedControls.push({ ...label(el), reason: reasons.join('; ') })
        }
        return { cw, scrollWidth, offenders, clippedControls }
      })

      const info = `live site at ${width}px`
      expect(layout.scrollWidth, `${info} scrolls sideways (${layout.scrollWidth} > ${layout.cw})`).toBeLessThanOrEqual(layout.cw)
      expect(layout.offenders.map(describeOffender), `${info} has elements outside the screen`).toEqual([])
      expect(layout.clippedControls.map((c) => `${c.tag} "${c.text}": ${c.reason}`), `${info} has clipped controls`).toEqual([])

      // Tapping "See the menu" must show the menu heading below the sticky header.
      await page.locator('a.btn-sun[href="#menu"]').first().click()
      await page.waitForTimeout(120)
      const anchorCheck = await page.evaluate(() => {
        const bar = document.querySelector('.topbar')!.getBoundingClientRect()
        const heading = document.querySelector('#menu .section-head h2')!.getBoundingClientRect()
        return {
          barTop: Math.round(bar.top),
          barBottom: Math.round(bar.bottom),
          headingTop: Math.round(heading.top),
          viewport: window.innerHeight,
          clear: heading.top >= bar.bottom - 1 && heading.top < window.innerHeight,
        }
      })
      expect(anchorCheck.barTop, `${info} sticky header moved off the top`).toBeLessThanOrEqual(1)
      expect(anchorCheck.clear, `${info} menu heading hidden under sticky header after "See the menu" (heading ${anchorCheck.headingTop}, header bottom ${anchorCheck.barBottom})`).toBe(true)

      // Each live section keeps its heading clear when scrolled to directly.
      const sections = [
        { id: 'menu', heading: '.section-head h2' },
        { id: 'about', heading: '.about-copy h2' },
      ]
      for (const section of sections) {
        await page.evaluate((id) => {
          const target = document.querySelector(id)
          if (target) target.scrollIntoView()
        }, `#${section.id}`)
        await page.waitForTimeout(40)
        const check = await page.evaluate(({ id, heading }) => {
          const bar = document.querySelector('.topbar')!.getBoundingClientRect()
          const h = document.querySelector(`${id} ${heading}`)!.getBoundingClientRect()
          return { barBottom: Math.round(bar.bottom), top: Math.round(h.top), viewport: window.innerHeight, clear: h.top >= bar.bottom - 1 && h.top < window.innerHeight }
        }, { id: `#${section.id}`, heading: section.heading })
        expect(check.clear, `${info} ${section.id} heading hidden under sticky header (heading ${check.top}, header bottom ${check.barBottom})`).toBe(true)
      }
    } finally {
      await pageContext.close()
    }
  })

  it.each(PHONES)('the gallery page fits $name without sideways overflow or clipped links', async ({ name, width, height }) => {
    const { pageContext, page } = await newPhonePage(width, height)
    try {
      await page.goto(`${baseUrl}/gallery`, { waitUntil: 'load' })
      await page.waitForSelector('.card')
      const report = await page.evaluate(() => {
        const cw = document.documentElement.clientWidth
        const scrollWidth = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth)
        const isVisible = (el: Element) => {
          const style = getComputedStyle(el)
          const rect = el.getBoundingClientRect()
          return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0
        }
        const offenders: string[] = []
        for (const el of document.querySelectorAll('body *')) {
          if (!isVisible(el)) continue
          const rect = el.getBoundingClientRect()
          if (rect.right > cw + 0.5 || rect.left < -0.5) {
            const cls = String(el.className || '').slice(0, 30)
            offenders.push(`${el.tagName.toLowerCase()}${cls ? '.' + cls : ''} (left ${Math.round(rect.left)}, right ${Math.round(rect.right)})`)
          }
        }
        const clippedLinks: string[] = []
        for (const link of document.querySelectorAll('.frame-bar a')) {
          const rect = link.getBoundingClientRect()
          const card = link.closest('.card')!.getBoundingClientRect()
          if (rect.left < card.left - 0.5 || rect.right > card.right + 0.5 || rect.left < -0.5 || rect.right > cw + 0.5) {
            clippedLinks.push(`"${link.textContent?.trim()}" (left ${Math.round(rect.left)}, right ${Math.round(rect.right)}, card right ${Math.round(card.right)})`)
          }
        }
        const cards = [...document.querySelectorAll('.card')]
        const frames = [...document.querySelectorAll('iframe')]
        const framesOutside = frames.filter((frame) => {
          const rect = frame.getBoundingClientRect()
          return rect.left < -0.5 || rect.right > cw + 0.5 || rect.width < 100
        }).length
        return { cw, scrollWidth, offenders, clippedLinks, cardCount: cards.length, frameCount: frames.length, framesOutside }
      })

      const info = `gallery at ${width}px (${name})`
      expect(report.scrollWidth, `${info} scrolls sideways (${report.scrollWidth} > ${report.cw})`).toBeLessThanOrEqual(report.cw)
      expect(report.offenders, `${info} has elements outside the screen`).toEqual([])
      expect(report.clippedLinks, `${info} has clipped preview links`).toEqual([])
      expect(report.cardCount, `${info} should show every category card`).toBe(DEMO_CATEGORIES.length)
      expect(report.frameCount, `${info} should show every preview frame`).toBe(DEMO_CATEGORIES.length)
      expect(report.framesOutside, `${info} has preview frames outside the screen`).toBe(0)
    } finally {
      await pageContext.close()
    }
  })
})
