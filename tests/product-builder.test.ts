import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import worker from '../src/worker'
import { runMigrations } from '../src/server/db/migrator'
import { createTestEnv, executionContext, createMemoryBucket, type TestEnv } from './helpers'
import { newId, nowIso, first } from '../src/server/db/client'
import { generatePreview, approvePreview } from '../src/server/demo/service'
import { startCheckout, simulatePayment } from '../src/server/purchase/service'
import * as customerRepo from '../src/server/customers/repository'
import * as orders from '../src/server/orders/service'
import { builderTypeForCategory, defaultBuilderGroups, priceSelection, buildPreviewMenu } from '../src/shared/builder'
import { demoPhotoForProduct } from '../src/shared/demo'

let context: TestEnv
const origin = 'https://forkfast.example'
const DB = () => context.env.DB!
const call = (request: Request) => worker.fetch(request, context.env as any, executionContext)
const json = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

async function seedLead(name: string, category: string) {
  const db = DB()
  const leadId = newId()
  const now = nowIso()
  await db.prepare(`INSERT INTO leads (id, business_name, name_key, category, subcategory, description, business_model, offerings, website_status, website_url, website_domain, website_issues, location, town, county, shopping_mall, branch, maps_url, status, qualification, outreach_ready, sources, source_url, verification, physically_visited, contacted, priority, duplicate_of, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, '', '', 'ready_made', '[]', 'none', '', '', '[]', 'Nairobi', 'Nairobi', '', '', '', '', 'new', 'qualified', 1, '[]', '', 'manual', 0, 0, 50, NULL, 'test', ?, ?)`).bind(leadId, name, name.toLowerCase().replace(/[^a-z0-9]/g, ''), category, now, now).run()
  return leadId
}

async function createRestaurant(name: string, category: string, phone: string) {
  const db = DB()
  const env = context.env
  const leadId = await seedLead(name, category)
  const preview = await generatePreview(db, 'admin', leadId)
  await approvePreview(db, 'admin', preview.id)
  const checkout = await startCheckout(env, db, preview.id, { customerName: name + ' Owner', customerPhone: phone, customerEmail: `${name.toLowerCase().replace(/[^a-z]/g, '')}@example.com`, themeKey: preview.theme, packageType: 'monthly' })
  await simulatePayment(db, checkout.purchaseId)
  const website = await customerRepo.findWebsiteByPurchase(db, checkout.purchaseId)
  const customer = website ? await customerRepo.getCustomer(db, website.customerId) : null
  if (!website || !customer) throw new Error('Website was not created.')
  // Launch directly for ordering tests.
  await customerRepo.updateWebsiteStatus(db, website.id, 'live', 'Launched for test', 'admin')
  const otpRes = await call(new Request(`${origin}/api/public/customers/request-otp`, json({ email: customer.email })))
  const otpBody: any = await otpRes.json()
  const verifyRes = await call(new Request(`${origin}/api/public/customers/verify-otp`, json({ customerId: otpBody.data.customerId, otp: otpBody.data.otp })))
  const verifyBody: any = await verifyRes.json()
  return { customer, website, token: verifyBody.data.token as string, preview }
}

const authApi = (path: string, token: string, init: RequestInit = {}) =>
  call(new Request(`${origin}${path}`, { ...init, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(init.headers || {}) } }))

beforeAll(async () => {
  context = await createTestEnv({ MPESA_TEST_MODE: 'true', OTP_TEST_MODE: 'true', MEGAPAY_ENCRYPTION_KEY: 'mp-test-key-0123456789', FILES: createMemoryBucket() } as any)
  await runMigrations(DB())
})

afterAll(async () => { await context.dispose() })

