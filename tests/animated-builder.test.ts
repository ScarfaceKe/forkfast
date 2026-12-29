import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import worker from '../src/worker'
import { runMigrations } from '../src/server/db/migrator'
import { createTestEnv, executionContext, createMemoryBucket, type TestEnv } from './helpers'
import { newId, nowIso, first } from '../src/server/db/client'
import { generatePreview, approvePreview } from '../src/server/demo/service'
import { startCheckout, simulatePayment } from '../src/server/purchase/service'
import * as customerRepo from '../src/server/customers/repository'
import * as orders from '../src/server/orders/service'
import {
  AGREED_CATEGORIES,
  buildPreviewMenu,
  builderTypeForCategory,
  defaultBuilderGroups,
  planForSelection,
  priceSelection,
  resolveBuilderType,
} from '../src/shared/builder'
import { BUILDER_CLIENT_JS } from '../src/worker/builder-client'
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

describe('universal animated food builder engine', () => {
  it('uses only the agreed categories and maps each to a visual mode', () => {
    expect(AGREED_CATEGORIES).toEqual([
      'Burgers', 'Pizza', 'Shawarma and wraps', 'Chicken', 'Fish and Samaki', 'Fast food',
      'Nyama Choma and BBQ', 'Restaurants and takeaways', 'Bakeries', 'Cake studios', 'Cafés', 'Desserts',
    ])
    expect(builderTypeForCategory('Burgers')).toBe('burger')
    expect(builderTypeForCategory('Pizza')).toBe('pizza')
    expect(builderTypeForCategory('Shawarma and wraps')).toBe('shawarma')
    expect(builderTypeForCategory('Chicken')).toBe('chicken')
    expect(builderTypeForCategory('Fish and Samaki')).toBe('fish')
    expect(builderTypeForCategory('Nyama Choma and BBQ')).toBe('bbq')
    expect(builderTypeForCategory('Cake studios')).toBe('cake')
    expect(builderTypeForCategory('Bakeries')).toBe('cake')
    expect(builderTypeForCategory('Cafés')).toBe('drink')
    expect(builderTypeForCategory('Desserts')).toBe('dessert')
    expect(resolveBuilderType('auto', 'Fast food', 'Loaded Fries')).toBe('fries')
    expect(resolveBuilderType('auto', 'Fast food', 'Classic Hotdog')).toBe('hotdog')
    expect(resolveBuilderType('auto', 'Fast food', 'Chicken Sandwich')).toBe('sandwich')
  })

  it('assembles a burger in visible layer order and increases height with an extra patty', () => {
    const burger = { name: 'Beef Burger', priceMinor: 100000, builderType: 'burger' as const, groups: defaultBuilderGroups('burger') }
    const plan = planForSelection(burger, ['burger-patty-beef', 'burger-addon-cheese', 'burger-top-lettuce', 'burger-top-tomato', 'burger-top-onion', 'burger-sauce-bbq'])
    expect(plan.ok).toBe(true)
    expect(plan.sequence[0]).toBe('bun-bottom')
    expect(plan.sequence[plan.sequence.length - 1]).toBe('bun-top')
    const order = ['bun-bottom', 'patty', 'cheese', 'lettuce', 'tomato', 'onion', 'sauce', 'bun-top']
    const positions = order.map((kind) => plan.sequence.indexOf(kind))
    expect(positions.every((p) => p >= 0)).toBe(true)
    expect(positions).toEqual([...positions].sort((a, b) => a - b))

    const onePatty = planForSelection(burger, ['burger-patty-beef'])
    const twoPatties = planForSelection(burger, ['burger-patty-beef', 'burger-addon-patty'])
    expect(twoPatties.layers.filter((l) => l.kind === 'patty')).toHaveLength(2)
    expect(twoPatties.heightUnits).toBeGreaterThan(onePatty.heightUnits)
    // Extra patty stacks after the sauces and before the top bun.
    expect(twoPatties.sequence.lastIndexOf('patty')).toBeGreaterThan(twoPatties.sequence.indexOf('bun-bottom'))
    expect(twoPatties.sequence[twoPatties.sequence.length - 1]).toBe('bun-top')

    // Each cheese selection is its own separate layer.
    const cheeses = planForSelection(burger, ['burger-addon-cheese', 'burger-top-extra-cheese'])
    expect(cheeses.layers.filter((l) => l.kind === 'cheese')).toHaveLength(2)
    expect(new Set(cheeses.layers.filter((l) => l.kind === 'cheese').map((l) => l.optionId)).size).toBe(2)
  })

  it('removes an ingredient layer when the option is removed', () => {
    const burger = { name: 'Beef Burger', priceMinor: 100000, builderType: 'burger' as const, groups: defaultBuilderGroups('burger') }
    const withLettuce = planForSelection(burger, ['burger-patty-beef', 'burger-top-lettuce'])
    const withoutLettuce = planForSelection(burger, ['burger-patty-beef'])
    expect(withLettuce.sequence).toContain('lettuce')
    expect(withoutLettuce.sequence).not.toContain('lettuce')
    expect(withLettuce.layers.length).toBe(withoutLettuce.layers.length + 1)
  })

  it('builds pizza base, sauce, cheese and every selected topping as visible layers', () => {
    const pizza = { name: 'Pizza', priceMinor: 120000, builderType: 'pizza' as const, groups: defaultBuilderGroups('pizza') }
    const plan = planForSelection(pizza, ['pizza-size-medium', 'pizza-top-pepperoni', 'pizza-top-mushroom', 'pizza-top-cheese'])
    expect(plan.ok).toBe(true)
    const seq = plan.sequence
    expect(seq.indexOf('pizza-base')).toBeLessThan(seq.indexOf('pizza-sauce'))
    expect(seq.indexOf('pizza-sauce')).toBeLessThan(seq.indexOf('pizza-cheese'))
    expect(seq.indexOf('pizza-cheese')).toBeLessThan(seq.indexOf('pizza-meat'))
    expect(seq).toContain('pizza-veg')
    expect(seq).toContain('pizza-extra-cheese')
    expect(plan.layers.filter((l) => /^pizza-(meat|veg|topping|extra-cheese)$/.test(l.kind))).toHaveLength(3)
    // Half-and-half toppings keep their side in the visual plan.
    const halves = planForSelection(pizza, ['pizza-size-medium'], {}, { 'pizza-toppings': { left: ['pizza-top-pepperoni'], right: ['pizza-top-mushroom'] } })
    expect(halves.layers.find((l) => l.optionId === 'pizza-top-pepperoni')?.slot).toBe('half-left')
    expect(halves.layers.find((l) => l.optionId === 'pizza-top-mushroom')?.slot).toBe('half-right')
  })

  it('opens the wrap, places fillings and closes the wrap', () => {
    const wrap = { name: 'Chicken Shawarma', priceMinor: 40000, builderType: 'shawarma' as const, groups: defaultBuilderGroups('shawarma') }
    const plan = planForSelection(wrap, ['shawarma-wrap-large', 'shawarma-protein-chicken', 'shawarma-extra-cheese', 'shawarma-veg-lettuce', 'shawarma-sauce-garlic'])
    expect(plan.ok).toBe(true)
    expect(plan.sequence[0]).toBe('wrap-open')
    expect(plan.sequence[plan.sequence.length - 1]).toBe('wrap-fold')
    expect(plan.sequence).toContain('meat')
    expect(plan.sequence).toContain('cheese')
    expect(plan.sequence).toContain('vegetable')
    expect(plan.sequence).toContain('sauce')
    expect(plan.layers.length).toBeGreaterThanOrEqual(6)
  })

  it('builds a chicken plate with sides beside the chicken, not a burger stack', () => {
    const chicken = { name: 'Quarter Chicken', priceMinor: 140000, builderType: 'chicken' as const, groups: defaultBuilderGroups('chicken') }
    const plan = planForSelection(chicken, ['chicken-portion-quarter', 'chicken-side-chips', 'chicken-side-salad', 'chicken-sauce-bbq'])
    expect(plan.ok).toBe(true)
    expect(plan.sequence).toContain('plate')
    expect(plan.sequence).toContain('chicken')
    expect(plan.sequence).not.toContain('bun-bottom')
    expect(plan.sequence).not.toContain('bun-top')
    const chips = plan.layers.find((l) => l.kind === 'side-chips')
    const salad = plan.layers.find((l) => l.kind === 'side-salad')
    const main = plan.layers.find((l) => l.kind === 'chicken')
    expect(chips?.slot).toBe('right')
    expect(salad?.slot).toBe('left')
    expect(main?.name).toBe('Quarter chicken')
    expect(new Set([chips?.slot, salad?.slot, main?.slot]).size).toBe(3)
  })

  it('builds a fish and samaki plate with weight pricing and accompaniments', () => {
    const fish = { name: 'Samaki', priceMinor: 110000, builderType: 'fish' as const, groups: defaultBuilderGroups('fish') }
    const selected = ['fish-type-tilapia', 'fish-cut-fillet', 'fish-weight-500', 'fish-prep-grilled', 'fish-spice-hot', 'fish-side-ugali', 'fish-side-chips', 'fish-side-kachumbari', 'fish-sauce-chilli']
    const plan = planForSelection(fish, selected)
    expect(plan.ok).toBe(true)
    // 110000 base + 60000 weight (500 g at 1200/kg) + 10000 fillet + 10000 grilled + 3000 hot + 10000 ugali + 25000 chips + 12000 kachumbari + 3000 chilli.
    expect(plan.unitMinor).toBe(243000)
    expect(plan.sequence).toContain('plate')
    expect(plan.layers.find((l) => l.kind === 'fish')?.name).toBe('Tilapia')
    expect(plan.layers.find((l) => l.kind === 'weight')?.weightGrams).toBe(500)
    expect(plan.layers.find((l) => l.kind === 'side-ugali')?.slot).toBe('top')
    expect(plan.layers.find((l) => l.kind === 'side-chips')?.slot).toBe('right')
    expect(plan.layers.find((l) => l.kind === 'side-salad')?.slot).toBe('left')
    expect(plan.layers.some((l) => l.kind === 'sauce')).toBe(true)
  })

  it('builds a nyama choma platter with weighted meat and sides', () => {
    const bbq = { name: 'Nyama Choma', priceMinor: 120000, builderType: 'bbq' as const, groups: defaultBuilderGroups('bbq') }
    const plan = planForSelection(bbq, ['bbq-meat-beef', 'bbq-weight-500', 'bbq-side-ugali', 'bbq-side-kachumbari', 'bbq-sauce-bbq'])
    expect(plan.ok).toBe(true)
    // 120000 base + 100000 weight (500 g at 2000/kg) + 10000 ugali + 12000 kachumbari + 5000 BBQ.
    expect(plan.unitMinor).toBe(247000)
    expect(plan.sequence[0]).toBe('platter')
    expect(plan.layers.some((l) => l.kind === 'meat')).toBe(true)
    expect(plan.layers.find((l) => l.kind === 'weight')?.weightGrams).toBe(500)
    expect(plan.layers.find((l) => l.kind === 'side-ugali')?.slot).toBe('top')
    expect(plan.layers.find((l) => l.kind === 'side-salad')?.slot).toBe('left')
    expect(plan.layers.some((l) => l.kind === 'sauce')).toBe(true)
  })

  it('stacks cake layers, filling, frosting, decorations and inscription', () => {
    const cake = { name: 'Birthday Cake', priceMinor: 250000, builderType: 'cake' as const, groups: defaultBuilderGroups('cake') }
    const big = planForSelection(cake, ['cake-size-1kg', 'cake-flavour-chocolate', 'cake-layers-3', 'cake-filling-chocolate', 'cake-tiers-2', 'cake-frosting-buttercream', 'cake-decor-fruit'], { 'cake-inscription': 'Happy Birthday Wanjiku' })
    const small = planForSelection(cake, ['cake-size-1kg', 'cake-flavour-vanilla', 'cake-layers-1'])
    expect(big.ok).toBe(true)
    expect(big.layers.filter((l) => l.kind === 'cake-layer')).toHaveLength(6)
    expect(big.layers.filter((l) => l.kind === 'filling').length).toBeGreaterThan(0)
    expect(big.layers.some((l) => l.kind === 'frosting')).toBe(true)
    expect(big.layers.some((l) => l.kind === 'decoration')).toBe(true)
    expect(big.layers.find((l) => l.kind === 'inscription')?.name).toBe('Happy Birthday Wanjiku')
    expect(big.heightUnits).toBeGreaterThan(small.heightUnits)
    expect(big.sequence.indexOf('cake-layer')).toBeLessThan(big.sequence.indexOf('frosting'))
  })

  it('fills a glass with liquid, fruit, flavour, milk, ice and garnish layers', () => {
    const drink = { name: 'Mango Juice', priceMinor: 35000, builderType: 'drink' as const, groups: defaultBuilderGroups('drink') }
    const plan = planForSelection(drink, ['drink-size-large', 'drink-fruit-mango', 'drink-flavour-vanilla', 'drink-milk-oat', 'drink-ice-normal', 'drink-garnish-mint'])
    expect(plan.ok).toBe(true)
    // 35000 base + 10000 large + 5000 mango + 5000 vanilla + 8000 oat + 2000 mint.
    expect(plan.unitMinor).toBe(65000)
    expect(plan.sequence[0]).toBe('glass')
    expect(plan.sequence).toEqual(expect.arrayContaining(['glass', 'liquid', 'fruit', 'flavour', 'milk', 'ice', 'garnish']))
    expect(plan.sequence.indexOf('liquid')).toBeLessThan(plan.sequence.indexOf('fruit'))
    expect(plan.layers.find((l) => l.kind === 'ice')?.style?.cubes).toBe(4)
  })

  it('gives desserts product-specific animations for sundaes and brownies', () => {
    const groups = defaultBuilderGroups('dessert')
    const sundae = { name: 'Ice Cream Sundae', priceMinor: 45000, builderType: 'dessert' as const, groups }
    const sundaePlan = planForSelection(sundae, ['dessert-base-icecream', 'dessert-flavour-chocolate', 'dessert-scoops-2', 'dessert-top-chocolate', 'dessert-top-sprinkles'])
    expect(sundaePlan.ok).toBe(true)
    expect(sundaePlan.layers.filter((l) => l.kind === 'scoop')).toHaveLength(2)
    expect(sundaePlan.layers.some((l) => l.kind === 'dessert-sauce')).toBe(true)
    expect(sundaePlan.layers.some((l) => l.kind === 'dessert-topping')).toBe(true)
    const brownie = { name: 'Chocolate Brownie', priceMinor: 35000, builderType: 'dessert' as const, groups }
    const browniePlan = planForSelection(brownie, ['dessert-base-brownie', 'dessert-top-caramel'])
    expect(browniePlan.layers.some((l) => l.kind === 'brownie')).toBe(true)
    expect(browniePlan.layers.filter((l) => l.kind === 'scoop')).toHaveLength(0)
    expect(browniePlan.layers.some((l) => l.kind === 'dessert-sauce')).toBe(true)
  })

  it('builds hotdog, loaded fries and sandwich layers', () => {
    const hotdog = { name: 'Beef Hotdog', priceMinor: 30000, builderType: 'hotdog' as const, groups: defaultBuilderGroups('hotdog') }
    const hotdogPlan = planForSelection(hotdog, ['hotdog-sausage-beef', 'hotdog-top-cheese', 'hotdog-sauce-mustard'])
    expect(hotdogPlan.sequence[0]).toBe('bun-bottom')
    expect(hotdogPlan.sequence).toContain('sausage')
    expect(hotdogPlan.sequence).toContain('cheese')
    expect(hotdogPlan.sequence).toContain('sauce')
    expect(hotdogPlan.sequence[hotdogPlan.sequence.length - 1]).toBe('bun-top')
    const fries = { name: 'Loaded Fries', priceMinor: 25000, builderType: 'fries' as const, groups: defaultBuilderGroups('fries') }
    const friesPlan = planForSelection(fries, ['fries-top-cheese', 'fries-top-beef', 'fries-sauce-ketchup'])
    expect(friesPlan.sequence).toContain('fries')
    expect(friesPlan.sequence).toContain('fries-cheese')
    expect(friesPlan.sequence).toContain('fries-topping')
    expect(friesPlan.sequence).toContain('sauce')
    const sandwich = { name: 'Chicken Sandwich', priceMinor: 35000, builderType: 'sandwich' as const, groups: defaultBuilderGroups('sandwich') }
    const sandwichPlan = planForSelection(sandwich, ['sandwich-fill-chicken', 'sandwich-fill-cheese', 'sandwich-veg-lettuce'])
    expect(sandwichPlan.sequence[0]).toBe('bread-bottom')
    expect(sandwichPlan.sequence).toContain('filling')
    expect(sandwichPlan.sequence).toContain('cheese')
    expect(sandwichPlan.sequence).toContain('vegetable')
    expect(sandwichPlan.sequence[sandwichPlan.sequence.length - 1]).toBe('bread-top')
  })

  it('calculates weight pricing and product discounts accurately', () => {
    const weightGroup = { id: 'w', name: 'Weight', groupType: 'select' as const, required: false, multiple: false, minSelect: 0, maxSelect: 1, pricingMode: 'weight' as const, options: [
      { id: 'w500', name: '500 g', priceMinor: 180000, imageUrl: null, available: true, isDefault: false, weightGrams: 500 },
      { id: 'w1000', name: '1 kg', priceMinor: 180000, imageUrl: null, available: true, isDefault: false, weightGrams: 1000 },
    ] }
    const priced = priceSelection({ priceMinor: 100000, groups: [weightGroup], discountPercent: 10 }, ['w500'])
    expect(priced.ok).toBe(true)
    // 100000 base + 90000 (500 g at 180000/kg) = 190000, less 10% = 171000.
    expect(priced.unitMinor).toBe(171000)
    expect(priced.discountMinor).toBe(19000)
    const double = priceSelection({ priceMinor: 100000, groups: [weightGroup] }, ['w1000'])
    expect(double.unitMinor).toBe(280000)
  })
})

