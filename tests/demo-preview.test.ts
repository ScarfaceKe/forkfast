import { describe, it, expect, beforeAll, afterAll } from 'vitest'

import { runMigrations } from '../src/server/db/migrator'
import { createTestEnv, executionContext, stubAssets, type TestEnv } from './helpers'
import { newId, nowIso } from '../src/server/db/client'
import { generatePreview } from '../src/server/demo/service'
import worker from '../src/worker'

let context: TestEnv
const call = (request: Request, env = { ...context.env, ASSETS: stubAssets }) =>
  worker.fetch(request, env as typeof context.env, executionContext)

beforeAll(async () => {
  context = await createTestEnv()
  await runMigrations(context.env.DB!)
})

afterAll(async () => {
  await context.dispose()
})

async function seedLead(category: string) {
  const db = context.env.DB!
  const leadId = newId()
  const now = nowIso()
  await db.prepare(`INSERT INTO leads (id, business_name, name_key, category, subcategory, description, business_model, offerings, website_status, website_url, website_domain, website_issues, location, town, county, shopping_mall, branch, maps_url, status, qualification, outreach_ready, sources, source_url, verification, physically_visited, contacted, priority, duplicate_of, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, '', '', 'ready_made', '[]', 'none', '', '', '[]', 'CBD', 'Nairobi', '', '', '', '', 'new', 'qualified', 1, '[]', '', 'manual', 0, 0, 50, NULL, 'test', ?, ?)`).bind(leadId, 'Test Biz', 'testbiz', category, now, now).run()
  return leadId
}

describe('demo preview photos and checkout button', () => {
  it('renders burger photos and the checkout button', async () => {
    const db = context.env.DB!
    const leadId = await seedLead('burger')
    const preview = await generatePreview(db, 'admin', leadId)
    const response = await call(new Request(`https://forkfast.example/demo/${preview.id}`))
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).toContain('/images/photos/burger.webp')
    expect(html).toContain('/images/photos/chicken-burger.webp')
    expect(html).toContain('/images/photos/fries.webp')
    expect(html).toContain('/images/photos/soda.webp')
    expect(html).toContain('/images/photos/burger-stack.webp')
    expect(html).toContain('--forest:#104a2f')
    expect(html).toContain('--sun:#f7c32e')
    expect(html).toContain("font-family:'Outfit'")
    expect(html).toContain('Choose your website colour')
    expect((html.match(/class="theme-swatch/g) || []).length).toBe(6)
    expect(html).toContain('IntersectionObserver')
    expect(html).toContain('@keyframes floaty')
    expect(html).toContain('prefers-reduced-motion')
    expect(html).toContain('Do you want this website for your business?')
  })

  it('renders pizza photos and the checkout button', async () => {
    const db = context.env.DB!
    const leadId = await seedLead('pizza')
    const preview = await generatePreview(db, 'admin', leadId)
    const response = await call(new Request(`https://forkfast.example/demo/${preview.id}`))
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).toContain('/images/photos/pizza-margherita.webp')
    expect(html).toContain('/images/photos/pizza-pepperoni.webp')
    expect(html).toContain('/images/photos/pizza-board.webp')
    expect(html).toContain('--forest:#104a2f')
    expect(html).toContain('Choose your website colour')
    expect(html).toContain('Do you want this website for your business?')
  })

  it('changes and saves the colour theme for any category', async () => {
    const db = context.env.DB!
    const leadId = await seedLead('fish')
    const preview = await generatePreview(db, 'admin', leadId)
    expect(preview.theme).toBe('deep-green-gold')
    const res = await call(
      new Request(`https://forkfast.example/api/public/demo/${preview.id}/theme`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ themeKey: 'navy-amber' }),
      }),
    )
    expect(res.status).toBe(200)
    const row = await db.prepare('SELECT theme FROM demo_previews WHERE id = ?').bind(preview.id).first<{ theme: string }>()
    expect(row?.theme).toBe('navy-amber')
    const page = await call(new Request(`https://forkfast.example/demo/${preview.id}`))
    const html = await page.text()
    expect(html).toContain('--forest:#1e3a5f')
    expect(html).toContain('--sun:#f59e0b')
    expect(html).toContain('class="theme-swatch active" data-theme="navy-amber"')
    const bad = await call(
      new Request(`https://forkfast.example/api/public/demo/${preview.id}/theme`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ themeKey: 'not-a-theme' }),
      }),
    )
    expect(bad.status).toBe(422)
  })

  it('maps mixed-menu product names to photos without keyword matching', async () => {
    const db = context.env.DB!
    const leadId = await seedLead('restaurant')
    const preview = await generatePreview(db, 'admin', leadId, {
      content: {
        products: [
          { name: 'Fish', description: 'Fresh fish.', price: null, image: null },
          { name: 'Burger', description: 'Beef burger.', price: null, image: null },
          { name: 'Pizza', description: 'Cheese pizza.', price: null, image: null },
          { name: 'Shawarma', description: 'Chicken shawarma.', price: null, image: null },
          { name: 'Cake', description: 'Chocolate cake.', price: null, image: null },
        ],
      },
    })
    const response = await call(new Request(`https://forkfast.example/demo/${preview.id}`))
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).toContain('/images/photos/fish-fried-tilapia.webp')
    expect(html).toContain('/images/photos/burger.webp')
    expect(html).toContain('/images/photos/pizza-pepperoni.webp')
    expect(html).toContain('/images/photos/chicken-shawarma.webp')
    expect(html).toContain('/images/photos/cake.webp')
    expect(html).toContain('Do you want this website for your business?')
  })
})
