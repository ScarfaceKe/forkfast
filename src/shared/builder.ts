// Shared product-builder model used by the live website, the preview site and
// the server-side price validator. One engine covers every Forkfast category;
// only the presentation mode and the sample groups change.

export type BuilderType = 'plate' | 'burger' | 'pizza' | 'shawarma' | 'cake' | 'drink' | 'generic'
export type GroupType = 'select' | 'text' | 'date'

export const BUILDER_TYPES: BuilderType[] = ['plate', 'burger', 'pizza', 'shawarma', 'cake', 'drink', 'generic']

export interface BuilderOption {
  id: string
  name: string
  priceMinor: number
  imageUrl: string | null
  available: boolean
  isDefault: boolean
}

export interface BuilderGroup {
  id: string
  name: string
  description?: string | null
  groupType: GroupType
  required: boolean
  multiple: boolean
  minSelect: number
  maxSelect: number
  options: BuilderOption[]
}

export interface BuilderProduct {
  id: string
  name: string
  description: string | null
  imageUrl: string | null
  priceMinor: number
  category: string | null
  builderType: BuilderType
  groups: BuilderGroup[]
}

export interface SelectionSnapshot {
  groupId: string
  groupName: string
  optionId?: string
  name: string
  priceMinor: number
  value?: string
}

export interface PriceResult {
  ok: boolean
  error?: string
  unitMinor: number
  snapshot: SelectionSnapshot[]
}

const PHOTO: Record<string, string> = {
  chips: '/images/photos/fries.webp',
  fries: '/images/photos/fries.webp',
  rice: '/images/photos/rice-stew.webp',
  salad: '/images/photos/salad.webp',
  naan: '/images/photos/bread.webp',
  bread: '/images/photos/bread.webp',
  vegetables: '/images/photos/salad.webp',
  coleslaw: '/images/photos/salad.webp',
  'onion rings': '/images/photos/fries.webp',
  soda: '/images/photos/soda.webp',
  juice: '/images/photos/shake.webp',
  water: '/images/photos/soda.webp',
  coffee: '/images/photos/coffee.webp',
  tea: '/images/photos/tea.webp',
  chicken: '/images/photos/wings.webp',
  beef: '/images/photos/nyama-choma.webp',
  'extra chicken': '/images/photos/wings.webp',
  cheese: '/images/photos/burger-stack.webp',
  cupcake: '/images/photos/cupcake.webp',
  'birthday cake': '/images/photos/birthday-cake.webp',
  cake: '/images/photos/cake.webp',
}

export function optionPhoto(name: string): string | null {
  return PHOTO[String(name ?? '').trim().toLowerCase()] ?? null
}

export function isBuilderType(value: unknown): value is BuilderType {
  return typeof value === 'string' && (BUILDER_TYPES as string[]).includes(value)
}

/** Resolves the visual mode from the restaurant category. */
export function builderTypeForCategory(category: string | null | undefined): BuilderType {
  const c = String(category ?? '').toLowerCase()
  if (c.includes('cake') || c.includes('bakery') || c.includes('pastry') || c.includes('bread')) return 'cake'
  if (c.includes('pizza')) return 'pizza'
  if (c.includes('burger')) return 'burger'
  if (c.includes('shawarma') || c.includes('wrap')) return 'shawarma'
  if (c.includes('cafe') || c.includes('café') || c.includes('coffee') || c.includes('beverage') || c.includes('juice') || c.includes('drink') || c.includes('dessert')) return 'drink'
  if (c.includes('chicken') || c.includes('nyama') || c.includes('bbq') || c.includes('choma') || c.includes('fish') || c.includes('seafood') || c.includes('restaurant') || c.includes('takeaway') || c.includes('fast food')) return 'plate'
  return 'plate'
}

/** A product-level choice overrides the category default; 'auto' follows it. */
export function resolveBuilderType(configured: string | null | undefined, category: string | null | undefined, productName = ''): BuilderType {
  if (isBuilderType(configured)) return configured
  const name = productName.toLowerCase()
  if (name.includes('burger')) return 'burger'
  if (name.includes('pizza')) return 'pizza'
  if (name.includes('cake')) return 'cake'
  if (name.includes('shawarma') || name.includes('wrap')) return 'shawarma'
  if (name.includes('coffee') || name.includes('tea') || name.includes('juice') || name.includes('soda') || name.includes('drink')) return 'drink'
  return builderTypeForCategory(category)
}