describe('product builder shared engine', () => {
  it('maps every category to a suitable visual mode', () => {
    expect(builderTypeForCategory('burger')).toBe('burger')
    expect(builderTypeForCategory('pizza')).toBe('pizza')
    expect(builderTypeForCategory('chicken')).toBe('chicken')
    expect(builderTypeForCategory('nyama choma')).toBe('bbq')
    expect(builderTypeForCategory('fish and samaki')).toBe('fish')
    expect(builderTypeForCategory('desserts')).toBe('dessert')
    expect(builderTypeForCategory('fast food')).toBe('meal')
    expect(builderTypeForCategory('shawarma')).toBe('shawarma')
    expect(builderTypeForCategory('cake-studio')).toBe('cake')
    expect(builderTypeForCategory('bakery')).toBe('cake')
    expect(builderTypeForCategory('cafe')).toBe('drink')
  })

  it('prices a single plate item and mixed selections live', () => {
    const plate = defaultBuilderGroups('plate')
    const product = { priceMinor: 180000, groups: plate }
    // TEST A: only the main item.
    let r = priceSelection(product, [])
    expect(r.ok).toBe(true)
    expect(r.unitMinor).toBe(180000)
    // TEST C: add chips, salad, soda and BBQ sauce.
    r = priceSelection(product, ['plate-side-chips', 'plate-side-salad', 'plate-drink-soda', 'plate-sauce-bbq'])
    expect(r.ok).toBe(true)
    expect(r.unitMinor).toBe(180000 + 25000 + 15000 + 10000 + 5000)
    expect(r.snapshot.map((s) => s.name)).toEqual(['Chips', 'Salad', 'Soda', 'BBQ'])
    // Removing an option lowers the price again.
    r = priceSelection(product, ['plate-side-chips'])
    expect(r.unitMinor).toBe(180000 + 25000)
  })

  it('enforces min, max, required, single-choice and availability rules', () => {
    const groups = defaultBuilderGroups('burger')
    // Single-select size rejects two sizes.
    let r = priceSelection({ priceMinor: 85000, groups }, ['burger-size-double', 'burger-size-triple'])
    expect(r.ok).toBe(false)
    // Exceeding max select is rejected.
    r = priceSelection({ priceMinor: 85000, groups: [{ id: 'g', name: 'Sides', groupType: 'select', required: false, multiple: true, minSelect: 0, maxSelect: 1, options: [{ id: 'a', name: 'A', priceMinor: 100, imageUrl: null, available: true, isDefault: false }, { id: 'b', name: 'B', priceMinor: 100, imageUrl: null, available: true, isDefault: false }] }] }, ['a', 'b'])
    expect(r.ok).toBe(false)
    // Unknown option is rejected.
    r = priceSelection({ priceMinor: 85000, groups }, ['not-a-real-option'])
    expect(r.ok).toBe(false)
    // Buried required group is enforced for pizza.
    r = priceSelection({ priceMinor: 120000, groups: defaultBuilderGroups('pizza') }, [])
    expect(r.ok).toBe(false)
    // Unavailable option cannot be selected.
    const withUnavailable = groups.map((g) => ({ ...g, options: g.options.map((o) => (o.id === 'burger-addon-cheese' ? { ...o, available: false } : o)) }))
    r = priceSelection({ priceMinor: 85000, groups: withUnavailable }, ['burger-addon-cheese'])
    expect(r.ok).toBe(false)
  })

  it('supports cake, drink and shawarma builders including text and date fields', () => {
    const cake = defaultBuilderGroups('cake')
    const r = priceSelection({ priceMinor: 250000, groups: cake }, ['cake-size-15kg', 'cake-flavour-chocolate', 'cake-decor-fruit'], {
      'cake-inscription': 'Happy Birthday Wanjiku',
      'cake-date': '2027-01-15',
    })
    expect(r.ok).toBe(true)
    expect(r.unitMinor).toBe(250000 + 80000 + 20000 + 30000)
    expect(r.snapshot.some((s) => s.value === 'Happy Birthday Wanjiku')).toBe(true)
    // Bad date format is rejected.
    expect(priceSelection({ priceMinor: 250000, groups: cake }, ['cake-size-1kg', 'cake-flavour-vanilla'], { 'cake-date': '15/01/2027' }).ok).toBe(false)
    // Drink options price correctly.
    const drink = priceSelection({ priceMinor: 35000, groups: defaultBuilderGroups('drink') }, ['drink-size-large', 'drink-milk-oat', 'drink-addon-shot'])
    expect(drink.ok).toBe(true)
    expect(drink.unitMinor).toBe(35000 + 10000 + 8000 + 8000)
    // Shawarma protein + wrap + sauce.
    const wrap = priceSelection({ priceMinor: 40000, groups: defaultBuilderGroups('shawarma') }, ['shawarma-wrap-large', 'shawarma-protein-beef', 'shawarma-sauce-garlic'])
    expect(wrap.ok && wrap.unitMinor === 40000 + 20000 + 15000 + 5000).toBe(true)
  })

  it('prices and validates half-and-half pizza selections', () => {
    const pizza = { priceMinor: 120000, groups: defaultBuilderGroups('pizza') }
    const ok = priceSelection(pizza, ['pizza-size-medium'], {}, {
      'pizza-toppings': { left: ['pizza-top-pepperoni'], right: ['pizza-top-mushroom'] },
    })
    expect(ok.ok).toBe(true)
    // Size +30000, pepperoni half +10000, mushroom half +6000.
    expect(ok.unitMinor).toBe(120000 + 30000 + 10000 + 6000)
    expect(ok.snapshot.filter((s) => s.half === 'left').map((s) => s.name)).toEqual(['Pepperoni'])
    expect(ok.snapshot.filter((s) => s.half === 'right').map((s) => s.name)).toEqual(['Mushroom'])
    expect(ok.snapshot.find((s) => s.optionId === 'pizza-top-pepperoni')?.priceMinor).toBe(10000)
    // The same topping on both halves is rejected; use the whole-pizza choice.
    expect(priceSelection(pizza, ['pizza-size-medium'], {}, {
      'pizza-toppings': { left: ['pizza-top-pepperoni'], right: ['pizza-top-pepperoni'] },
    }).ok).toBe(false)
    // Whole-pizza and half selections cannot be mixed in one group.
    expect(priceSelection(pizza, ['pizza-size-medium', 'pizza-top-olives'], {}, {
      'pizza-toppings': { left: ['pizza-top-pepperoni'], right: [] },
    }).ok).toBe(false)
    // Half-and-half is only available for groups marked with halfAndHalf.
    expect(priceSelection(pizza, ['pizza-size-medium'], {}, {
      'pizza-sides': { left: ['pizza-side-fries'], right: [] },
    }).ok).toBe(false)
    // Unknown option is rejected.
    expect(priceSelection(pizza, ['pizza-size-medium'], {}, {
      'pizza-toppings': { left: ['fake-option'], right: [] },
    }).ok).toBe(false)
    // Exceeding the per-half maximum is rejected.
    expect(priceSelection(pizza, ['pizza-size-medium'], {}, {
      'pizza-toppings': { left: ['pizza-top-cheese', 'pizza-top-pepperoni', 'pizza-top-mushroom', 'pizza-top-olives', 'pizza-top-chicken', 'pizza-top-cheese'], right: [] },
    }).ok).toBe(false)
  })

  it('builds a category-aware preview menu with sample prices', () => {
    const menu = buildPreviewMenu('chicken', [{ name: 'Quarter Chicken', price: 1800, image: null }], demoPhotoForProduct)
    expect(menu).toHaveLength(1)
    expect(menu[0].priceMinor).toBe(180000)
    expect(menu[0].builderType).toBe('chicken')
    expect(menu[0].groups.some((g) => g.name === 'Sides')).toBe(true)
    const burger = buildPreviewMenu('burger', [{ name: 'Classic Beef Burger', price: null }], demoPhotoForProduct)
    expect(burger[0].builderType).toBe('burger')
  })
})

