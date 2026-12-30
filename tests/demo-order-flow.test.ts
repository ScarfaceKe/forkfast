import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import http from 'node:http'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'

import chromium, { inflate } from '@sparticuz/chromium'
import { chromium as playwrightChromium, type Browser } from 'playwright-core'

import { runMigrations } from '../src/server/db/migrator'
import { createTestEnv, executionContext, type TestEnv } from './helpers'
import { newId, nowIso } from '../src/server/db/client'
import { generatePreview } from '../src/server/demo/service'
import { DEMO_CATEGORIES } from '../src/shared/demo'
import worker from '../src/worker'

// Real browser check of the demo ordering flow for every category preview:
// add two items, remove one, change quantity and complete a test checkout.

interface PreviewRef {
  id: string
  category: string
}

let context: TestEnv
let server: http.Server
let baseUrl = ''
let browser: Browser
const previews: PreviewRef[] = []

function launchBrowser(): Promise<Browser> {
  const require = createRequire(import.meta.url)
  const mainPath = require.resolve('@sparticuz/chromium')
  const binDir = path.join(path.dirname(mainPath), '..', 'bin')
  return (async () => {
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
  })()
}

async function seedPreviews() {
  const db = context.env.DB!
  for (const category of DEMO_CATEGORIES) {
    const leadId = newId()
    const now = nowIso()
    const name = `${category.label} Demo`
    await db.prepare(`INSERT INTO leads (id, business_name, name_key, category, subcategory, description, business_model, offerings, website_status, website_url, website_domain, website_issues, location, town, county, shopping_mall, branch, maps_url, status, qualification, outreach_ready, sources, source_url, verification, physically_visited, contacted, priority, duplicate_of, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, '', '', 'ready_made', '[]', 'none', '', '', '[]', 'CBD', 'Nairobi', '', '', '', '', 'new', 'qualified', 1, '[]', '', 'manual', 0, 0, 50, NULL, 'test', ?, ?)`)
      .bind(leadId, name, name.toLowerCase().replace(/[^a-z0-9]+/g, ''), category.key, now, now)
      .run()
    const preview = await generatePreview(db, 'admin', leadId)
    previews.push({ id: preview.id, category: category.key })
  }
}

function startServer(): Promise<http.Server> {
  const env = { ...context.env } as typeof context.env
  const s = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', baseUrl || 'http://127.0.0.1')
    try {
      if (url.pathname.startsWith('/images/photos/')) {
        const file = path.resolve('public/images/photos', path.basename(url.pathname))
        const body = await readFile(file)
        const ext = path.extname(file).toLowerCase()
        const type = ext === '.webp' ? 'image/webp' : ext === '.png' ? 'image/png' : 'image/jpeg'
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' })
        res.end(body)
        return
      }
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      const headers = new Headers()
      for (const [key, value] of Object.entries(req.headers)) {
        if (value == null || ['host', 'connection', 'content-length'].includes(key)) continue
        if (Array.isArray(value)) headers.set(key, value.join(', '))
        else headers.set(key, value)
      }
      const method = req.method ?? 'GET'
      const body = method === 'GET' || method === 'HEAD' ? undefined : Buffer.concat(chunks)
      const request = new Request(url.toString(), { method, headers, body })
      const response = await worker.fetch(request, env, executionContext)
      res.writeHead(response.status, Object.fromEntries(response.headers.entries()))
      res.end(Buffer.from(await response.arrayBuffer()))
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'text/plain' })
      res.end(error instanceof Error ? error.message : 'Server error')
    }
  })
  return new Promise((resolve) => s.listen(0, '127.0.0.1', () => resolve(s)))
}

beforeAll(async () => {
  context = await createTestEnv()
  await runMigrations(context.env.DB!)
  await seedPreviews()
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

describe('demo cart and test checkout', () => {
  it('adds, removes, changes quantity and places a test order on every demo', async () => {
    const pageContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      reducedMotion: 'reduce',
    })
    const page = await pageContext.newPage()
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !msg.text().includes('Failed to load resource')) errors.push(msg.text()) })
    await pageContext.route('**/*', (route) => {
      const url = route.request().url()
      if (url.startsWith(baseUrl) || url.startsWith('data:')) return route.continue()
      return route.abort()
    })
    try {
      for (const preview of previews) {
        errors.length = 0
        await page.goto(`${baseUrl}/demo/${preview.id}`, { waitUntil: 'load' })
        await page.waitForSelector('#orderApp .dish')

        // The prompt adds two items to the cart.
        await page.click('#tryTwoBtn')
        await page.waitForSelector('#orderCart .order-row-label')
        expect(await page.locator('#orderCart .order-row-label').count(), preview.category).toBe(2)
        expect(await page.locator('#cartBar').isVisible(), preview.category).toBe(true)
        expect(await page.locator('#cartBar').textContent(), preview.category).toContain('2 items')

        // Remove one item, then raise the quantity of the remaining item.
        await page.locator('#orderCart .order-remove').first().click()
        expect(await page.locator('#orderCart .order-row-label').count(), preview.category).toBe(1)
        await page.locator('#orderCart .order-qty[aria-label^="Increase"]').click()
        expect(await page.locator('#orderCart .order-row-label').first().textContent(), preview.category).toContain('x 2')
        expect(await page.locator('#cartBar').textContent(), preview.category).toContain('1 item')

        // Fill the checkout form and place a test order.
        await page.fill('#orderApp .order-form input[autocomplete="name"]', 'Test Customer')
        await page.fill('#orderApp .order-form input[type="tel"]', '0712345678')
        await page.fill('#orderApp .order-form input[placeholder="House, street and area"]', 'Westlands, Nairobi')
        await page.locator('#orderApp .order-form .btn-sun').click()
        await page.waitForSelector('.order-confirm', { timeout: 10000 })
        const confirm = await page.locator('.order-confirm').textContent()
        expect(confirm, preview.category).toContain('Order confirmed!')
        expect(confirm, preview.category).toContain('Demo M-Pesa receipt: DEMO-')
        expect(confirm, preview.category).toContain('Total paid')
        expect(confirm, preview.category).toContain('No money was taken')
        expect(await page.locator('#orderCart .order-row-label').count(), preview.category).toBe(0)
        expect(await page.locator('#cartBar').isVisible(), preview.category).toBe(false)

        // The customer can start another order.
        await page.locator('.order-confirm .btn-sun').click()
        expect(await page.locator('#orderCart').textContent(), preview.category).toContain('Your cart is empty')
        expect(errors, preview.category).toEqual([])
      }
    } finally {
      await pageContext.close()
    }
  }, 180_000)
})