export function builderLabel(type: BuilderType): string {
  const labels: Record<BuilderType, string> = {
    plate: 'Plate builder',
    burger: 'Burger customiser',
    pizza: 'Pizza customiser',
    shawarma: 'Wrap customiser',
    cake: 'Cake & bakery customiser',
    drink: 'Drink & café customiser',
    generic: 'Product builder',
  }
  return labels[type]
}

/** Category-specific sample groups. Used for previews and as live defaults. */
export function defaultBuilderGroups(type: BuilderType): BuilderGroup[] {
  // Prices below are written in shillings and stored in minor units (cents).
  const opt = (id: string, name: string, priceShillings: number, extra: Partial<BuilderOption> = {}): BuilderOption => ({
    id,
    name,
    priceMinor: Math.round(priceShillings * 100),
    imageUrl: optionPhoto(name),
    available: true,
    isDefault: false,
    ...extra,
  })
  const group = (id: string, name: string, options: BuilderOption[], extra: Partial<BuilderGroup> = {}): BuilderGroup => ({
    id,
    name,
    groupType: 'select',
    required: false,
    multiple: true,
    minSelect: 0,
    maxSelect: Math.max(1, options.length),
    options,
    ...extra,
  })
  switch (type) {
    case 'burger':
      return [
        group('burger-size', 'Size', [opt('burger-size-single', 'Single', 0), opt('burger-size-double', 'Double', 250), opt('burger-size-triple', 'Triple', 450)], { multiple: false, maxSelect: 1 }),
        group('burger-patty', 'Patty', [opt('burger-patty-beef', 'Beef', 0), opt('burger-patty-chicken', 'Chicken', 0)], { multiple: false, maxSelect: 1 }),
        group('burger-addons', 'Add-ons', [opt('burger-addon-cheese', 'Cheese', 100), opt('burger-addon-patty', 'Extra patty', 250), opt('burger-addon-bacon', 'Bacon', 150)], { maxSelect: 4 }),
        group('burger-sides', 'Sides', [opt('burger-side-chips', 'Chips', 250), opt('burger-side-coleslaw', 'Coleslaw', 150), opt('burger-side-rings', 'Onion rings', 200)], { maxSelect: 3 }),
        group('burger-drinks', 'Drinks', [opt('burger-drink-soda', 'Soda', 100), opt('burger-drink-juice', 'Juice', 150), opt('burger-drink-water', 'Water', 80)], { maxSelect: 2 }),
        group('burger-sauces', 'Sauces', [opt('burger-sauce-ketchup', 'Ketchup', 20), opt('burger-sauce-mayo', 'Mayo', 20), opt('burger-sauce-bbq', 'BBQ', 50), opt('burger-sauce-chilli', 'Chilli', 30)], { maxSelect: 3 }),
      ]
    case 'pizza':
      return [
        group('pizza-size', 'Size', [opt('pizza-size-small', 'Small', 0), opt('pizza-size-medium', 'Medium', 300), opt('pizza-size-large', 'Large', 600)], { multiple: false, maxSelect: 1, required: true, minSelect: 1 }),
        group('pizza-crust', 'Crust', [opt('pizza-crust-classic', 'Classic', 0), opt('pizza-crust-thin', 'Thin', 100), opt('pizza-crust-stuffed', 'Stuffed crust', 200)], { multiple: false, maxSelect: 1 }),
        group('pizza-toppings', 'Toppings', [opt('pizza-top-cheese', 'Extra cheese', 150), opt('pizza-top-pepperoni', 'Pepperoni', 200), opt('pizza-top-mushroom', 'Mushroom', 120), opt('pizza-top-olives', 'Olives', 100), opt('pizza-top-chicken', 'Chicken', 250)], { maxSelect: 5 }),
        group('pizza-sides', 'Sides', [opt('pizza-side-garlic', 'Garlic bread', 180), opt('pizza-side-fries', 'Fries', 250), opt('pizza-side-salad', 'Salad', 150)], { maxSelect: 3 }),
        group('pizza-drinks', 'Drinks', [opt('pizza-drink-soda', 'Soda', 100), opt('pizza-drink-juice', 'Juice', 150), opt('pizza-drink-water', 'Water', 80)], { maxSelect: 3 }),
      ]
    case 'shawarma':
      return [
        group('shawarma-wrap', 'Wrap', [opt('shawarma-wrap-regular', 'Regular', 0), opt('shawarma-wrap-large', 'Large', 200)], { multiple: false, maxSelect: 1 }),
        group('shawarma-protein', 'Protein', [opt('shawarma-protein-chicken', 'Chicken', 0), opt('shawarma-protein-beef', 'Beef', 150)], { multiple: false, maxSelect: 1 }),
        group('shawarma-sauces', 'Sauces', [opt('shawarma-sauce-garlic', 'Garlic', 50), opt('shawarma-sauce-bbq', 'BBQ', 50), opt('shawarma-sauce-chilli', 'Chilli', 30)], { maxSelect: 3 }),
        group('shawarma-veg', 'Vegetables', [opt('shawarma-veg-lettuce', 'Lettuce', 0), opt('shawarma-veg-tomato', 'Tomato', 0), opt('shawarma-veg-onion', 'Onion', 0), opt('shawarma-veg-cabbage', 'Cabbage', 0)], { maxSelect: 4 }),
        group('shawarma-extras', 'Extras', [opt('shawarma-extra-meat', 'Extra meat', 250), opt('shawarma-extra-cheese', 'Cheese', 100), opt('shawarma-extra-fries', 'Fries', 250)], { maxSelect: 4 }),
        group('shawarma-drinks', 'Drinks', [opt('shawarma-drink-soda', 'Soda', 100), opt('shawarma-drink-juice', 'Juice', 150), opt('shawarma-drink-water', 'Water', 80)], { maxSelect: 2 }),
      ]
    case 'cake':
      return [
        group('cake-size', 'Size', [opt('cake-size-1kg', '1 kg', 0), opt('cake-size-15kg', '1.5 kg', 800), opt('cake-size-2kg', '2 kg', 1500)], { multiple: false, maxSelect: 1, required: true, minSelect: 1 }),
        group('cake-flavour', 'Flavour', [opt('cake-flavour-vanilla', 'Vanilla', 0), opt('cake-flavour-chocolate', 'Chocolate', 200), opt('cake-flavour-redvelvet', 'Red velvet', 300), opt('cake-flavour-marble', 'Marble', 250)], { multiple: false, maxSelect: 1, required: true, minSelect: 1 }),
        group('cake-tiers', 'Tiers', [opt('cake-tiers-1', '1 tier', 0), opt('cake-tiers-2', '2 tiers', 1500), opt('cake-tiers-3', '3 tiers', 3000)], { multiple: false, maxSelect: 1 }),
        group('cake-frosting', 'Frosting', [opt('cake-frosting-buttercream', 'Buttercream', 0), opt('cake-frosting-fondant', 'Fondant', 500), opt('cake-frosting-whipped', 'Whipped cream', 200)], { multiple: false, maxSelect: 1 }),
        group('cake-decor', 'Decorations', [opt('cake-decor-fruit', 'Fresh fruit', 300), opt('cake-decor-drip', 'Chocolate drip', 250), opt('cake-decor-photo', 'Edible photo', 400), opt('cake-decor-flowers', 'Flowers', 350)], { maxSelect: 4 }),
        { id: 'cake-inscription', name: 'Inscription', groupType: 'text', required: false, multiple: false, minSelect: 0, maxSelect: 1, options: [] },
        group('cake-theme', 'Theme', [opt('cake-theme-birthday', 'Birthday', 0), opt('cake-theme-wedding', 'Wedding', 300), opt('cake-theme-graduation', 'Graduation', 200), opt('cake-theme-corporate', 'Corporate', 200)], { multiple: false, maxSelect: 1 }),
        { id: 'cake-date', name: 'Collection or delivery date', groupType: 'date', required: false, multiple: false, minSelect: 0, maxSelect: 1, options: [] },
      ]
    case 'drink':
      return [
        group('drink-size', 'Size', [opt('drink-size-small', 'Small', 0), opt('drink-size-medium', 'Medium', 50), opt('drink-size-large', 'Large', 100)], { multiple: false, maxSelect: 1, required: true, minSelect: 1 }),
        group('drink-milk', 'Milk', [opt('drink-milk-dairy', 'Dairy', 0), opt('drink-milk-oat', 'Oat', 80), opt('drink-milk-almond', 'Almond', 80), opt('drink-milk-none', 'No milk', 0)], { multiple: false, maxSelect: 1 }),
        group('drink-flavour', 'Flavour', [opt('drink-flavour-vanilla', 'Vanilla', 50), opt('drink-flavour-caramel', 'Caramel', 50), opt('drink-flavour-hazelnut', 'Hazelnut', 50)], { maxSelect: 2 }),
        group('drink-sugar', 'Sugar level', [opt('drink-sugar-none', 'None', 0), opt('drink-sugar-low', 'Low', 0), opt('drink-sugar-normal', 'Normal', 0), opt('drink-sugar-extra', 'Extra', 0)], { multiple: false, maxSelect: 1 }),
        group('drink-ice', 'Ice level', [opt('drink-ice-none', 'None', 0), opt('drink-ice-less', 'Less', 0), opt('drink-ice-normal', 'Normal', 0), opt('drink-ice-extra', 'Extra', 0)], { multiple: false, maxSelect: 1 }),
        group('drink-addons', 'Add-ons', [opt('drink-addon-cream', 'Whipped cream', 50), opt('drink-addon-shot', 'Extra shot', 80), opt('drink-addon-syrup', 'Syrup', 40)], { maxSelect: 3 }),
      ]
    case 'plate':
    default:
      return [
        group('plate-sides', 'Sides', [opt('plate-side-chips', 'Chips', 250), opt('plate-side-rice', 'Rice', 200), opt('plate-side-salad', 'Salad', 150), opt('plate-side-naan', 'Naan', 100), opt('plate-side-veg', 'Vegetables', 120)], { maxSelect: 4 }),
        group('plate-drinks', 'Drinks', [opt('plate-drink-soda', 'Soda', 100), opt('plate-drink-juice', 'Juice', 150), opt('plate-drink-water', 'Water', 80)], { maxSelect: 3 }),
        group('plate-sauces', 'Sauces', [opt('plate-sauce-garlic', 'Garlic', 50), opt('plate-sauce-bbq', 'BBQ', 50), opt('plate-sauce-ketchup', 'Ketchup', 20), opt('plate-sauce-chilli', 'Chilli', 30), opt('plate-sauce-mint', 'Mint', 30)], { maxSelect: 3 }),
        group('plate-extras', 'Extras', [opt('plate-extra-cheese', 'Cheese', 100), opt('plate-extra-chicken', 'Extra chicken', 400), opt('plate-extra-portion', 'Extra portion', 200)], { maxSelect: 4 }),
      ]
  }
}