describe('animated builder integration, merchant controls and safety', () => {
  let a: Awaited<ReturnType<typeof createRestaurant>>
  let b: Awaited<ReturnType<typeof createRestaurant>>

  it('creates two restaurants with separate menus and exposes the animated builder on the live site', async () => {
    a = await createRestaurant('Animated Burger A', 'burger', '254700200001')
    b = await createRestaurant('Animated Pizza B', 'pizza', '254700200002')
    const created = await authApi(`/api/public/customers/websites/${a.website.id}/menu`, a.token, {
      method: 'POST', body: JSON.stringify({ name: 'Animated Burger', priceMinor: 100000, category: 'Burgers' }),
    })
    expect(created.status).toBe(201)
    const page = await call(new Request(`${origin}/site/${a.website.subdomain}`))
    expect(page.status).toBe(200)
    const html = await page.text()
    expect(html).toContain('visual-stage')
    expect(html).toContain('Replay assembly')
    expect(html).toContain('Skip animation')
    expect(html).toContain('prefers-reduced-motion')
    expect(html).toContain('name="viewport"')
    expect(html).toContain('data-live-site="true"')
    expect(html).not.toContain('/api/public/demo/')
  })

  it('lets a merchant manage options, images, layer order, weight pricing and discounts', async () => {
    const groupsRes = await authApi(`/api/public/customers/websites/${a.website.id}/customization-groups`, a.token, {
      method: 'POST', body: JSON.stringify({ name: 'Weighted Cheese', multiple: false, maxSelect: 1, pricingMode: 'weight' }),
    })
    expect(groupsRes.status).toBe(201)
    const group: any = ((await groupsRes.json()) as any).data.group
    expect(group.pricingMode).toBe('weight')
    const optRes = await authApi(`/api/public/customers/websites/${a.website.id}/customization-groups/${group.id}/options`, a.token, {
      method: 'POST', body: JSON.stringify({ name: 'Cheddar block', priceMinor: 200000, layerOrder: 7, weightGrams: 500 }),
    })
    expect(optRes.status).toBe(201)
    const option: any = ((await optRes.json()) as any).data.option
    expect(option.layerOrder).toBe(7)
    expect(option.weightGrams).toBe(500)

    // Upload an ingredient image owned by this restaurant.
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
    const form = new FormData()
    form.append('file', new Blob([png], { type: 'image/png' }), 'cheese.png')
    const upload = await call(new Request(`${origin}/api/public/customers/websites/${a.website.id}/customization-options/${option.id}/image`, {
      method: 'POST', headers: { Authorization: `Bearer ${a.token}` }, body: form,
    }))
    expect(upload.status).toBe(200)
    const uploaded: any = await upload.json()
    expect(uploaded.data.url).toContain(`/api/public/customers/websites/${a.website.id}/assets/`)
    expect(uploaded.data.option.imageUrl).toBe(uploaded.data.url)

    // Create a product with this weighted group and a 10% discount.
    const productRes = await authApi(`/api/public/customers/websites/${a.website.id}/menu`, a.token, {
      method: 'POST', body: JSON.stringify({ name: 'Weighted Platter', priceMinor: 100000, category: 'Mains', discountPercent: 10 }),
    })
    expect(productRes.status).toBe(201)
    const product: any = ((await productRes.json()) as any).data.item
    expect(product.discountPercent).toBe(10)
    const assign = await authApi(`/api/public/customers/websites/${a.website.id}/menu/${product.id}/builder`, a.token, {
      method: 'PUT', body: JSON.stringify({ builderType: 'plate', groupIds: [group.id] }),
    })
    expect(assign.status).toBe(200)

    const publicMenu = await call(new Request(`${origin}/api/public/sites/${a.website.subdomain}/menu`))
    const publicItem = ((await publicMenu.json()) as any).data.items.find((i: any) => i.id === product.id)
    expect(publicItem.groups[0].pricingMode).toBe('weight')
    expect(publicItem.groups[0].options[0].imageUrl).toBe(uploaded.data.url)
    expect(publicItem.groups[0].options[0].layerOrder).toBe(7)
    expect(publicItem.groups[0].options[0].weightGrams).toBe(500)
    expect(publicItem.discountPercent).toBe(10)

    // Live order uses the uploaded option, weight price and discount.
    const orderRes = await call(new Request(`${origin}/api/public/sites/${a.website.subdomain}/orders`, json({
      customerName: 'Weighted Buyer', customerPhone: '254711200001', fulfilment: 'collection',
      items: [{ menuItemId: product.id, quantity: 1, selectedOptions: [option.id] }],
    })))
    expect(orderRes.status).toBe(201)
    const orderBody: any = await orderRes.json()
    // 100000 + 100000 (500 g at 200000/kg) = 200000, less 10% = 180000.
    expect(orderBody.data.order.subtotalMinor).toBe(180000)
    const stored = await orders.getOrder(DB(), a.website.id, orderBody.data.order.id)
    expect(stored.items[0].unitPriceMinor).toBe(180000)
    expect(stored.items[0].customizations[0].name).toBe('Cheddar block')
    expect(stored.items[0].customizations[0].priceMinor).toBe(100000)

    // Tenant isolation: restaurant B cannot upload an image for A's option.
    const crossForm = new FormData()
    crossForm.append('file', new Blob([png], { type: 'image/png' }), 'hijack.png')
    const cross = await call(new Request(`${origin}/api/public/customers/websites/${a.website.id}/customization-options/${option.id}/image`, {
      method: 'POST', headers: { Authorization: `Bearer ${b.token}` }, body: crossForm,
    }))
    expect(cross.status).toBe(403)
    // Merchant can mark an option unavailable.
    const offRes = await authApi(`/api/public/customers/websites/${a.website.id}/customization-options/${option.id}`, a.token, {
      method: 'PATCH', body: JSON.stringify({ available: false }),
    })
    expect(offRes.status).toBe(200)
    const offOrder = await call(new Request(`${origin}/api/public/sites/${a.website.subdomain}/orders`, json({
      customerName: 'Weighted Buyer', customerPhone: '254711200002', fulfilment: 'collection',
      items: [{ menuItemId: product.id, quantity: 1, selectedOptions: [option.id] }],
    })))
    expect(offOrder.status).toBe(422)
  })

  it('keeps two differently customised products as separate order lines with snapshots and retained prices', async () => {
    const menuRes = await authApi(`/api/public/customers/websites/${a.website.id}/menu`, a.token)
    const items: any[] = ((await menuRes.json()) as any).data.items
    const item = items.find((i) => i.name === 'Animated Burger')
    const assign = await authApi(`/api/public/customers/websites/${a.website.id}/menu/${item.id}/builder`, a.token, {
      method: 'PUT', body: JSON.stringify({ builderType: 'burger', groupIds: [] }),
    })
    expect(assign.status).toBe(200)
    const orderRes = await call(new Request(`${origin}/api/public/sites/${a.website.subdomain}/orders`, json({
      customerName: 'Burger Buyer', customerPhone: '254711200003', fulfilment: 'collection',
      items: [
        { menuItemId: item.id, quantity: 1, selectedOptions: ['burger-patty-beef', 'burger-addon-cheese', 'burger-top-lettuce'] },
        { menuItemId: item.id, quantity: 1, selectedOptions: ['burger-patty-chicken', 'burger-addon-patty', 'burger-top-onion'] },
      ],
    })))
    expect(orderRes.status).toBe(201)
    const orderBody: any = await orderRes.json()
    const stored = await orders.getOrder(DB(), a.website.id, orderBody.data.order.id)
    expect(stored.items).toHaveLength(2)
    expect(stored.items[0].unitPriceMinor).toBe(100000 + 10000)
    expect(stored.items[1].unitPriceMinor).toBe(100000 + 25000)
    expect(stored.items[0].customizations.map((c: any) => c.name)).toEqual(['Beef', 'Cheese', 'Lettuce'])
    expect(stored.items[1].customizations.map((c: any) => c.name)).toEqual(['Chicken', 'Extra patty', 'Onion'])
    expect(stored.items[0].builderType).toBe('burger')
    // Change the menu price; the old order keeps its original price snapshot.
    await authApi(`/api/public/customers/websites/${a.website.id}/menu/${item.id}`, a.token, {
      method: 'PATCH', body: JSON.stringify({ priceMinor: 120000 }),
    })
    const oldOrder = await orders.getOrder(DB(), a.website.id, orderBody.data.order.id)
    expect(oldOrder.items[0].unitPriceMinor).toBe(110000)
    const newOrder = await call(new Request(`${origin}/api/public/sites/${a.website.subdomain}/orders`, json({
      customerName: 'Burger Buyer', customerPhone: '254711200004', fulfilment: 'collection',
      items: [{ menuItemId: item.id, quantity: 1, selectedOptions: ['burger-patty-beef', 'burger-addon-cheese', 'burger-top-lettuce'] }],
    })))
    const newBody: any = await newOrder.json()
    expect(newBody.data.order.subtotalMinor).toBe(130000)
  })

  it('keeps the preview interactive and isolated from real orders and payments', async () => {
    const db = DB()
    const leadId = await seedLead('Preview Fish Place', 'fish')
    const preview = await generatePreview(db, 'admin', leadId)
    const page = await call(new Request(`${origin}/demo/${preview.id}`))
    expect(page.status).toBe(200)
    const html = await page.text()
    expect(html).toContain('Interactive Website Preview — Try Building Your Order')
    expect(html).toContain('BUILD YOUR PERFECT MEAL — TRY THE INTERACTIVE ORDERING EXPERIENCE')
    expect(html).toContain('visual-stage')
    expect(html).toContain('Replay assembly')
    expect(html).toContain('Skip animation')

    const menu = buildPreviewMenu(preview.category, JSON.parse(preview.content).products, demoPhotoForProduct)
    const item = menu[0]
    expect(item.builderType).toBe('fish')
    const ordersBefore = (await first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM restaurant_orders'))?.n ?? 0
    const res = await call(new Request(`${origin}/api/public/demo/${preview.id}/demo-order`, json({
      items: [{
        menuItemId: item.id, quantity: 1,
        selectedOptions: ['fish-type-tilapia', 'fish-weight-500', 'fish-side-chips', 'fish-side-kachumbari'],
      }],
    })))
    expect(res.status).toBe(201)
    const body: any = await res.json()
    expect(body.data.demonstration).toBe(true)
    expect(body.data.message).toContain('No order was placed')
    expect(body.data.items[0].customizations.some((c: any) => c.name === 'Tilapia')).toBe(true)
    const ordersAfter = (await first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM restaurant_orders'))?.n ?? 0
    expect(ordersAfter).toBe(ordersBefore)
    // Tampered options are still refused by the preview endpoint.
    const bad = await call(new Request(`${origin}/api/public/demo/${preview.id}/demo-order`, json({
      items: [{ menuItemId: item.id, quantity: 1, selectedOptions: ['not-a-real-option'] }],
    })))
    expect(bad.status).toBe(422)
  })

  it('keeps the animation engine safe on mobile, reduced motion and image failure', () => {
    expect(() => new Function(BUILDER_CLIENT_JS.replace('__BUILDER_DATA__', '{}'))).not.toThrow()
    expect(BUILDER_CLIENT_JS).toContain('prefers-reduced-motion')
    expect(BUILDER_CLIENT_JS).toContain('Replay assembly')
    expect(BUILDER_CLIENT_JS).toContain('Skip animation')
    expect(BUILDER_CLIENT_JS).toContain('visual-stage')
    expect(BUILDER_CLIENT_JS).toContain('Selection: ')
    expect(BUILDER_CLIENT_JS).toContain("addEventListener('error'")
    expect(BUILDER_CLIENT_JS).toContain('Edit')
    expect(BUILDER_CLIENT_JS).toContain('Duplicate')
    // Missing images never block layer creation or pricing.
    const burger = { name: 'Beef Burger', priceMinor: 100000, builderType: 'burger' as const, groups: defaultBuilderGroups('burger').map((g) => ({ ...g, options: g.options.map((o) => ({ ...o, imageUrl: null })) })) }
    const plan = planForSelection(burger, ['burger-patty-beef', 'burger-addon-cheese'])
    expect(plan.ok).toBe(true)
    expect(plan.layers.length).toBeGreaterThan(3)
    expect(plan.summary.join(' ')).toContain('Cheese')
    // Other visual types keep image fallback metadata.
    const wrapMenu = buildPreviewMenu('shawarma', [{ name: 'Chicken Shawarma', price: 400, image: null }], demoPhotoForProduct)
    expect(wrapMenu[0].groups.some((g) => g.options.some((o) => o.id === 'shawarma-extra-cheese'))).toBe(true)
  })
})
