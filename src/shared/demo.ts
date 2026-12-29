export const DEMO_THEMES = [
  { key: 'deep-green-gold', label: 'Deep Green + Golden Yellow', primary: '#104a2f', accent: '#f7c32e' },
  { key: 'deep-red-gold', label: 'Deep Red + Warm Gold', primary: '#8b1a1a', accent: '#d4a017' },
  { key: 'navy-amber', label: 'Navy + Amber', primary: '#1e3a5f', accent: '#f59e0b' },
  { key: 'chocolate-sand', label: 'Chocolate + Sand', primary: '#5a3825', accent: '#d9c2a3' },
  { key: 'charcoal-flame', label: 'Charcoal + Flame Orange', primary: '#2b2b2b', accent: '#ff6a00' },
  { key: 'deep-teal-citrus', label: 'Deep Teal + Citrus', primary: '#0f5e5e', accent: '#f5b700' },
] as const
export type DemoThemeKey = (typeof DEMO_THEMES)[number]['key']

// Rule: every category preview uses the main My Restaurant burger site layout and
// motion by default. The category changes the hero picture (and menu content).
// Customers can still pick any of the colour themes below, and the choice sticks.
export const DEMO_STYLE_THEME: DemoThemeKey = 'deep-green-gold'

export const DEMO_CATEGORIES = [
  { key: 'burger', label: 'Burger restaurant', recommendedTheme: 'deep-green-gold', lockedTheme: true },
  { key: 'pizza', label: 'Pizza restaurant', recommendedTheme: 'deep-green-gold', lockedTheme: false },
  { key: 'chicken', label: 'Chicken / fast food', recommendedTheme: 'deep-green-gold', lockedTheme: false },
  { key: 'shawarma', label: 'Shawarma', recommendedTheme: 'deep-green-gold', lockedTheme: false },
  { key: 'nyama-choma', label: 'Nyama choma / BBQ', recommendedTheme: 'deep-green-gold', lockedTheme: false },
  { key: 'fish', label: 'Fish / seafood', recommendedTheme: 'deep-green-gold', lockedTheme: false },
  { key: 'restaurant', label: 'Restaurant / takeaway', recommendedTheme: 'deep-green-gold', lockedTheme: false },
  { key: 'bakery', label: 'Bakery', recommendedTheme: 'deep-green-gold', lockedTheme: false },
  { key: 'cake-studio', label: 'Cake studio', recommendedTheme: 'deep-green-gold', lockedTheme: false },
  { key: 'pastry', label: 'Pastry / cupcake / doughnut', recommendedTheme: 'deep-green-gold', lockedTheme: false },
  { key: 'cafe', label: 'Café / dessert', recommendedTheme: 'deep-green-gold', lockedTheme: false },
] as const
export type DemoCategoryKey = (typeof DEMO_CATEGORIES)[number]['key']

export interface DemoProduct {
  name: string
  description: string
  price: number | null
  image: string | null
}

export interface DemoContent {
  businessName: string
  category: DemoCategoryKey
  tagline: string
  heroImage: string | null
  about: string
  products: DemoProduct[]
  contactPhone: string | null
  location: string | null
  deliveryNote: string
  customCakeForm: boolean
}

