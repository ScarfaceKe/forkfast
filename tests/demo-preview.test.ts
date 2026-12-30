import { describe, it, expect, beforeAll, afterAll } from 'vitest'

import { runMigrations } from '../src/server/db/migrator'
import { createTestEnv, executionContext, stubAssets, type TestEnv } from './helpers'
import { newId, nowIso } from '../src/server/db/client'
import { generatePreview } from '../src/server/demo/service'
import { DEMO_CATEGORIES, demoMenuItems } from '../src/shared/demo'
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
    expect((html.match(/class="theme-swatch/g) || []).length).toBe(11)
    expect(html).toContain('IntersectionObserver')
    expect(html).toContain('@keyframes floaty')
    expect(html).toContain('prefers-reduced-motion')
    expect(html).toContain('Do you want this website for your business?')
  })

  it('supports iPhone, Android, tablet, desktop and large screens', async () => {
    const db = context.env.DB!
    const leadId = await seedLead('burger')
    const preview = await generatePreview(db, 'admin', leadId)
    const response = await call(new Request(`https://forkfast.example/demo/${preview.id}`))
    const html = await response.text()
    // iPhone and Android basics: notch safe areas, no font auto-scaling, no tap delay.
    expect(html).toContain('viewport-fit=cover')
    expect(html).toContain('-webkit-text-size-adjust:100%')
    expect(html).toContain('touch-action:manipulation')
    expect(html).toContain('env(safe-area-inset-left)')
    expect(html).toContain('env(safe-area-inset-top)')
    expect(html).toContain('-webkit-sticky')
    // Inputs use 16px so iPhone Safari does not zoom the page when typing.
    expect(html).toContain('font-size:16px;-webkit-appearance:none')
    expect(html).toContain('id="custPhone" type="tel" inputmode="tel" autocomplete="tel"')
    expect(html).toContain('id="custEmail" type="email" inputmode="email" autocomplete="email"')
    // Theme colours use plain hex values, so older iPhone and Android browsers work.
    expect(html).toMatch(/--forest-2:#[0-9a-f]{6}/)
    expect(html).toMatch(/--lime-soft:#[0-9a-f]{6}/)
    expect(html).not.toContain('color-mix(in srgb,var(--forest)')
    // Phone, landscape phone, tablet, desktop and iMac breakpoints.
    expect(html).toContain('max-width:800px')
    expect(html).toContain('max-width:360px')
    expect(html).toContain('orientation:landscape')
    expect(html).toContain('min-width:1600px')
    expect(html).toContain('max-width:1320px')
    // Fluid headings use valid clamp() math so they scale on phones and large screens.
    expect(html).toContain('clamp(2.4rem,1.4rem + 4vw,4.6rem)')
    expect(html).toContain('clamp(1.9rem,1.2rem + 1.8vw,2.6rem)')
    expect(html).toContain('clamp(1.9rem,1.3rem + 2vw,2.9rem)')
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
    expect(html).toContain('--forest:#8b1a1a')
    expect(html).toContain('--sun:#d4a017')
    expect(html).toContain('Choose your website colour')
    expect(html).toContain('Do you want this website for your business?')
  })

  it('changes and saves the colour theme for any category', async () => {
    const db = context.env.DB!
    const leadId = await seedLead('fish')
    const preview = await generatePreview(db, 'admin', leadId)
    expect(preview.theme).toBe('deep-teal-citrus')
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

  it('gives each category its own colour theme and gives the cake studio nice cake photos', async () => {
    const db = context.env.DB!
    const expected: Record<string, string> = {
      burger: 'deep-green-gold',
      pizza: 'deep-red-gold',
      chicken: 'burnt-orange-honey',
      shawarma: 'plum-saffron',
      'nyama-choma': 'charcoal-flame',
      fish: 'deep-teal-citrus',
      restaurant: 'navy-amber',
      bakery: 'chocolate-sand',
      'cake-studio': 'rose-gold',
      pastry: 'berry-vanilla',
      cafe: 'mocha-peach',
    }
    for (const [category, theme] of Object.entries(expected)) {
      const leadId = await seedLead(category)
      const preview = await generatePreview(db, 'admin', leadId)
      expect(preview.theme, category).toBe(theme)
    }
    const cakeLead = await seedLead('cake-studio')
    const cake = await generatePreview(db, 'admin', cakeLead)
    const cakeHtml = await (await call(new Request(`https://forkfast.example/demo/${cake.id}`))).text()
    expect(cakeHtml).toContain('--forest:#8f2d56')
    expect(cakeHtml).toContain('--sun:#f3cf8e')
    expect(cakeHtml).toContain('/images/photos/birthday-cake.webp')
    expect(cakeHtml).toContain('/images/photos/wedding-cake.webp')
    expect(cakeHtml).toContain('/images/photos/chocolate-cake.webp')
    expect(cakeHtml).toContain('/images/photos/red-velvet-cake.webp')
    expect(cakeHtml).toContain('/images/photos/vanilla-cake.webp')
    expect(cakeHtml).toContain('/images/photos/cupcakes-box.webp')
    expect(cakeHtml).toContain('/images/photos/cake.webp')
    expect(cakeHtml).toContain('/images/photos/cake-pops.webp')
  })

  it('shows a contact section with a WhatsApp button to the business phone', async () => {
    const db = context.env.DB!
    const leadId = await seedLead('restaurant')
    const preview = await generatePreview(db, 'admin', leadId, {
      content: { businessName: 'Mama Asha Kitchen', contactPhone: '+254712345678', location: 'Nakuru' },
    })
    const html = await (await call(new Request(`https://forkfast.example/demo/${preview.id}`))).text()
    expect(html).toContain('id="contact"')
    expect(html).toContain('<h2>Contact us</h2>')
    expect(html).toContain('Chat on WhatsApp')
    expect(html).toContain('https://wa.me/254712345678?text=')
    expect(html).toContain(encodeURIComponent('Hello Mama Asha Kitchen, I would like to ask about your menu and place an order.'))
    expect(html).toContain('+254712345678 · Nakuru')
    // A demo preview with no business phone still has a working WhatsApp button.
    const leadId2 = await seedLead('pizza')
    const fallback = await generatePreview(db, 'admin', leadId2)
    const fallbackHtml = await (await call(new Request(`https://forkfast.example/demo/${fallback.id}`))).text()
    expect(fallbackHtml).toContain('id="contact"')
    expect(fallbackHtml).toContain('https://wa.me/254740413458?text=')
  })

  it('gives every shawarma menu item its own matching photo, including mixed shawarma and soda', async () => {
    const db = context.env.DB!
    const leadId = await seedLead('shawarma')
    const preview = await generatePreview(db, 'admin', leadId)
    const html = await (await call(new Request(`https://forkfast.example/demo/${preview.id}`))).text()
    expect(html).toContain('/images/photos/chicken-shawarma.webp')
    expect(html).toContain('/images/photos/beef-shawarma.webp')
    expect(html).toContain('/images/photos/mixed-shawarma.webp')
    expect(html).toContain('/images/photos/shawarma-platter.webp')
    expect(html).toContain('/images/photos/soda.webp')
    expect(html).toContain('Mixed Shawarma')
    expect(html).toContain('Shawarma Platter')
    expect(html).toContain('Soda')
  })

  it('lets every demo category add items, remove items and place a test order', async () => {
    const db = context.env.DB!
    for (const category of DEMO_CATEGORIES) {
      const leadId = await seedLead(category.key)
      const preview = await generatePreview(db, 'admin', leadId)
      const html = await (await call(new Request(`https://forkfast.example/demo/${preview.id}`))).text()
      expect(html, category.key).toContain('id="orderApp"')
      expect(html, category.key).toContain('Try the real experience')
      expect(html, category.key).toContain('Add 2 items to cart')
      expect(html, category.key).toContain('Place test order and pay')
      expect(html, category.key).toContain('id="tryTwoBtn"')
      expect(html, category.key).toContain("id:'cartBar'")
      expect(html, category.key).toContain('var isDemo=true')
      expect(html, category.key).toContain('removeFromCart')
      expect(html, category.key).toContain('Demo M-Pesa receipt')
      expect(html, category.key).not.toContain('Ordering and payments are disabled')
      expect(html, category.key).toContain('"id":"demo-1"')

      const content = JSON.parse(preview.content) as { products?: unknown }
      const menu = demoMenuItems(category.key, content.products)
      expect(menu.length, category.key).toBeGreaterThan(1)
      const items = [
        { menuItemId: menu[0].id, quantity: 2, variants: [], extras: [] },
        { menuItemId: menu[1].id, quantity: 1, variants: [], extras: [] },
      ]
      const response = await call(
        new Request(`https://forkfast.example/api/public/demo/${preview.id}/orders`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ customerName: 'Test Customer', customerPhone: '0712345678', fulfilment: 'collection', items }),
        }),
      )
      expect(response.status, category.key).toBe(201)
      const body = await response.json() as any
      expect(body.ok, category.key).toBe(true)
      expect(body.data.demo).toBe(true)
      expect(body.data.order.orderNumber).toMatch(/^DEMO-/)
      expect(body.data.order.subtotalMinor).toBe(menu[0].priceMinor * 2 + menu[1].priceMinor)
      expect(body.data.order.deliveryFeeMinor).toBe(0)
      expect(body.data.order.totalMinor).toBe(body.data.order.subtotalMinor)
      expect(body.data.order.items).toHaveLength(2)
      expect(body.data.order.paymentStatus).toBe('simulated')
    }

    // Delivery adds KSh 100 under KSh 1,500 and is free at KSh 1,500 or more.
    const leadId = await seedLead('burger')
    const preview = await generatePreview(db, 'admin', leadId)
    const order = (body: Record<string, unknown>) => call(
      new Request(`https://forkfast.example/api/public/demo/${preview.id}/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
    const small = await order({ customerName: 'Jane Wanjiku', customerPhone: '254712345678', fulfilment: 'delivery', deliveryAddress: 'Westlands, Nairobi', items: [{ menuItemId: 'demo-1', quantity: 1 }] })
    expect(small.status).toBe(201)
    const smallBody = await small.json() as any
    expect(smallBody.data.order.subtotalMinor).toBe(65000)
    expect(smallBody.data.order.deliveryFeeMinor).toBe(10000)
    expect(smallBody.data.order.totalMinor).toBe(75000)
    const free = await order({ customerName: 'Jane Wanjiku', customerPhone: '254712345678', fulfilment: 'delivery', deliveryAddress: 'Westlands, Nairobi', items: [{ menuItemId: 'demo-1', quantity: 3 }] })
    expect((await free.json() as any).data.order.deliveryFeeMinor).toBe(0)

    // Bad input is rejected, so the test checkout behaves like a real one.
    expect((await order({ customerName: '', customerPhone: '0712345678', fulfilment: 'collection', items: [{ menuItemId: 'demo-1', quantity: 1 }] })).status).toBe(422)
    expect((await order({ customerName: 'Jane', customerPhone: '12345', fulfilment: 'collection', items: [{ menuItemId: 'demo-1', quantity: 1 }] })).status).toBe(422)
    expect((await order({ customerName: 'Jane', customerPhone: '0712345678', fulfilment: 'delivery', deliveryAddress: '', items: [{ menuItemId: 'demo-1', quantity: 1 }] })).status).toBe(422)
    expect((await order({ customerName: 'Jane', customerPhone: '0712345678', fulfilment: 'collection', items: [] })).status).toBe(422)
    expect((await order({ customerName: 'Jane', customerPhone: '0712345678', fulfilment: 'collection', items: [{ menuItemId: 'not-on-menu', quantity: 1 }] })).status).toBe(422)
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
    // Unpriced preview products still get a demo price, so the cart works.
    expect(html).toContain('id="orderApp"')
    expect(html).toContain('id="tryTwoBtn"')
    expect(html).toContain('KSh 650')
    const orderResponse = await call(
      new Request(`https://forkfast.example/api/public/demo/${preview.id}/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customerName: 'Test Customer', customerPhone: '0712345678', fulfilment: 'collection', items: [{ menuItemId: 'demo-1', quantity: 1 }] }),
      }),
    )
    expect(orderResponse.status).toBe(201)
  })
})
