// Shared product-builder model used by the live website, the preview site and
// the server-side price validator. One engine covers every Forkfast category;
// only the presentation mode and the sample groups change.

export type BuilderType =
  | 'plate' | 'burger' | 'pizza' | 'shawarma' | 'chicken' | 'fish' | 'bbq'
  | 'cake' | 'drink' | 'dessert' | 'hotdog' | 'fries' | 'sandwich' | 'meal' | 'generic'
export type GroupType = 'select' | 'text' | 'date'
export type GroupPricingMode = 'fixed' | 'weight'

export const BUILDER_TYPES: BuilderType[] = [
  'plate', 'burger', 'pizza', 'shawarma', 'chicken', 'fish', 'bbq',
  'cake', 'drink', 'dessert', 'hotdog', 'fries', 'sandwich', 'meal', 'generic',
]

export interface BuilderOption {
  id: string
  name: string
  priceMinor: number
  imageUrl: string | null
  available: boolean
  isDefault: boolean
  /** Visual layer order configured by the merchant. Lower numbers render first. */
  layerOrder?: number
  /** Portion weight in grams. Used by weight-priced groups. */
  weightGrams?: number
}

export const AGREED_CATEGORIES = [
  'Burgers', 'Pizza', 'Shawarma and wraps', 'Chicken', 'Fish and Samaki', 'Fast food',
  'Nyama Choma and BBQ', 'Restaurants and takeaways', 'Bakeries', 'Cake studios', 'Cafés', 'Desserts',
] as const

export type HalfPortion = 'left' | 'right'
export interface HalfSelection {
  left?: string[]
  right?: string[]
}
export type HalfSelections = Record<string, HalfSelection>

export interface BuilderGroup {
  id: string
  name: string
  description?: string | null
  groupType: GroupType
  required: boolean
  multiple: boolean
  minSelect: number
  maxSelect: number
  /** True for pizza groups that can be split into left and right halves. */
  halfAndHalf?: boolean
  /** 'weight' treats option priceMinor as price per kg and scales by weightGrams. */
  pricingMode?: GroupPricingMode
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
  discountPercent?: number
}

export interface SelectionSnapshot {
  groupId: string
  groupName: string
  optionId?: string
  name: string
  priceMinor: number
  value?: string
  /** Set when the option covers only one half of a half-and-half pizza. */
  half?: HalfPortion
}

/** A topping on one half of a pizza costs half of its whole-pizza price. */
export function halfPortionPrice(priceMinor: number): number {
  return Math.round(Math.max(0, priceMinor) / 2)
}

/** Price charged for one option. Weight groups price per kg by weightGrams. */
export function optionChargeMinor(option: Pick<BuilderOption, 'priceMinor' | 'weightGrams'>, group: Pick<BuilderGroup, 'pricingMode'>): number {
  const base = Math.max(0, Number(option.priceMinor ?? 0))
  if (group.pricingMode === 'weight') {
    const grams = Math.max(0, Number(option.weightGrams ?? 0))
    if (!grams) return 0
    return Math.round((base * grams) / 1000)
  }
  return Math.round(base)
}

export interface PriceResult {
  ok: boolean
  error?: string
  unitMinor: number
  snapshot: SelectionSnapshot[]
  discountMinor?: number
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
  if (c.includes('cake')) return 'cake'
  if (c.includes('bakery') || c.includes('baker') || c.includes('pastry') || c.includes('bread')) return 'cake'
  if (c.includes('dessert')) return 'dessert'
  if (c.includes('pizza')) return 'pizza'
  if (c.includes('burger')) return 'burger'
  if (c.includes('shawarma') || c.includes('wrap')) return 'shawarma'
  if (c.includes('fish') || c.includes('samaki') || c.includes('seafood')) return 'fish'
  if (c.includes('nyama') || c.includes('choma') || c.includes('bbq') || c.includes('barbe')) return 'bbq'
  if (c.includes('chicken')) return 'chicken'
  if (c.includes('cafe') || c.includes('café') || c.includes('coffee') || c.includes('beverage') || c.includes('juice') || c.includes('drink')) return 'drink'
  if (c.includes('fast food') || c.includes('fastfood')) return 'meal'
  if (c.includes('restaurant') || c.includes('takeaway')) return 'plate'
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
  if (name.includes('hotdog') || name.includes('hot dog')) return 'hotdog'
  if (name.includes('loaded fries') || name.includes('fries') || name.includes('chips')) return 'fries'
  if (name.includes('sandwich')) return 'sandwich'
  if (name.includes('samaki') || name.includes('fish') || name.includes('tilapia')) return 'fish'
  if (name.includes('nyama') || name.includes('choma') || name.includes('bbq') || name.includes('grill')) return 'bbq'
  if (name.includes('chicken') || name.includes('wings')) return 'chicken'
  if (name.includes('ice cream') || name.includes('sundae') || name.includes('brownie') || name.includes('cheesecake') || name.includes('dessert') || name.includes('pastry') || name.includes('doughnut') || name.includes('cupcake')) return 'dessert'
  if (name.includes('meal') || name.includes('combo')) return 'meal'
  if (name.includes('coffee') || name.includes('tea') || name.includes('juice') || name.includes('soda') || name.includes('drink') || name.includes('shake')) return 'drink'
  return builderTypeForCategory(category)
}