export const CATEGORY_PRODUCTS: Record<DemoCategoryKey, DemoProduct[]> = {
  burger: [
    { name: 'Classic Beef Burger', description: 'Beef patty, lettuce, tomato and sauce.', price: null, image: null },
    { name: 'Chicken Burger', description: 'Crispy chicken fillet with mayo.', price: null, image: null },
    { name: 'Fries', description: 'Golden crispy fries.', price: null, image: null },
    { name: 'Soda', description: 'Chilled soft drink.', price: null, image: null },
  ],
  pizza: [
    { name: 'Margherita (Medium)', description: 'Tomato, mozzarella and basil.', price: null, image: null },
    { name: 'Pepperoni (Large)', description: 'Pepperoni and cheese.', price: null, image: null },
    { name: 'Garlic Bread', description: 'Toasted garlic bread.', price: null, image: null },
  ],
  chicken: [
    { name: 'Chicken Combo', description: 'Fried chicken with fries and drink.', price: null, image: null },
    { name: 'Chicken Pieces (4)', description: 'Crispy chicken portions.', price: null, image: null },
    { name: 'Fries', description: 'Golden crispy fries.', price: null, image: null },
  ],
  shawarma: [
    { name: 'Chicken Shawarma', description: 'Wrapped chicken with sauce.', price: null, image: null },
    { name: 'Beef Shawarma', description: 'Wrapped beef with sauce.', price: null, image: null },
    { name: 'Fries', description: 'Golden crispy fries.', price: null, image: null },
  ],
  'nyama-choma': [
    { name: 'Nyama Choma (500g)', description: 'Grilled meat served with kachumbari.', price: null, image: null },
    { name: 'Chips', description: 'Crispy chips.', price: null, image: null },
    { name: 'Soda', description: 'Chilled soft drink.', price: null, image: null },
  ],
  fish: [
    { name: 'Fried Tilapia', description: 'Whole fried tilapia served with chips or ugali.', price: null, image: null },
    { name: 'Grilled Fish', description: 'Charcoal-grilled fish with kachumbari.', price: null, image: null },
    { name: 'Fish Fingers', description: 'Crispy fish fingers with dipping sauce.', price: null, image: null },
  ],
  restaurant: [
    { name: 'House Special', description: 'Chef special of the day.', price: null, image: null },
    { name: 'Rice and Stew', description: 'Steamed rice with stew.', price: null, image: null },
    { name: 'Soda', description: 'Chilled soft drink.', price: null, image: null },
  ],
  bakery: [
    { name: 'Fresh Bread', description: 'Freshly baked bread.', price: null, image: null },
    { name: 'Pastry', description: 'Buttery pastry.', price: null, image: null },
    { name: 'Cake Slice', description: 'Slice of cake.', price: null, image: null },
  ],
  'cake-studio': [
    { name: 'Birthday Cake (1kg)', description: 'Custom decorated birthday cake.', price: null, image: null },
    { name: 'Wedding Cake (tiered)', description: 'Multi-tier celebration cake.', price: null, image: null },
  ],
  pastry: [
    { name: 'Cupcake', description: 'Decorated cupcake.', price: null, image: null },
    { name: 'Doughnut', description: 'Glazed doughnut.', price: null, image: null },
    { name: 'Pastry Box', description: 'Assorted pastries.', price: null, image: null },
  ],
  cafe: [
    { name: 'Coffee', description: 'Freshly brewed coffee.', price: null, image: null },
    { name: 'Tea', description: 'Hot tea.', price: null, image: null },
    { name: 'Snack', description: 'Light snack.', price: null, image: null },
    { name: 'Dessert', description: 'Sweet dessert.', price: null, image: null },
  ],
}

export const DEMO_HERO_PHOTOS: Record<DemoCategoryKey, string> = {
  burger: '/images/photos/burger-stack.webp',
  pizza: '/images/photos/pizza-board.webp',
  chicken: '/images/photos/chicken-bowl.webp',
  shawarma: '/images/photos/chicken-shawarma.webp',
  'nyama-choma': '/images/photos/nyama-choma.webp',
  fish: '/images/photos/fish-grilled.webp',
  restaurant: '/images/photos/pilau.webp',
  bakery: '/images/photos/bread.webp',
  'cake-studio': '/images/photos/birthday-cake.webp',
  pastry: '/images/photos/pastries.webp',
  cafe: '/images/photos/coffee.webp',
}

export const DEMO_CATEGORY_PHOTOS: Record<DemoCategoryKey, string[]> = {
  burger: ['/images/photos/burger.webp', '/images/photos/chicken-burger.webp', '/images/photos/fries.webp', '/images/photos/soda.webp'],
  pizza: ['/images/photos/pizza-margherita.webp', '/images/photos/pizza-pepperoni.webp', '/images/photos/pizza-board.webp', '/images/photos/soda.webp'],
  chicken: ['/images/photos/wings.webp', '/images/photos/chicken-bowl.webp', '/images/photos/fries.webp', '/images/photos/soda.webp'],
  shawarma: ['/images/photos/chicken-shawarma.webp', '/images/photos/beef-shawarma.webp', '/images/photos/fries.webp', '/images/photos/soda.webp'],
  'nyama-choma': ['/images/photos/nyama-choma.webp', '/images/photos/fries.webp', '/images/photos/soda.webp'],
  fish: ['/images/photos/fish-fried-tilapia.webp', '/images/photos/fish-grilled.webp', '/images/photos/fish-fingers.webp'],
  restaurant: ['/images/photos/pilau.webp', '/images/photos/rice-stew.webp', '/images/photos/soda.webp'],
  bakery: ['/images/photos/bread.webp', '/images/photos/croissant.webp', '/images/photos/cake.webp'],
  'cake-studio': ['/images/photos/birthday-cake.webp', '/images/photos/wedding-cake.webp'],
  pastry: ['/images/photos/cupcake.webp', '/images/photos/doughnut.webp', '/images/photos/pastries.webp'],
  cafe: ['/images/photos/coffee.webp', '/images/photos/tea.webp', '/images/photos/samosa.webp', '/images/photos/cake.webp'],
}