const CATEGORY_BASE_PRICE: Record<string, number> = {
  burger: 850,
  pizza: 1200,
  chicken: 1400,
  shawarma: 400,
  'nyama-choma': 1200,
  fish: 1100,
  restaurant: 700,
  bakery: 300,
  'cake-studio': 2500,
  pastry: 250,
  cafe: 350,
}

function nameBasePrice(name: string): number | null {
  const n = name.toLowerCase()
  if (n.includes('fries') || n.includes('chips')) return 250
  if (n.includes('soda') || n.includes('water')) return 100
  if (n.includes('salad')) return 150
  if (n.includes('coffee')) return 250
  if (n.includes('tea')) return 150
  if (n.includes('cupcake')) return 250
  if (n.includes('doughnut') || n.includes('donut')) return 120
  if (n.includes('bread')) return 120
  return null
}

export function demoBasePrice(category: string | null | undefined, name: string): number {
  const named = nameBasePrice(name)
  if (named != null) return named
  const key = String(category ?? '').toLowerCase()
  if (CATEGORY_BASE_PRICE[key]) return CATEGORY_BASE_PRICE[key]
  if (key.includes('cake')) return 2500
  if (key.includes('bakery') || key.includes('pastry')) return 300
  if (key.includes('cafe') || key.includes('coffee')) return 350
  if (key.includes('pizza')) return 1200
  if (key.includes('burger')) return 850
  if (key.includes('shawarma')) return 400
  if (key.includes('chicken')) return 1400
  return 700
}