export function builderLabel(type: BuilderType): string {
  const labels: Record<BuilderType, string> = {
    plate: 'Plate builder',
    burger: 'Burger builder',
    pizza: 'Pizza builder',
    shawarma: 'Shawarma & wrap builder',
    chicken: 'Chicken plate builder',
    fish: 'Fish & Samaki plate builder',
    bbq: 'Nyama Choma & BBQ platter builder',
    cake: 'Cake & bakery builder',
    drink: 'Juice & drinks builder',
    dessert: 'Dessert & bakery builder',
    hotdog: 'Hotdog builder',
    fries: 'Loaded fries builder',
    sandwich: 'Sandwich builder',
    meal: 'Meal combination builder',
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
        group('burger-toppings', 'Ingredients', [opt('burger-top-lettuce', 'Lettuce', 0), opt('burger-top-tomato', 'Tomato', 0), opt('burger-top-onion', 'Onion', 0), opt('burger-top-pickles', 'Pickles', 50), opt('burger-top-mushroom', 'Mushrooms', 100), opt('burger-top-egg', 'Egg', 80), opt('burger-top-extra-cheese', 'Extra cheese', 100)], { maxSelect: 7 }),
        group('burger-sides', 'Sides', [opt('burger-side-chips', 'Chips', 250), opt('burger-side-coleslaw', 'Coleslaw', 150), opt('burger-side-rings', 'Onion rings', 200)], { maxSelect: 3 }),
        group('burger-drinks', 'Drinks', [opt('burger-drink-soda', 'Soda', 100), opt('burger-drink-juice', 'Juice', 150), opt('burger-drink-water', 'Water', 80)], { maxSelect: 2 }),
        group('burger-sauces', 'Sauces', [opt('burger-sauce-ketchup', 'Ketchup', 20), opt('burger-sauce-mayo', 'Mayo', 20), opt('burger-sauce-bbq', 'BBQ', 50), opt('burger-sauce-chilli', 'Chilli', 30)], { maxSelect: 3 }),
      ]
    case 'pizza':
      return [
        group('pizza-size', 'Size', [opt('pizza-size-small', 'Small', 0), opt('pizza-size-medium', 'Medium', 300), opt('pizza-size-large', 'Large', 600)], { multiple: false, maxSelect: 1, required: true, minSelect: 1 }),
        group('pizza-crust', 'Crust', [opt('pizza-crust-classic', 'Classic', 0), opt('pizza-crust-thin', 'Thin', 100), opt('pizza-crust-stuffed', 'Stuffed crust', 200)], { multiple: false, maxSelect: 1 }),
        group('pizza-toppings', 'Toppings', [opt('pizza-top-cheese', 'Extra cheese', 150), opt('pizza-top-pepperoni', 'Pepperoni', 200), opt('pizza-top-beef', 'Beef', 250), opt('pizza-top-mushroom', 'Mushroom', 120), opt('pizza-top-onion', 'Onion', 80), opt('pizza-top-tomato', 'Tomato', 80), opt('pizza-top-olives', 'Olives', 100), opt('pizza-top-green-pepper', 'Green pepper', 90), opt('pizza-top-chicken', 'Chicken', 250)], { maxSelect: 5, halfAndHalf: true }),
        group('pizza-sides', 'Sides', [opt('pizza-side-garlic', 'Garlic bread', 180), opt('pizza-side-fries', 'Fries', 250), opt('pizza-side-salad', 'Salad', 150)], { maxSelect: 3 }),
        group('pizza-drinks', 'Drinks', [opt('pizza-drink-soda', 'Soda', 100), opt('pizza-drink-juice', 'Juice', 150), opt('pizza-drink-water', 'Water', 80)], { maxSelect: 3 }),
      ]
    case 'shawarma':
      return [
        group('shawarma-wrap', 'Wrap', [opt('shawarma-wrap-regular', 'Regular', 0), opt('shawarma-wrap-large', 'Large', 200)], { multiple: false, maxSelect: 1 }),
        group('shawarma-protein', 'Protein', [opt('shawarma-protein-chicken', 'Chicken', 0), opt('shawarma-protein-beef', 'Beef', 150), opt('shawarma-protein-mixed', 'Mixed meat', 200)], { multiple: false, maxSelect: 1 }),
        group('shawarma-sauces', 'Sauces', [opt('shawarma-sauce-garlic', 'Garlic', 50), opt('shawarma-sauce-bbq', 'BBQ', 50), opt('shawarma-sauce-chilli', 'Chilli', 30)], { maxSelect: 3 }),
        group('shawarma-veg', 'Vegetables', [opt('shawarma-veg-lettuce', 'Lettuce', 0), opt('shawarma-veg-tomato', 'Tomato', 0), opt('shawarma-veg-onion', 'Onion', 0), opt('shawarma-veg-cabbage', 'Cabbage', 0), opt('shawarma-veg-pickles', 'Pickles', 50)], { maxSelect: 5 }),
        group('shawarma-extras', 'Extras', [opt('shawarma-extra-meat', 'Extra meat', 250), opt('shawarma-extra-cheese', 'Cheese', 100), opt('shawarma-extra-fries', 'Fries', 250)], { maxSelect: 4 }),
        group('shawarma-drinks', 'Drinks', [opt('shawarma-drink-soda', 'Soda', 100), opt('shawarma-drink-juice', 'Juice', 150), opt('shawarma-drink-water', 'Water', 80)], { maxSelect: 2 }),
      ]
    case 'cake':
      return [
        group('cake-layers', 'Layers', [opt('cake-layers-1', '1 layer', 0), opt('cake-layers-2', '2 layers', 400), opt('cake-layers-3', '3 layers', 800), opt('cake-layers-4', '4 layers', 1200)], { multiple: false, maxSelect: 1 }),
        group('cake-filling', 'Filling', [opt('cake-filling-vanilla', 'Vanilla cream', 0), opt('cake-filling-chocolate', 'Chocolate ganache', 150), opt('cake-filling-strawberry', 'Strawberry', 150), opt('cake-filling-caramel', 'Caramel', 180)], { multiple: false, maxSelect: 1 }),
        group('cake-colour', 'Colour', [opt('cake-colour-white', 'White', 0), opt('cake-colour-chocolate', 'Chocolate', 100), opt('cake-colour-red', 'Red', 150), opt('cake-colour-gold', 'Gold', 250)], { multiple: false, maxSelect: 1 }),
        group('cake-size', 'Size', [opt('cake-size-1kg', '1 kg', 0), opt('cake-size-15kg', '1.5 kg', 800), opt('cake-size-2kg', '2 kg', 1500)], { multiple: false, maxSelect: 1, required: true, minSelect: 1 }),
        group('cake-flavour', 'Flavour', [opt('cake-flavour-vanilla', 'Vanilla', 0), opt('cake-flavour-chocolate', 'Chocolate', 200), opt('cake-flavour-redvelvet', 'Red velvet', 300), opt('cake-flavour-marble', 'Marble', 250)], { multiple: false, maxSelect: 1, required: true, minSelect: 1 }),
        group('cake-tiers', 'Tiers', [opt('cake-tiers-1', '1 tier', 0), opt('cake-tiers-2', '2 tiers', 1500), opt('cake-tiers-3', '3 tiers', 3000)], { multiple: false, maxSelect: 1 }),
        group('cake-frosting', 'Frosting', [opt('cake-frosting-buttercream', 'Buttercream', 0), opt('cake-frosting-fondant', 'Fondant', 500), opt('cake-frosting-whipped', 'Whipped cream', 200)], { multiple: false, maxSelect: 1 }),
        group('cake-decor', 'Decorations', [opt('cake-decor-fruit', 'Fresh fruit', 300), opt('cake-decor-drip', 'Chocolate drip', 250), opt('cake-decor-photo', 'Edible photo', 400), opt('cake-decor-flowers', 'Flowers', 350)], { maxSelect: 4 }),
        { id: 'cake-inscription', name: 'Inscription', groupType: 'text', required: false, multiple: false, minSelect: 0, maxSelect: 1, options: [] },
        group('cake-theme', 'Theme', [opt('cake-theme-birthday', 'Birthday', 0), opt('cake-theme-wedding', 'Wedding', 300), opt('cake-theme-graduation', 'Graduation', 200), opt('cake-theme-corporate', 'Corporate', 200)], { multiple: false, maxSelect: 1 }),
        { id: 'cake-reference', name: 'Reference image link or file name', groupType: 'text', required: false, multiple: false, minSelect: 0, maxSelect: 1, options: [] },
        { id: 'cake-date', name: 'Collection or delivery date', groupType: 'date', required: false, multiple: false, minSelect: 0, maxSelect: 1, options: [] },
      ]
    case 'drink':
      return [
        group('drink-size', 'Size', [opt('drink-size-small', 'Small', 0), opt('drink-size-medium', 'Medium', 50), opt('drink-size-large', 'Large', 100)], { multiple: false, maxSelect: 1, required: true, minSelect: 1 }),
        group('drink-milk', 'Milk', [opt('drink-milk-dairy', 'Dairy', 0), opt('drink-milk-oat', 'Oat', 80), opt('drink-milk-almond', 'Almond', 80), opt('drink-milk-none', 'No milk', 0)], { multiple: false, maxSelect: 1 }),
        group('drink-flavour', 'Flavour', [opt('drink-flavour-vanilla', 'Vanilla', 50), opt('drink-flavour-caramel', 'Caramel', 50), opt('drink-flavour-hazelnut', 'Hazelnut', 50)], { maxSelect: 2 }),
        group('drink-sugar', 'Sugar level', [opt('drink-sugar-none', 'None', 0), opt('drink-sugar-low', 'Low', 0), opt('drink-sugar-normal', 'Normal', 0), opt('drink-sugar-extra', 'Extra', 0)], { multiple: false, maxSelect: 1 }),
        group('drink-ice', 'Ice level', [opt('drink-ice-none', 'None', 0), opt('drink-ice-less', 'Less', 0), opt('drink-ice-normal', 'Normal', 0), opt('drink-ice-extra', 'Extra', 0)], { multiple: false, maxSelect: 1 }),
        group('drink-fruit', 'Fruit', [opt('drink-fruit-lemon', 'Lemon', 30), opt('drink-fruit-mango', 'Mango', 50), opt('drink-fruit-strawberry', 'Strawberry', 50), opt('drink-fruit-passion', 'Passion', 40), opt('drink-fruit-orange', 'Orange', 40), opt('drink-fruit-watermelon', 'Watermelon', 40)], { maxSelect: 3 }),
        group('drink-addons', 'Add-ons', [opt('drink-addon-cream', 'Whipped cream', 50), opt('drink-addon-shot', 'Extra shot', 80), opt('drink-addon-syrup', 'Syrup', 40), opt('drink-addon-cream-top', 'Cream topping', 40)], { maxSelect: 4 }),
        group('drink-garnish', 'Garnish', [opt('drink-garnish-mint', 'Mint', 20), opt('drink-garnish-umbrella', 'Cocktail umbrella', 20), opt('drink-garnish-whipped', 'Whipped cream', 50)], { maxSelect: 2 }),
      ]
    case 'chicken':
      return [
        group('chicken-portion', 'Portion', [opt('chicken-portion-quarter', 'Quarter chicken', 0), opt('chicken-portion-half', 'Half chicken', 450), opt('chicken-portion-whole', 'Whole chicken', 850)], { multiple: false, maxSelect: 1 }),
        group('chicken-sides', 'Sides', [opt('chicken-side-chips', 'Chips', 250), opt('chicken-side-salad', 'Salad', 150), opt('chicken-side-ugali', 'Ugali', 100), opt('chicken-side-rice', 'Rice', 200), opt('chicken-side-coleslaw', 'Coleslaw', 150)], { maxSelect: 3 }),
        group('chicken-sauces', 'Sauces', [opt('chicken-sauce-garlic', 'Garlic', 50), opt('chicken-sauce-bbq', 'BBQ', 50), opt('chicken-sauce-chilli', 'Chilli', 30), opt('chicken-sauce-ketchup', 'Ketchup', 20)], { maxSelect: 3 }),
        group('chicken-extras', 'Extras', [opt('chicken-extra-cheese', 'Cheese', 100), opt('chicken-extra-pickles', 'Pickles', 50), opt('chicken-extra-onion', 'Onion', 40)], { maxSelect: 4 }),
        group('chicken-drinks', 'Drinks', [opt('chicken-drink-soda', 'Soda', 100), opt('chicken-drink-juice', 'Juice', 150), opt('chicken-drink-water', 'Water', 80)], { maxSelect: 2 }),
      ]
    case 'fish':
      return [
        group('fish-type', 'Fish type', [opt('fish-type-tilapia', 'Tilapia', 0), opt('fish-type-perch', 'Nile perch', 300), opt('fish-type-catfish', 'Catfish', 200), opt('fish-type-sardine', 'Sardine', 100)], { multiple: false, maxSelect: 1 }),
        group('fish-cut', 'Whole or fillet', [opt('fish-cut-whole', 'Whole fish', 0), opt('fish-cut-fillet', 'Fillet', 100)], { multiple: false, maxSelect: 1 }),
        group('fish-weight', 'Weight', [opt('fish-weight-250', '250 g', 1200, { weightGrams: 250 }), opt('fish-weight-500', '500 g', 1200, { weightGrams: 500 }), opt('fish-weight-750', '750 g', 1200, { weightGrams: 750 }), opt('fish-weight-1000', '1 kg', 1200, { weightGrams: 1000 })], { multiple: false, maxSelect: 1, pricingMode: 'weight' }),
        group('fish-prep', 'Preparation', [opt('fish-prep-fried', 'Fried', 0), opt('fish-prep-grilled', 'Grilled', 100), opt('fish-prep-stewed', 'Stewed', 150)], { multiple: false, maxSelect: 1 }),
        group('fish-spice', 'Spice level', [opt('fish-spice-mild', 'Mild', 0), opt('fish-spice-medium', 'Medium', 0), opt('fish-spice-hot', 'Hot', 30)], { multiple: false, maxSelect: 1 }),
        group('fish-sides', 'Accompaniments', [opt('fish-side-ugali', 'Ugali', 100), opt('fish-side-chips', 'Chips', 250), opt('fish-side-rice', 'Rice', 200), opt('fish-side-kachumbari', 'Kachumbari', 120), opt('fish-side-vegetables', 'Vegetables', 150)], { maxSelect: 4 }),
        group('fish-sauces', 'Sauces', [opt('fish-sauce-garlic', 'Garlic', 50), opt('fish-sauce-chilli', 'Chilli', 30), opt('fish-sauce-tamarind', 'Tamarind', 40)], { maxSelect: 3 }),
      ]
    case 'bbq':
      return [
        group('bbq-meat', 'Meat', [opt('bbq-meat-beef', 'Beef', 0), opt('bbq-meat-goat', 'Goat', 100), opt('bbq-meat-chicken', 'Chicken', 0), opt('bbq-meat-mixed', 'Mixed platter', 400)], { maxSelect: 4 }),
        group('bbq-weight', 'Weight', [opt('bbq-weight-250', '250 g', 2000, { weightGrams: 250 }), opt('bbq-weight-500', '500 g', 2000, { weightGrams: 500 }), opt('bbq-weight-1000', '1 kg', 2000, { weightGrams: 1000 })], { multiple: false, maxSelect: 1, pricingMode: 'weight' }),
        group('bbq-sides', 'Sides', [opt('bbq-side-ugali', 'Ugali', 100), opt('bbq-side-kachumbari', 'Kachumbari', 120), opt('bbq-side-chips', 'Chips', 250), opt('bbq-side-rice', 'Rice', 200), opt('bbq-side-salad', 'Salad', 150)], { maxSelect: 4 }),
        group('bbq-sauces', 'Sauces', [opt('bbq-sauce-bbq', 'BBQ', 50), opt('bbq-sauce-chilli', 'Chilli', 30), opt('bbq-sauce-garlic', 'Garlic', 50)], { maxSelect: 3 }),
      ]
    case 'dessert':
      return [
        group('dessert-base', 'Dessert', [opt('dessert-base-icecream', 'Ice cream', 0), opt('dessert-base-brownie', 'Brownie', 100), opt('dessert-base-cheesecake', 'Cheesecake', 200), opt('dessert-base-pastry', 'Pastry', 0)], { multiple: false, maxSelect: 1 }),
        group('dessert-flavour', 'Flavour', [opt('dessert-flavour-vanilla', 'Vanilla', 0), opt('dessert-flavour-chocolate', 'Chocolate', 80), opt('dessert-flavour-strawberry', 'Strawberry', 80), opt('dessert-flavour-mango', 'Mango', 80)], { multiple: false, maxSelect: 1 }),
        group('dessert-scoops', 'Scoops', [opt('dessert-scoops-1', '1 scoop', 0), opt('dessert-scoops-2', '2 scoops', 150), opt('dessert-scoops-3', '3 scoops', 300)], { multiple: false, maxSelect: 1 }),
        group('dessert-toppings', 'Sauces & toppings', [opt('dessert-top-chocolate', 'Chocolate sauce', 80), opt('dessert-top-caramel', 'Caramel sauce', 80), opt('dessert-top-sprinkles', 'Sprinkles', 50), opt('dessert-top-nuts', 'Nuts', 80), opt('dessert-top-fruit', 'Fresh fruit', 100), opt('dessert-top-cream', 'Whipped cream', 60)], { maxSelect: 5 }),
      ]
    case 'hotdog':
      return [
        group('hotdog-size', 'Size', [opt('hotdog-size-regular', 'Regular', 0), opt('hotdog-size-jumbo', 'Jumbo', 150)], { multiple: false, maxSelect: 1 }),
        group('hotdog-sausage', 'Sausage', [opt('hotdog-sausage-beef', 'Beef', 0), opt('hotdog-sausage-chicken', 'Chicken', 0)], { multiple: false, maxSelect: 1 }),
        group('hotdog-toppings', 'Toppings', [opt('hotdog-top-onion', 'Crispy onions', 50), opt('hotdog-top-cheese', 'Cheese', 100), opt('hotdog-top-pickles', 'Pickles', 50), opt('hotdog-top-jalapeno', 'Jalapeños', 50)], { maxSelect: 4 }),
        group('hotdog-sauces', 'Sauces', [opt('hotdog-sauce-mustard', 'Mustard', 20), opt('hotdog-sauce-ketchup', 'Ketchup', 20), opt('hotdog-sauce-chilli', 'Chilli', 30)], { maxSelect: 3 }),
      ]
    case 'fries':
      return [
        group('fries-size', 'Size', [opt('fries-size-regular', 'Regular', 0), opt('fries-size-large', 'Large', 150)], { multiple: false, maxSelect: 1 }),
        group('fries-toppings', 'Toppings', [opt('fries-top-cheese', 'Cheese', 150), opt('fries-top-beef', 'Beef', 250), opt('fries-top-chicken', 'Chicken', 200), opt('fries-top-bacon', 'Bacon', 180)], { maxSelect: 4 }),
        group('fries-sauces', 'Sauces', [opt('fries-sauce-ketchup', 'Ketchup', 20), opt('fries-sauce-mayo', 'Mayo', 30), opt('fries-sauce-chilli', 'Chilli', 30)], { maxSelect: 3 }),
      ]
    case 'sandwich':
      return [
        group('sandwich-bread', 'Bread', [opt('sandwich-bread-white', 'White bread', 0), opt('sandwich-bread-brown', 'Brown bread', 20)], { multiple: false, maxSelect: 1 }),
        group('sandwich-fillings', 'Fillings', [opt('sandwich-fill-chicken', 'Chicken', 0), opt('sandwich-fill-beef', 'Beef', 150), opt('sandwich-fill-cheese', 'Cheese', 100), opt('sandwich-fill-egg', 'Egg', 80), opt('sandwich-fill-tuna', 'Tuna', 200)], { maxSelect: 3 }),
        group('sandwich-veg', 'Vegetables', [opt('sandwich-veg-lettuce', 'Lettuce', 0), opt('sandwich-veg-tomato', 'Tomato', 0), opt('sandwich-veg-onion', 'Onion', 0), opt('sandwich-veg-pickles', 'Pickles', 50)], { maxSelect: 4 }),
        group('sandwich-sauces', 'Sauces', [opt('sandwich-sauce-mayo', 'Mayo', 30), opt('sandwich-sauce-mustard', 'Mustard', 20), opt('sandwich-sauce-chilli', 'Chilli', 30)], { maxSelect: 3 }),
      ]
    case 'meal':
      return [
        group('meal-main', 'Main', [opt('meal-main-chicken', 'Chicken', 0), opt('meal-main-beef', 'Beef', 150), opt('meal-main-fish', 'Fish', 200), opt('meal-main-sausage', 'Sausage', 100)], { multiple: false, maxSelect: 1 }),
        group('meal-sides', 'Sides', [opt('meal-side-chips', 'Chips', 250), opt('meal-side-rice', 'Rice', 200), opt('meal-side-salad', 'Salad', 150), opt('meal-side-ugali', 'Ugali', 100)], { maxSelect: 4 }),
        group('meal-drinks', 'Drinks', [opt('meal-drink-soda', 'Soda', 100), opt('meal-drink-juice', 'Juice', 150), opt('meal-drink-water', 'Water', 80)], { maxSelect: 2 }),
        group('meal-sauces', 'Sauces', [opt('meal-sauce-garlic', 'Garlic', 50), opt('meal-sauce-bbq', 'BBQ', 50), opt('meal-sauce-chilli', 'Chilli', 30)], { maxSelect: 2 }),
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
export function priceSelection(product: { priceMinor: number; groups: BuilderGroup[]; discountPercent?: number }, selectedOptionIds: string[], fields: Record<string, string> = {}, halves: HalfSelections = {}): PriceResult {
  const groupsById = new Map(product.groups.map((g) => [g.id, g]))
  const optionsById = new Map<string, { group: BuilderGroup; option: BuilderOption }>()
  for (const g of product.groups) for (const o of g.options) optionsById.set(o.id, { group: g, option: o })
  const fail = (error: string): PriceResult => ({ ok: false, error, unitMinor: product.priceMinor, snapshot: [] })

  const chosenByGroup = new Map<string, BuilderOption[]>()
  const seen = new Set<string>()
  for (const rawId of selectedOptionIds) {
    const id = String(rawId)
    if (seen.has(id)) continue
    seen.add(id)
    const found = optionsById.get(id)
    if (!found) return fail('One of the selected options does not belong to this product.')
    if (!found.option.available) return fail(`${found.option.name} is not available now.`)
    const list = chosenByGroup.get(found.group.id) ?? []
    list.push(found.option)
    chosenByGroup.set(found.group.id, list)
  }

  // Validate half-and-half selections before pricing. Each entry is keyed by
  // the group id and lists the option ids chosen for the left and right half.
  const halfByGroup = new Map<string, { left: BuilderOption[]; right: BuilderOption[] }>()
  for (const [groupId, raw] of Object.entries(halves ?? {})) {
    const g = groupsById.get(groupId)
    if (!g) return fail('One of the selected options does not belong to this product.')
    if (g.groupType !== 'select' || !g.halfAndHalf) return fail(`Half-and-half is not available for ${g.name}.`)
    const leftIds = Array.isArray(raw?.left) ? raw.left.map(String) : []
    const rightIds = Array.isArray(raw?.right) ? raw.right.map(String) : []
    if (!leftIds.length && !rightIds.length) continue
    if ((chosenByGroup.get(g.id) ?? []).length) return fail(`Choose ${g.name} for the whole pizza or for each half, not both.`)
    const max = Math.max(1, g.maxSelect)
    if (leftIds.length > max) return fail(`Choose at most ${max} option${max === 1 ? '' : 's'} for the left half of ${g.name}.`)
    if (rightIds.length > max) return fail(`Choose at most ${max} option${max === 1 ? '' : 's'} for the right half of ${g.name}.`)
    const groupOptions = new Map(g.options.map((o) => [o.id, o]))
    const seenHalf = new Set<string>()
    const left: BuilderOption[] = []
    const right: BuilderOption[] = []
    for (const [ids, target] of [[leftIds, left], [rightIds, right]] as const) {
      for (const id of ids) {
        const option = groupOptions.get(id)
        if (!option) return fail(`One of the selected options does not belong to ${g.name}.`)
        if (!option.available) return fail(`${option.name} is not available now.`)
        if (seenHalf.has(id)) return fail(`${option.name} can only be on one half. Choose it for the whole pizza to get it on both halves.`)
        seenHalf.add(id)
        target.push(option)
      }
    }
    halfByGroup.set(g.id, { left, right })
  }

  const snapshot: SelectionSnapshot[] = []
  let unitMinor = product.priceMinor
  for (const g of product.groups) {
    if (g.groupType === 'select') {
      const halvesForGroup = halfByGroup.get(g.id)
      if (halvesForGroup) {
        const chosenHalf = [...halvesForGroup.left, ...halvesForGroup.right]
        if (g.required && chosenHalf.length === 0) return fail(`${g.name} is required.`)
        if (chosenHalf.length < g.minSelect) return fail(`Choose at least ${g.minSelect} option${g.minSelect === 1 ? '' : 's'} for ${g.name}.`)
        for (const half of ['left', 'right'] as const) {
          for (const o of halvesForGroup[half]) {
            const priceMinor = halfPortionPrice(optionChargeMinor(o, g))
            unitMinor += priceMinor
            snapshot.push({ groupId: g.id, groupName: g.name, optionId: o.id, name: o.name, priceMinor, half })
          }
        }
        continue
      }
      const chosen = chosenByGroup.get(g.id) ?? []
      const max = Math.max(1, g.maxSelect)
      if (!g.multiple && chosen.length > 1) return fail(`Choose only one option for ${g.name}.`)
      if (chosen.length > max) return fail(`Choose at most ${max} option${max === 1 ? '' : 's'} for ${g.name}.`)
      if (chosen.length < g.minSelect) return fail(`Choose at least ${g.minSelect} option${g.minSelect === 1 ? '' : 's'} for ${g.name}.`)
      if (g.required && chosen.length === 0) return fail(`${g.name} is required.`)
      for (const o of chosen) {
        const priceMinor = optionChargeMinor(o, g)
        unitMinor += priceMinor
        snapshot.push({ groupId: g.id, groupName: g.name, optionId: o.id, name: o.name, priceMinor })
      }
    } else {
      const value = typeof fields[g.id] === 'string' ? fields[g.id].trim().slice(0, 200) : ''
      if (g.groupType === 'date' && value && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return fail(`Enter a valid date for ${g.name}.`)
      }
      if (g.required && !value) return fail(`${g.name} is required.`)
      if (value) snapshot.push({ groupId: g.id, groupName: g.name, name: g.name, priceMinor: 0, value })
    }
  }
  // Reject selections that target groups not attached to this product.
  for (const groupId of chosenByGroup.keys()) {
    if (!groupsById.has(groupId)) return fail('One of the selected options does not belong to this product.')
  }
  for (const groupId of halfByGroup.keys()) {
    if (!groupsById.has(groupId)) return fail('One of the selected options does not belong to this product.')
  }
  const pct = Math.max(0, Math.min(90, Number(product.discountPercent ?? 0)))
  const discountMinor = pct > 0 ? Math.round((unitMinor * pct) / 100) : 0
  return { ok: true, unitMinor: unitMinor - discountMinor, discountMinor, snapshot }
}

export function resolveSelectionInput(raw: any): { optionIds: string[]; fields: Record<string, string>; halves: HalfSelections } {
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
  const halves: HalfSelections = {}
  if (raw?.halves && typeof raw.halves === 'object' && !Array.isArray(raw.halves)) {
    for (const [groupId, value] of Object.entries(raw.halves)) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue
      const entry = value as { left?: unknown; right?: unknown }
      const left = Array.isArray(entry.left) ? entry.left.map(String).filter(Boolean) : []
      const right = Array.isArray(entry.right) ? entry.right.map(String).filter(Boolean) : []
      if (left.length || right.length) halves[String(groupId)] = { left, right }
    }
  }
  return { optionIds, fields, halves }
}

// ---------------------------------------------------------------------------
// Visual assembly engine. One pure function turns a validated selection into
// an ordered list of visual layers. The browser renders these layers and the
// server tests use the same plan, so pricing and visuals never drift apart.

export interface VisualLayer {
  id: string
  optionId?: string
  groupId?: string
  groupName?: string
  name: string
  kind: string
  slot: string
  order: number
  priceMinor: number
  half?: HalfPortion
  imageUrl?: string | null
  weightGrams?: number
  style?: Record<string, string | number>
}

export interface AssemblyPlan {
  ok: boolean
  error?: string
  visualType: BuilderType
  layers: VisualLayer[]
  sequence: string[]
  summary: string[]
  heightUnits: number
  unitMinor: number
  discountMinor: number
}

export interface AssemblyProduct {
  name?: string
  priceMinor?: number
  builderType?: BuilderType
  groups?: BuilderGroup[]
  discountPercent?: number
}

function nameRole(raw: string): string {
  const n = String(raw ?? '').toLowerCase()
  if (/sauce|mayo|ketchup|mustard|chilli|chili|garlic|tamarind|caramel|ganache|syrup|bbq/.test(n)) return 'sauce'
  if (/cheese/.test(n)) return 'cheese'
  if (/extra patty|second patty/.test(n)) return 'extra-patty'
  if (/patty|beef|chicken|mixed meat|meat|sausage|pepperoni|bacon|tuna|egg/.test(n) && !/extra cheese/.test(n)) {
    if (/egg/.test(n)) return 'egg'
    if (/sausage/.test(n)) return 'sausage'
    return 'meat'
  }
  if (/lettuce/.test(n)) return 'lettuce'
  if (/tomato/.test(n)) return 'tomato'
  if (/onion/.test(n)) return 'onion'
  if (/pickle/.test(n)) return 'pickle'
  if (/mushroom/.test(n)) return 'mushroom'
  if (/bacon/.test(n)) return 'bacon'
  if (/cabbage|coleslaw/.test(n)) return 'vegetable'
  if (/salad|kachumbari|vegetable|veg/.test(n)) return 'salad'
  if (/chips|fries/.test(n)) return 'chips'
  if (/ugali/.test(n)) return 'ugali'
  if (/rice|pilau/.test(n)) return 'rice'
  if (/soda|juice|water|drink|shake/.test(n)) return 'drink'
  if (/ice/.test(n)) return 'ice'
  if (/milk|dairy|oat|almond/.test(n)) return 'milk'
  if (/cream/.test(n)) return 'cream'
  if (/fruit|mango|lemon|strawberry|passion|orange|watermelon/.test(n)) return 'fruit'
  if (/bread|bun/.test(n)) return 'bread'
  if (/fish|samaki|tilapia|perch|catfish|sardine/.test(n)) return 'fish'
  if (/flavour|flavor|vanilla|chocolate|red velvet|marble|hazelnut/.test(n)) return 'flavour'
  return 'ingredient'
}

function optionMeta(product: AssemblyProduct, entry: SelectionSnapshot): { option?: BuilderOption; group?: BuilderGroup } {
  for (const g of product.groups ?? []) {
    if (entry.groupId && g.id !== entry.groupId) continue
    for (const o of g.options) {
      if (entry.optionId && o.id === entry.optionId) return { option: o, group: g }
    }
  }
  for (const g of product.groups ?? []) {
    for (const o of g.options) {
      if (entry.optionId && o.id === entry.optionId) return { option: o, group: g }
    }
  }
  return {}
}

function numberFromName(name: string, fallback: number): number {
  const m = String(name ?? '').match(/\d+/)
  if (!m) return fallback
  const n = Number(m[0])
  return Number.isFinite(n) && n > 0 ? n : fallback
}

/** Builds the ordered visual layers for a validated selection snapshot. */
export function buildAssemblyPlan(product: AssemblyProduct, snapshot: SelectionSnapshot[], fields: Record<string, string> = {}): AssemblyPlan {
  const type = product.builderType ?? resolveBuilderType('auto', null, product.name ?? '')
  const productName = String(product.name ?? 'Your order')
  const entries = snapshot.filter((s) => s.optionId)
  const textEntries = snapshot.filter((s) => !s.optionId && s.value)
  const layers: VisualLayer[] = []
  let seq = 0
  const add = (layer: Omit<VisualLayer, 'id' | 'order'> & { order: number }): VisualLayer => {
    const full: VisualLayer = { ...layer, id: layer.optionId ? `${layer.kind}:${layer.optionId}${layer.half ? ':' + layer.half : ''}` : `${layer.kind}:${seq}` }
    layers.push(full)
    seq += 1
    return full
  }
  const entryMeta = entries.map((entry) => ({ entry, ...optionMeta(product, entry) }))
  const optionCharge = (entry: SelectionSnapshot, group?: BuilderGroup, option?: BuilderOption) => {
    if (entry.half) return halfPortionPrice(entry.priceMinor)
    if (group && option) return optionChargeMinor(option, group)
    return entry.priceMinor
  }

  if (type === 'burger') {
    add({ name: 'Bottom bun', kind: 'bun-bottom', slot: 'stack', order: 10, priceMinor: 0 })
    const hasExtraPatty = entryMeta.some(({ entry }) => /extra patty|second patty/i.test(entry.name))
    for (const { entry, group, option } of entryMeta) {
      const gname = `${entry.groupName} ${entry.name}`.toLowerCase()
      if (/\bsize\b/.test(entry.groupName.toLowerCase())) continue
      const role = nameRole(entry.name)
      if (/chips|fries/.test(entry.name.toLowerCase())) {
        add({ name: entry.name, kind: 'side', slot: 'side', order: 110, priceMinor: optionCharge(entry, group, option), imageUrl: option?.imageUrl ?? null })
        continue
      }
      if (/soda|juice|water/.test(entry.name.toLowerCase())) {
        add({ name: entry.name, kind: 'drink', slot: 'drink', order: 120, priceMinor: optionCharge(entry, group, option), imageUrl: option?.imageUrl ?? null })
        continue
      }
      let kind = role
      let order = 75
      if (role === 'meat' || role === 'sausage') { kind = 'patty'; order = /extra patty|second patty/.test(entry.name.toLowerCase()) ? 80 : 20 }
      else if (role === 'extra-patty') { kind = 'patty'; order = 80 }
      else if (role === 'cheese') order = hasExtraPatty && /extra cheese/.test(entry.name.toLowerCase()) ? 90 : 30
      else if (role === 'lettuce') order = 40
      else if (role === 'tomato') order = 50
      else if (role === 'onion') order = 60
      else if (role === 'pickle') order = 65
      else if (role === 'mushroom') order = 66
      else if (role === 'egg') order = 67
      else if (role === 'bacon') order = 68
      else if (role === 'sauce') order = 70
      else if (role === 'bread') continue
      else order = 75 + seq * 0.001
      add({ name: entry.name, kind, slot: order >= 80 && order < 100 ? 'extra' : 'stack', order, priceMinor: optionCharge(entry, group, option), imageUrl: option?.imageUrl ?? null, optionId: entry.optionId, groupId: entry.groupId, groupName: entry.groupName })
      void gname
    }
    add({ name: 'Top bun', kind: 'bun-top', slot: 'top', order: 200, priceMinor: 0 })
  } else if (type === 'pizza') {
    add({ name: 'Pizza base', kind: 'pizza-base', slot: 'base', order: 10, priceMinor: 0 })
    add({ name: 'Tomato sauce', kind: 'pizza-sauce', slot: 'base', order: 20, priceMinor: 0 })
    add({ name: 'Mozzarella cheese', kind: 'pizza-cheese', slot: 'base', order: 30, priceMinor: 0 })
    for (const { entry, group, option } of entryMeta) {
      const g = String(entry.groupName ?? '').toLowerCase()
      if (/size|crust|side|drink/.test(g)) continue
      const role = nameRole(entry.name)
      const kind = role === 'cheese' ? 'pizza-extra-cheese' : role === 'meat' || role === 'sausage' || role === 'bacon' ? 'pizza-meat' : role === 'sauce' ? 'pizza-sauce' : role === 'ingredient' ? 'pizza-topping' : 'pizza-veg'
      const order = kind === 'pizza-meat' ? 40 : kind === 'pizza-veg' ? 50 : kind === 'pizza-topping' ? 60 : kind === 'pizza-extra-cheese' ? 80 : 45
      add({ name: entry.name, kind, slot: entry.half ? `half-${entry.half}` : 'whole', order: order + seq * 0.01, priceMinor: optionCharge(entry, group, option), imageUrl: option?.imageUrl ?? null, optionId: entry.optionId, groupId: entry.groupId, groupName: entry.groupName, half: entry.half })
    }
  } else if (type === 'shawarma') {
    add({ name: 'Open wrap bread', kind: 'wrap-open', slot: 'wrap', order: 10, priceMinor: 0 })
    for (const { entry, group, option } of entryMeta) {
      const g = String(entry.groupName ?? '').toLowerCase()
      if (/wrap/.test(g) || /side/.test(g) || /drink/.test(g)) {
        if (/drink|side/.test(g)) add({ name: entry.name, kind: 'side', slot: 'side', order: 110, priceMinor: optionCharge(entry, group, option), imageUrl: option?.imageUrl ?? null })
        continue
      }
      const role = nameRole(entry.name)
      const kind = role === 'cheese' ? 'cheese' : role === 'meat' || role === 'sausage' || role === 'fish' ? 'meat' : role === 'sauce' ? 'sauce' : role === 'salad' || role === 'lettuce' || role === 'tomato' || role === 'onion' || role === 'pickle' || role === 'vegetable' ? 'vegetable' : 'filling'
      const order = kind === 'meat' ? 20 : kind === 'cheese' ? 30 : kind === 'vegetable' ? 40 : kind === 'sauce' ? 50 : 60
      add({ name: entry.name, kind, slot: 'wrap', order: order + seq * 0.01, priceMinor: optionCharge(entry, group, option), imageUrl: option?.imageUrl ?? null, optionId: entry.optionId, groupId: entry.groupId, groupName: entry.groupName })
    }
    add({ name: 'Wrap folded', kind: 'wrap-fold', slot: 'wrap', order: 200, priceMinor: 0 })
  } else if (type === 'cake') {
    const tiersEntry = entryMeta.find(({ entry }) => /tier/i.test(entry.groupName) || /tier/i.test(entry.name))
    const layersEntry = entryMeta.find(({ entry }) => /layer/i.test(entry.groupName))
    const fillingEntry = entryMeta.find(({ entry }) => /filling/i.test(entry.groupName))
    const frostingEntry = entryMeta.find(({ entry }) => /frosting/i.test(entry.groupName))
    const tiers = Math.max(1, Math.min(4, tiersEntry ? numberFromName(tiersEntry.entry.name, 1) : 1))
    const perTier = Math.max(1, Math.min(5, layersEntry ? numberFromName(layersEntry.entry.name, 1) : 1))
    let order = 10
    for (let tier = 0; tier < tiers; tier += 1) {
      for (let l = 0; l < perTier; l += 1) {
        add({ name: `Cake layer ${l + 1}${tiers > 1 ? ` · tier ${tier + 1}` : ''}`, kind: 'cake-layer', slot: `tier-${tier}`, order, priceMinor: 0, style: { tier, layer: l } })
        order += 10
        if (fillingEntry && (l < perTier - 1 || (perTier === 1 && tier === 0 && false))) {
          add({ name: fillingEntry.entry.name, kind: 'filling', slot: `tier-${tier}`, order: order - 5, priceMinor: optionCharge(fillingEntry.entry, fillingEntry.group, fillingEntry.option) })
        }
      }
      if (tier < tiers - 1) order += 5
    }
    if (fillingEntry && perTier === 1) {
      add({ name: fillingEntry.entry.name, kind: 'filling', slot: 'tier-0', order: 15, priceMinor: optionCharge(fillingEntry.entry, fillingEntry.group, fillingEntry.option) })
    }
    add({ name: frostingEntry ? frostingEntry.entry.name : 'Frosting', kind: 'frosting', slot: 'frosting', order: order + 10, priceMinor: frostingEntry ? optionCharge(frostingEntry.entry, frostingEntry.group, frostingEntry.option) : 0 })
    for (const { entry, group, option } of entryMeta) {
      const g = `${entry.groupName} ${entry.name}`.toLowerCase()
      if (/decor|fruit|drip|flower|photo/.test(g)) add({ name: entry.name, kind: 'decoration', slot: 'top', order: 300 + seq, priceMinor: optionCharge(entry, group, option), imageUrl: option?.imageUrl ?? null, optionId: entry.optionId })
    }
    const inscription = textEntries.find((s) => /inscription/i.test(s.groupName) || /inscription/i.test(s.name))?.value ?? fields['cake-inscription'] ?? ''
    if (inscription) add({ name: inscription, kind: 'inscription', slot: 'front', order: 400, priceMinor: 0 })
    const reference = textEntries.find((s) => /reference/i.test(s.groupName))?.value ?? fields['cake-reference'] ?? ''
    if (reference) add({ name: reference, kind: 'reference', slot: 'label', order: 410, priceMinor: 0 })
  } else if (type === 'drink') {
    add({ name: 'Empty glass', kind: 'glass', slot: 'glass', order: 0, priceMinor: 0 })
    add({ name: productName, kind: 'liquid', slot: 'liquid', order: 10, priceMinor: 0 })
    for (const { entry, group, option } of entryMeta) {
      const g = `${entry.groupName} ${entry.name}`.toLowerCase()
      const role = /fruit|mango|lemon|strawberry|passion|orange|watermelon/.test(g) ? 'fruit' : /flavour|flavor|vanilla|caramel|hazelnut/.test(g) ? 'flavour' : /milk|dairy|oat|almond|cream/.test(g) ? 'milk' : /ice/.test(g) ? 'ice' : /garnish|mint|umbrella|whipped/.test(g) ? 'garnish' : /addon|shot|syrup|cream/.test(g) ? 'topping' : /sugar/.test(g) ? 'sugar' : /size/.test(g) ? 'style' : 'topping'
      if (role === 'milk' && /none|no milk/.test(entry.name.toLowerCase())) continue
      if (role === 'ice') {
        const cubes = /none/.test(entry.name.toLowerCase()) ? 0 : /less/.test(entry.name.toLowerCase()) ? 2 : /extra/.test(entry.name.toLowerCase()) ? 6 : 4
        if (!cubes) continue
        add({ name: entry.name, kind: 'ice', slot: 'ice', order: 50 + seq * 0.01, priceMinor: optionCharge(entry, group, option), style: { cubes } })
        continue
      }
      if (role === 'style' || role === 'sugar') continue
      const order = role === 'fruit' ? 20 : role === 'flavour' ? 30 : role === 'milk' ? 40 : role === 'topping' ? 60 : 70
      add({ name: entry.name, kind: role, slot: role, order: order + seq * 0.01, priceMinor: optionCharge(entry, group, option), imageUrl: option?.imageUrl ?? null, optionId: entry.optionId })
    }
  } else if (type === 'dessert') {
    const lowerName = productName.toLowerCase()
    const subtype = /cone/.test(lowerName) ? 'cone' : /brownie/.test(lowerName) ? 'brownie' : /cheesecake/.test(lowerName) ? 'cheesecake' : /pastry|croissant|doughnut|cupcake|bread|bakery/.test(lowerName) ? 'pastry' : 'cup'
    add({ name: subtype === 'cone' ? 'Cone' : subtype === 'brownie' ? 'Brownie' : subtype === 'cheesecake' ? 'Cheesecake slice' : subtype === 'pastry' ? productName : 'Cup', kind: subtype, slot: 'base', order: 0, priceMinor: 0, style: { subtype } })
    const scoopEntry = entryMeta.find(({ entry }) => /scoop/i.test(entry.groupName))
    const flavourEntry = entryMeta.find(({ entry }) => /flavour|flavor/i.test(entry.groupName))
    const scoops = subtype === 'brownie' || subtype === 'cheesecake' || subtype === 'pastry' ? 0 : Math.max(1, scoopEntry ? numberFromName(scoopEntry.entry.name, 1) : 1)
    for (let i = 0; i < scoops; i += 1) {
      add({ name: flavourEntry ? flavourEntry.entry.name : `Scoop ${i + 1}`, kind: 'scoop', slot: 'stack', order: 10 + i * 10, priceMinor: 0, style: { scoop: i } })
    }
    for (const { entry, group, option } of entryMeta) {
      const g = `${entry.groupName} ${entry.name}`.toLowerCase()
      if (/scoop|flavour|flavor/.test(entry.groupName.toLowerCase())) continue
      const isSauce = /sauce|drizzle|caramel|chocolate sauce/.test(g)
      add({ name: entry.name, kind: isSauce ? 'dessert-sauce' : 'dessert-topping', slot: isSauce ? 'sauce' : 'top', order: (isSauce ? 50 : 60) + seq * 0.01, priceMinor: optionCharge(entry, group, option), imageUrl: option?.imageUrl ?? null, optionId: entry.optionId, groupName: entry.groupName })
    }
  } else if (type === 'hotdog') {
    add({ name: 'Bun bottom', kind: 'bun-bottom', slot: 'stack', order: 10, priceMinor: 0 })
    for (const { entry, group, option } of entryMeta) {
      if (/size/i.test(entry.groupName)) continue
      const role = nameRole(entry.name)
      const kind = role === 'sausage' || role === 'meat' ? 'sausage' : role === 'cheese' ? 'cheese' : role === 'sauce' ? 'sauce' : 'topping'
      const order = kind === 'sausage' ? 20 : kind === 'cheese' ? 30 : kind === 'topping' ? 40 : 50
      add({ name: entry.name, kind, slot: kind === 'sausage' ? 'stack' : kind === 'sauce' ? 'sauce' : 'stack', order: order + seq * 0.01, priceMinor: optionCharge(entry, group, option), imageUrl: option?.imageUrl ?? null, optionId: entry.optionId })
    }
    add({ name: 'Bun top', kind: 'bun-top', slot: 'top', order: 200, priceMinor: 0 })
  } else if (type === 'fries') {
    add({ name: 'Fries', kind: 'fries', slot: 'base', order: 10, priceMinor: 0 })
    for (const { entry, group, option } of entryMeta) {
      if (/size/i.test(entry.groupName)) continue
      const role = nameRole(entry.name)
      const kind = role === 'cheese' ? 'fries-cheese' : role === 'sauce' ? 'sauce' : 'fries-topping'
      const order = kind === 'fries-cheese' ? 20 : kind === 'fries-topping' ? 30 : 50
      add({ name: entry.name, kind, slot: 'top', order: order + seq * 0.01, priceMinor: optionCharge(entry, group, option), imageUrl: option?.imageUrl ?? null, optionId: entry.optionId })
    }
  } else if (type === 'sandwich') {
    add({ name: 'Bread bottom', kind: 'bread-bottom', slot: 'stack', order: 10, priceMinor: 0 })
    for (const { entry, group, option } of entryMeta) {
      if (/bread/i.test(entry.groupName)) continue
      const role = nameRole(entry.name)
      const kind = role === 'cheese' ? 'cheese' : role === 'meat' || role === 'fish' || role === 'egg' ? 'filling' : role === 'sauce' ? 'sauce' : 'vegetable'
      const order = kind === 'filling' ? 20 : kind === 'cheese' ? 30 : kind === 'vegetable' ? 40 : 50
      add({ name: entry.name, kind, slot: 'stack', order: order + seq * 0.01, priceMinor: optionCharge(entry, group, option), imageUrl: option?.imageUrl ?? null, optionId: entry.optionId })
    }
    add({ name: 'Bread top', kind: 'bread-top', slot: 'top', order: 200, priceMinor: 0 })
  } else {
    const plateType = type === 'fish' || type === 'bbq' || type === 'chicken' || type === 'meal' || type === 'plate'
    add({ name: type === 'bbq' ? 'Platter' : plateType ? 'Plate' : 'Item', kind: type === 'bbq' ? 'platter' : plateType ? 'plate' : 'item', slot: plateType ? 'plate' : 'base', order: 0, priceMinor: 0 })
    let mainName = productName
    if (type === 'fish') {
      const fishEntry = entryMeta.find(({ entry }) => /fish type|fish-type/i.test(entry.groupName) || /tilapia|perch|catfish|sardine/i.test(entry.name))
      if (fishEntry) mainName = fishEntry.entry.name
      add({ name: mainName, kind: 'fish', slot: 'main', order: 10, priceMinor: 0 })
    } else if (type === 'chicken') {
      const portion = entryMeta.find(({ entry }) => /portion/i.test(entry.groupName))
      if (portion) mainName = portion.entry.name
      add({ name: mainName, kind: 'chicken', slot: 'main', order: 10, priceMinor: 0 })
    } else if (type === 'bbq') {
      const meats = entryMeta.filter(({ entry }) => /meat/i.test(entry.groupName) && !/weight/i.test(entry.groupName))
      for (const m of meats) add({ name: m.entry.name, kind: 'meat', slot: 'grill', order: 20 + seq * 0.01, priceMinor: optionCharge(m.entry, m.group, m.option), imageUrl: m.option?.imageUrl ?? null, optionId: m.entry.optionId })
      if (!meats.length) add({ name: mainName, kind: 'meat', slot: 'grill', order: 20, priceMinor: 0 })
    } else if (type === 'meal') {
      const main = entryMeta.find(({ entry }) => /meal-main|main/i.test(entry.groupName))
      add({ name: main ? main.entry.name : mainName, kind: 'main', slot: 'main', order: 10, priceMinor: main ? optionCharge(main.entry, main.group, main.option) : 0, imageUrl: main?.option?.imageUrl ?? null, optionId: main?.entry.optionId })
    } else {
      add({ name: mainName, kind: 'main', slot: 'main', order: 10, priceMinor: 0 })
    }
    const sideSlots = ['left', 'right', 'top', 'bottom']
    let sideIndex = 0
    for (const { entry, group, option } of entryMeta) {
      const g = `${entry.groupName}`.toLowerCase()
      if (type === 'fish' && /fish type|fish-type/i.test(g)) continue
      if (type === 'chicken' && /portion/i.test(g)) continue
      if (type === 'bbq' && /meat/i.test(g) && !/weight/i.test(g)) continue
      if (type === 'meal' && /meal-main|main/i.test(g)) continue
      const role = nameRole(entry.name)
      if (role === 'fish' && type === 'fish') continue
      let kind = role
      let slot = 'side'
      if (type === 'fish' && /fish-cut/i.test(g)) { kind = 'fish-style'; slot = 'style' }
      else if (type === 'fish' && /fish-prep/i.test(g)) { kind = 'prep'; slot = 'style' }
      else if (type === 'fish' && /fish-spice/i.test(g)) { kind = 'spice'; slot = 'style' }
      else if (/weight/i.test(g)) { kind = 'weight'; slot = 'label' }
      else if (role === 'drink') { kind = 'drink'; slot = 'drink' }
      else if (role === 'sauce') { kind = 'sauce'; slot = 'bottom' }
      else if (role === 'chips') { kind = 'side-chips'; slot = 'right' }
      else if (role === 'ugali') { kind = 'side-ugali'; slot = 'top' }
      else if (role === 'rice') { kind = 'side-rice'; slot = 'top' }
      else if (role === 'salad' || role === 'vegetable' || role === 'lettuce' || role === 'tomato' || role === 'onion' || role === 'pickle') { kind = 'side-salad'; slot = 'left' }
      else if (role === 'cheese') { kind = 'side-cheese'; slot = sideSlots[sideIndex++ % sideSlots.length] }
      else { kind = role === 'ingredient' ? 'side' : role; slot = sideSlots[sideIndex++ % sideSlots.length] }
      add({ name: entry.name, kind, slot, order: 30 + seq * 0.01, priceMinor: optionCharge(entry, group, option), imageUrl: option?.imageUrl ?? null, optionId: entry.optionId, groupId: entry.groupId, groupName: entry.groupName, weightGrams: option?.weightGrams, style: option?.weightGrams ? { weightGrams: option.weightGrams } : undefined })
    }
  }

  for (const text of textEntries) {
    if (type === 'cake') continue
    add({ name: typeof text.value === 'string' ? text.value : text.name, kind: 'text', slot: 'label', order: 500, priceMinor: 0, groupId: text.groupId, groupName: text.groupName, style: { field: text.groupId } })
  }

  const sorted = layers.slice().sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
  const stackKinds: Record<string, number> = { 'bun-bottom': 0.8, 'bun-top': 0.8, patty: 1.2, cheese: 0.3, lettuce: 0.2, tomato: 0.2, onion: 0.15, pickle: 0.1, mushroom: 0.15, egg: 0.4, bacon: 0.3, sauce: 0.1, sausage: 1.0, 'bread-bottom': 0.6, 'bread-top': 0.6, 'cake-layer': 1.0, filling: 0.25, frosting: 0.1, scoop: 0.8 }
  const heightUnits = Math.round(sorted.reduce((sum, l) => sum + (stackKinds[l.kind] ?? (l.slot === 'stack' || l.slot === 'extra' || l.kind === 'topping' ? 0.15 : 0)), 0) * 100) / 100
  const snapshotPrice = snapshot.reduce((sum, s) => sum + (s.priceMinor ?? 0), 0)
  void snapshotPrice
  return {
    ok: true,
    visualType: type,
    layers: sorted,
    sequence: sorted.map((l) => l.kind),
    summary: sorted.map((l) => l.name + (l.half ? ` (${l.half} half)` : '')),
    heightUnits,
    unitMinor: Number(product.priceMinor ?? 0),
    discountMinor: 0,
  }
}

/** Validates a selection and returns both the price and the visual plan. */
export function planForSelection(product: AssemblyProduct & { groups: BuilderGroup[] }, selectedOptionIds: string[], fields: Record<string, string> = {}, halves: HalfSelections = {}): AssemblyPlan {
  const priced = priceSelection({ priceMinor: product.priceMinor ?? 0, groups: product.groups, discountPercent: product.discountPercent }, selectedOptionIds, fields, halves)
  if (!priced.ok) {
    return { ok: false, error: priced.error, visualType: product.builderType ?? resolveBuilderType('auto', null, product.name ?? ''), layers: [], sequence: [], summary: [], heightUnits: 0, unitMinor: priced.unitMinor, discountMinor: 0 }
  }
  const plan = buildAssemblyPlan(product, priced.snapshot, fields)
  return { ...plan, unitMinor: priced.unitMinor, discountMinor: priced.discountMinor ?? 0 }
}