// Product-name to photo mapping. This is data, not keyword matching: add an
// entry here (or to a category photo list above) to change a preview photo.
export const DEMO_PRODUCT_PHOTOS: Record<string, string> = {}

export function demoPhotoForProduct(category: string, name: string | null | undefined, index = 0): string {
  const key = String(name ?? '').trim().toLowerCase()
  if (key && DEMO_PRODUCT_PHOTOS[key]) return DEMO_PRODUCT_PHOTOS[key]
  const photos = DEMO_CATEGORY_PHOTOS[category as DemoCategoryKey]
  if (Array.isArray(photos) && typeof photos[index] === 'string' && photos[index]) return photos[index]
  return DEMO_HERO_PHOTOS[category as DemoCategoryKey] ?? DEMO_HERO_PHOTOS.restaurant
}

// Populate product-level photos from the category photo lists above.
for (const [category, products] of Object.entries(CATEGORY_PRODUCTS)) {
  products.forEach((product, index) => {
    if (!product.image) product.image = demoPhotoForProduct(category, product.name, index)
  })
}

// Common product labels used by research-generated previews.
const RESEARCH_PRODUCT_PHOTOS: Record<string, string> = {
  'shawarma': '/images/photos/chicken-shawarma.webp',
  'beef shawarma': '/images/photos/beef-shawarma.webp',
  'burgers': '/images/photos/burger.webp',
  'chips / fries': '/images/photos/fries.webp',
  'fried chicken': '/images/photos/wings.webp',
  'grilled chicken': '/images/photos/chicken-bowl.webp',
  'pizza': '/images/photos/pizza-pepperoni.webp',
  'nyama choma': '/images/photos/nyama-choma.webp',
  'cakes': '/images/photos/birthday-cake.webp',
  'cupcakes': '/images/photos/cupcake.webp',
  'pastries': '/images/photos/pastries.webp',
  'doughnuts': '/images/photos/doughnut.webp',
  'bread': '/images/photos/bread.webp',
  'rice dishes': '/images/photos/rice-stew.webp',
  'pilau': '/images/photos/pilau.webp',
  'chicken': '/images/photos/chicken-bowl.webp',
  'drinks and juices': '/images/photos/shake.webp',
  'coffee and tea': '/images/photos/coffee.webp',
  'fish dishes': '/images/photos/fish-fried-tilapia.webp',
  'chapati and wraps': '/images/photos/wrap.webp',
  'desserts': '/images/photos/cake.webp',
  'fish': '/images/photos/fish-fried-tilapia.webp',
  'grilled fish': '/images/photos/fish-grilled.webp',
  'fish fingers': '/images/photos/fish-fingers.webp',
  'burger': '/images/photos/burger.webp',
  'cake': '/images/photos/cake.webp',
  'fries': '/images/photos/fries.webp',
  'soda': '/images/photos/soda.webp',
  'tilapia': '/images/photos/fish-fried-tilapia.webp',
  'samosa': '/images/photos/samosa.webp',
  'tea': '/images/photos/tea.webp',
  'coffee': '/images/photos/coffee.webp',
}
for (const [name, photo] of Object.entries(RESEARCH_PRODUCT_PHOTOS)) {
  DEMO_PRODUCT_PHOTOS[name] = photo
}

export function recommendedTheme(category: string): DemoThemeKey {
  const found = DEMO_CATEGORIES.find((c) => c.key === category)
  return (found?.recommendedTheme ?? DEMO_STYLE_THEME) as DemoThemeKey
}

export function isLockedTheme(category: string): boolean {
  const found = DEMO_CATEGORIES.find((c) => c.key === category)
  return Boolean(found?.lockedTheme)
}

export function themeByKey(key: string): (typeof DEMO_THEMES)[number] | undefined {
  return DEMO_THEMES.find((t) => t.key === key)
}