describe('preview builder and demonstration checkout', () => {
  it('renders the interactive preview and validates a demo order without creating a real order', async () => {
    const db = DB()
    const leadId = await seedLead('Preview Chicken', 'chicken')
    const preview = await generatePreview(db, 'admin', leadId)
    const page = await call(new Request(`${origin}/demo/${preview.id}`))
    expect(page.status).toBe(200)
    const html = await page.text()
    expect(html).toContain('Interactive Website Preview — Try Building Your Order')
    expect(html).toContain('Build Your Perfect Meal')
    expect(html).toContain('id="orderApp"')
    expect(html).toContain('plate-stage')

    // TEST J: build a demo meal and submit a demonstration checkout.
    const menu = buildPreviewMenu(preview.category, JSON.parse(preview.content).products, demoPhotoForProduct)
    const item = menu[0]
    const chips = item.groups.find((g) => g.name === 'Sides')!.options.find((o) => o.name === 'Chips')!
    const res = await call(new Request(`${origin}/api/public/demo/${preview.id}/demo-order`, json({
      items: [{ menuItemId: item.id, quantity: 1, selectedOptions: [chips.id] }],
    })))
    expect(res.status).toBe(201)
    const body: any = await res.json()
    expect(body.data.demonstration).toBe(true)
    expect(body.data.totalMinor).toBe(item.priceMinor + chips.priceMinor)
    expect(body.data.message).toContain('No order was placed')
    // No real order or payment record was created.
    const orderCount = await first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM restaurant_orders')
    expect(orderCount?.n).toBe(0)
    // Invalid option is rejected by the demo endpoint too.
    const bad = await call(new Request(`${origin}/api/public/demo/${preview.id}/demo-order`, json({
      items: [{ menuItemId: item.id, quantity: 1, selectedOptions: ['fake-option'] }],
    })))
    expect(bad.status).toBe(422)
  })

  it('accepts half-and-half on the preview demonstration checkout without creating orders', async () => {
    const db = DB()
    const leadId = await seedLead('Preview Pizza', 'pizza')
    const preview = await generatePreview(db, 'admin', leadId)
    const menu = buildPreviewMenu(preview.category, JSON.parse(preview.content).products, demoPhotoForProduct)
    const item = menu[0]
    const res = await call(new Request(`${origin}/api/public/demo/${preview.id}/demo-order`, json({
      items: [{
        menuItemId: item.id, quantity: 1, selectedOptions: ['pizza-size-medium'],
        halves: { 'pizza-toppings': { left: ['pizza-top-pepperoni'], right: ['pizza-top-mushroom'] } },
      }],
    })))
    expect(res.status).toBe(201)
    const body: any = await res.json()
    expect(body.data.demonstration).toBe(true)
    expect(body.data.totalMinor).toBe(item.priceMinor + 30000 + 10000 + 6000)
    expect(body.data.items[0].customizations.some((s: any) => s.half === 'left')).toBe(true)
    const orderCount = await first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM restaurant_orders')
    expect(orderCount?.n).toBe(0)
  })
})