function parsePriceMinor(price: unknown): number | null {
  if (typeof price === 'number' && Number.isFinite(price) && price > 0) return Math.round(price * 100)
  if (typeof price === 'string' && price.trim()) {
    const digits = price.replace(/[^\d.]/g, '')
    const n = Number(digits)
    if (digits && Number.isFinite(n) && n > 0) return Math.round(n * 100)
  }
  return null
}

/** Builds a deterministic demo menu from preview content for the preview builder. */
export function buildPreviewMenu(category: string, products: { name?: string; description?: string | null; price?: number | string | null; image?: string | null }[], photo: (category: string, name: string, index: number) => string): BuilderProduct[] {
  return products.slice(0, 8).map((product, index) => {
    const name = String(product?.name ?? 'Menu item').trim() || 'Menu item'
    const type = resolveBuilderType('auto', category, name)
    const priceMinor = parsePriceMinor(product?.price) ?? Math.round(demoBasePrice(category, name) * 100)
    return {
      id: `demo-${index}`,
      name,
      description: product?.description ?? null,
      imageUrl: typeof product?.image === 'string' && product.image ? product.image : photo(category, name, index),
      priceMinor,
      category: null,
      builderType: type,
      groups: defaultBuilderGroups(type).map((g) => ({ ...g, options: g.options.map((o) => ({ ...o })) })),
    }
  })
}