describe('merchant configuration, live orders and tenant isolation', () => {
  let a: Awaited<ReturnType<typeof createRestaurant>>
  let b: Awaited<ReturnType<typeof createRestaurant>>

  it('creates two restaurants with separate menus', async () => {
    a = await createRestaurant('Burger Builder A', 'burger', '254700100001')
    b = await createRestaurant('Pizza Builder B', 'pizza', '254700100002')
    const menuA = await authApi(`/api/public/customers/websites/${a.website.id}/menu`, a.token)
    expect(menuA.status).toBe(200)
    const menuB = await authApi(`/api/public/customers/websites/${b.website.id}/menu`, b.token)
    expect(menuB.status).toBe(200)
  })

  it('lets a merchant create groups, options and assign them to a product', async () => {
    // Create a dedicated product for the test.
    const created = await authApi(`/api/public/customers/websites/${a.website.id}/menu`, a.token, {
      method: 'POST', body: JSON.stringify({ name: 'Whole Chicken', priceMinor: 180000, category: 'Mains' }),
    })
    expect(created.status).toBe(201)
    const createdBody: any = await created.json()
    const itemId = createdBody.data.item.id as string

    const groupRes = await authApi(`/api/public/customers/websites/${a.website.id}/customization-groups`, a.token, {
      method: 'POST', body: JSON.stringify({ name: 'Sides', multiple: true, maxSelect: 2 }),
    })
    expect(groupRes.status).toBe(201)
    const group: any = ((await groupRes.json()) as any).data.group

    const optRes = await authApi(`/api/public/customers/websites/${a.website.id}/customization-groups/${group.id}/options`, a.token, {
      method: 'POST', body: JSON.stringify({ name: 'Chips', priceMinor: 25000 }),
    })
    expect(optRes.status).toBe(201)
    const option: any = ((await optRes.json()) as any).data.option

    const assign = await authApi(`/api/public/customers/websites/${a.website.id}/menu/${itemId}/builder`, a.token, {
      method: 'PUT', body: JSON.stringify({ builderType: 'plate', groupIds: [group.id] }),
    })
    expect(assign.status).toBe(200)

    // Public live menu exposes the merchant groups.
    const publicMenu = await call(new Request(`${origin}/api/public/sites/${a.website.subdomain}/menu`))
    const menuBody: any = await publicMenu.json()
    const publicItem = menuBody.data.items.find((i: any) => i.id === itemId)
    expect(publicItem.groups).toHaveLength(1)
    expect(publicItem.groups[0].options[0].name).toBe('Chips')
    expect(publicItem.groups[0].options[0].priceMinor).toBe(25000)

    // TEST E: two identical main products with different sides stay separate.
    // Add a second side option.
    const opt2Res = await authApi(`/api/public/customers/websites/${a.website.id}/customization-groups/${group.id}/options`, a.token, {
      method: 'POST', body: JSON.stringify({ name: 'Salad', priceMinor: 15000 }),
    })
    const option2: any = ((await opt2Res.json()) as any).data.option
    const orderRes = await call(new Request(`${origin}/api/public/sites/${a.website.subdomain}/orders`, json({
      customerName: 'Builder Customer', customerPhone: '254711100001', fulfilment: 'collection',
      items: [
        { menuItemId: itemId, quantity: 1, selectedOptions: [option.id] },
        { menuItemId: itemId, quantity: 1, selectedOptions: [option2.id] },
      ],
    })))
    expect(orderRes.status).toBe(201)
    const orderBody: any = await orderRes.json()
    const orderId = orderBody.data.order.id
    const stored = await orders.getOrder(DB(), a.website.id, orderId)
    expect(stored.items).toHaveLength(2)
    expect(stored.items[0].customizations[0].name).toBe('Chips')
    expect(stored.items[1].customizations[0].name).toBe('Salad')
    expect(stored.items[0].unitPriceMinor).toBe(180000 + 25000)
    expect(stored.items[1].unitPriceMinor).toBe(180000 + 15000)
    expect(orderBody.data.order.subtotalMinor).toBe(180000 + 25000 + 180000 + 15000)

    // TEST I: changing the option price changes future orders, not the old one.
    const patch = await authApi(`/api/public/customers/websites/${a.website.id}/customization-options/${option.id}`, a.token, {
      method: 'PATCH', body: JSON.stringify({ priceMinor: 35000 }),
    })
    expect(patch.status).toBe(200)
    const order2Res = await call(new Request(`${origin}/api/public/sites/${a.website.subdomain}/orders`, json({
      customerName: 'Builder Customer', customerPhone: '254711100001', fulfilment: 'collection',
      items: [{ menuItemId: itemId, quantity: 1, selectedOptions: [option.id] }],
    })))
    const order2Body: any = await order2Res.json()
    expect(order2Body.data.order.subtotalMinor).toBe(180000 + 35000)
    const oldOrder = await orders.getOrder(DB(), a.website.id, orderId)
    expect(oldOrder.items[0].unitPriceMinor).toBe(180000 + 25000)
    expect(oldOrder.items[0].customizations[0].priceMinor).toBe(25000)
  })

  it('enforces required groups and prevents tampered selections', async () => {
    const menu = await authApi(`/api/public/customers/websites/${a.website.id}/menu`, a.token)
    const items: any[] = ((await menu.json()) as any).data.items
    const item = items.find((i) => i.name === 'Whole Chicken')
    const groups = await authApi(`/api/public/customers/websites/${a.website.id}/customization-groups`, a.token)
    const sideGroup: any = ((await groups.json()) as any).data.groups.find((g: any) => g.name === 'Sides')
    // Make the group required.
    await authApi(`/api/public/customers/websites/${a.website.id}/customization-groups/${sideGroup.id}`, a.token, {
      method: 'PATCH', body: JSON.stringify({ required: true, minSelect: 1, maxSelect: 1 }),
    })
    // Missing required selection is refused.
    const missing = await call(new Request(`${origin}/api/public/sites/${a.website.subdomain}/orders`, json({
      customerName: 'No Side', customerPhone: '254711100002', fulfilment: 'collection',
      items: [{ menuItemId: item.id, quantity: 1 }],
    })))
    expect(missing.status).toBe(422)
    // Selecting more than maxSelect is refused.
    const groupsAfter: any = ((await (await authApi(`/api/public/customers/websites/${a.website.id}/customization-groups`, a.token)).json()) as any).data.groups
    const sideAfter = groupsAfter.find((g: any) => g.id === sideGroup.id)
    const tooMany = await call(new Request(`${origin}/api/public/sites/${a.website.subdomain}/orders`, json({
      customerName: 'Too Many', customerPhone: '254711100003', fulfilment: 'collection',
      items: [{ menuItemId: item.id, quantity: 1, selectedOptions: sideAfter.options.map((o: any) => o.id) }],
    })))
    expect(tooMany.status).toBe(422)
  })

  it('enforces tenant isolation for groups, options and order pricing', async () => {
    const groupsA = await authApi(`/api/public/customers/websites/${a.website.id}/customization-groups`, a.token)
    const groupA: any = ((await groupsA.json()) as any).data.groups[0]
    // Restaurant B cannot change restaurant A's group or read its builder.
    const crossPatch = await authApi(`/api/public/customers/websites/${a.website.id}/customization-groups/${groupA.id}`, b.token, {
      method: 'PATCH', body: JSON.stringify({ name: 'Hijacked' }),
    })
    expect(crossPatch.status).toBe(403)
    // Restaurant B cannot attach A's group to its own menu item.
    const menuB = await authApi(`/api/public/customers/websites/${b.website.id}/menu`, b.token)
    const itemB = ((await menuB.json()) as any).data.items[0]
    const attachCross = await authApi(`/api/public/customers/websites/${b.website.id}/menu/${itemB.id}/builder`, b.token, {
      method: 'PUT', body: JSON.stringify({ groupIds: [groupA.id] }),
    })
    expect(attachCross.status).toBe(422)
    // B's group list does not contain A's group.
    const groupsB = await authApi(`/api/public/customers/websites/${b.website.id}/customization-groups`, b.token)
    const namesB: string[] = ((await groupsB.json()) as any).data.groups.map((g: any) => g.id)
    expect(namesB).not.toContain(groupA.id)
    // Submitting A's option on B's order is rejected.
    const optionA = groupA.options[0]
    const badOrder = await call(new Request(`${origin}/api/public/sites/${b.website.subdomain}/orders`, json({
      customerName: 'Cross Tenant', customerPhone: '254711100004', fulfilment: 'collection',
      items: [{ menuItemId: itemB.id, quantity: 1, selectedOptions: [optionA.id] }],
    })))
    expect(badOrder.status).toBe(422)
  })

  it('stores half-and-half pizza selections in the live order snapshot', async () => {
    const created = await authApi(`/api/public/customers/websites/${b.website.id}/menu`, b.token, {
      method: 'POST', body: JSON.stringify({ name: 'Half & Half Pizza', priceMinor: 120000, category: 'Pizza' }),
    })
    expect(created.status).toBe(201)
    const itemId = ((await created.json()) as any).data.item.id as string

    const publicMenu = await call(new Request(`${origin}/api/public/sites/${b.website.subdomain}/menu`))
    const publicItem = ((await publicMenu.json()) as any).data.items.find((i: any) => i.id === itemId)
    const toppings = publicItem.groups.find((g: any) => g.id === 'pizza-toppings')
    expect(toppings.halfAndHalf).toBe(true)

    const res = await call(new Request(`${origin}/api/public/sites/${b.website.subdomain}/orders`, json({
      customerName: 'Pizza Split', customerPhone: '254711100006', fulfilment: 'collection',
      items: [{
        menuItemId: itemId, quantity: 1,
        selectedOptions: ['pizza-size-medium'],
        halves: { 'pizza-toppings': { left: ['pizza-top-pepperoni'], right: ['pizza-top-mushroom'] } },
      }],
    })))
    expect(res.status).toBe(201)
    const body: any = await res.json()
    expect(body.data.order.subtotalMinor).toBe(120000 + 30000 + 10000 + 6000)
    const stored = await orders.getOrder(DB(), b.website.id, body.data.order.id)
    expect(stored.items[0].unitPriceMinor).toBe(120000 + 30000 + 10000 + 6000)
    const pepperoni = stored.items[0].customizations.find((s: any) => s.optionId === 'pizza-top-pepperoni')
    const mushroom = stored.items[0].customizations.find((s: any) => s.optionId === 'pizza-top-mushroom')
    expect(pepperoni.half).toBe('left')
    expect(pepperoni.priceMinor).toBe(10000)
    expect(mushroom.half).toBe('right')
    expect(mushroom.priceMinor).toBe(6000)
    // The raw order row keeps the half selection in the stored snapshot JSON.
    const row = await first<any>(DB(), 'SELECT customizations FROM restaurant_order_items WHERE order_id = ?', body.data.order.id)
    expect(JSON.parse(row.customizations).some((s: any) => s.half === 'left')).toBe(true)

    // Tampered half selection (same topping on both halves) is rejected.
    const bad = await call(new Request(`${origin}/api/public/sites/${b.website.subdomain}/orders`, json({
      customerName: 'Pizza Split', customerPhone: '254711100007', fulfilment: 'collection',
      items: [{
        menuItemId: itemId, quantity: 1, selectedOptions: ['pizza-size-medium'],
        halves: { 'pizza-toppings': { left: ['pizza-top-pepperoni'], right: ['pizza-top-pepperoni'] } },
      }],
    })))
    expect(bad.status).toBe(422)
  })

  it('supports a simple product purchase without customisation', async () => {
    const menu = await authApi(`/api/public/customers/websites/${a.website.id}/menu`, a.token)
    const items: any[] = ((await menu.json()) as any).data.items
    const simple = items.find((i) => i.name === 'Whole Chicken')
    await authApi(`/api/public/customers/websites/${a.website.id}/menu/${simple.id}/builder`, a.token, {
      method: 'PUT', body: JSON.stringify({ builderType: 'simple', groupIds: [] }),
    })
    const publicMenu = await call(new Request(`${origin}/api/public/sites/${a.website.subdomain}/menu`))
    const publicItem = ((await publicMenu.json()) as any).data.items.find((i: any) => i.id === simple.id)
    expect(publicItem.builderSimple).toBe(true)
    expect(publicItem.groups).toEqual([])
    // Ordering still works with no options.
    const res = await call(new Request(`${origin}/api/public/sites/${a.website.subdomain}/orders`, json({
      customerName: 'Simple Buyer', customerPhone: '254711100005', fulfilment: 'collection',
      items: [{ menuItemId: simple.id, quantity: 1 }],
    })))
    expect(res.status).toBe(201)
  })
})