/**
 * Validates a selection against a product's groups and returns the authoritative
 * price. Both the live server and the preview demo use this function.
 */
export function priceSelection(product: { priceMinor: number; groups: BuilderGroup[] }, selectedOptionIds: string[], fields: Record<string, string> = {}): PriceResult {
  const groupsById = new Map(product.groups.map((g) => [g.id, g]))
  const optionsById = new Map<string, { group: BuilderGroup; option: BuilderOption }>()
  for (const g of product.groups) for (const o of g.options) optionsById.set(o.id, { group: g, option: o })

  const chosenByGroup = new Map<string, BuilderOption[]>()
  const seen = new Set<string>()
  for (const rawId of selectedOptionIds) {
    const id = String(rawId)
    if (seen.has(id)) continue
    seen.add(id)
    const found = optionsById.get(id)
    if (!found) return { ok: false, error: 'One of the selected options does not belong to this product.', unitMinor: product.priceMinor, snapshot: [] }
    if (!found.option.available) return { ok: false, error: `${found.option.name} is not available now.`, unitMinor: product.priceMinor, snapshot: [] }
    const list = chosenByGroup.get(found.group.id) ?? []
    list.push(found.option)
    chosenByGroup.set(found.group.id, list)
  }

  const snapshot: SelectionSnapshot[] = []
  let unitMinor = product.priceMinor
  for (const g of product.groups) {
    if (g.groupType === 'select') {
      const chosen = chosenByGroup.get(g.id) ?? []
      const max = Math.max(1, g.maxSelect)
      if (!g.multiple && chosen.length > 1) return { ok: false, error: `Choose only one option for ${g.name}.`, unitMinor: product.priceMinor, snapshot: [] }
      if (chosen.length > max) return { ok: false, error: `Choose at most ${max} option${max === 1 ? '' : 's'} for ${g.name}.`, unitMinor: product.priceMinor, snapshot: [] }
      if (chosen.length < g.minSelect) return { ok: false, error: `Choose at least ${g.minSelect} option${g.minSelect === 1 ? '' : 's'} for ${g.name}.`, unitMinor: product.priceMinor, snapshot: [] }
      if (g.required && chosen.length === 0) return { ok: false, error: `${g.name} is required.`, unitMinor: product.priceMinor, snapshot: [] }
      for (const o of chosen) {
        unitMinor += o.priceMinor
        snapshot.push({ groupId: g.id, groupName: g.name, optionId: o.id, name: o.name, priceMinor: o.priceMinor })
      }
    } else {
      const value = typeof fields[g.id] === 'string' ? fields[g.id].trim().slice(0, 200) : ''
      if (g.groupType === 'date' && value && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return { ok: false, error: `Enter a valid date for ${g.name}.`, unitMinor: product.priceMinor, snapshot: [] }
      }
      if (g.required && !value) return { ok: false, error: `${g.name} is required.`, unitMinor: product.priceMinor, snapshot: [] }
      if (value) snapshot.push({ groupId: g.id, groupName: g.name, name: g.name, priceMinor: 0, value })
    }
  }
  // Reject selections that target groups not attached to this product.
  for (const [groupId, list] of chosenByGroup) {
    if (!groupsById.has(groupId)) return { ok: false, error: 'One of the selected options does not belong to this product.', unitMinor: product.priceMinor, snapshot: [] }
    void list
  }
  return { ok: true, unitMinor, snapshot }
}

export function resolveSelectionInput(raw: any): { optionIds: string[]; fields: Record<string, string> } {
  const optionIds = Array.isArray(raw?.selectedOptions)
    ? raw.selectedOptions.map(String).filter(Boolean)
    : Array.isArray(raw?.customizations)
      ? raw.customizations.filter((x: any) => typeof x === 'string')
      : []
  const fields: Record<string, string> = {}
  if (raw?.fields && typeof raw.fields === 'object' && !Array.isArray(raw.fields)) {
    for (const [k, v] of Object.entries(raw.fields)) {
      if (typeof v === 'string') fields[String(k)] = v
    }
  } else if (Array.isArray(raw?.customizations)) {
    for (const entry of raw.customizations) {
      if (entry && typeof entry === 'object' && typeof entry.groupId === 'string' && typeof entry.value === 'string') {
        fields[entry.groupId] = entry.value
      }
    }
  }
  return { optionIds, fields }
}
