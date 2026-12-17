export const DEMO_THEMES = [
  { key: 'deep-green-gold', label: 'Deep Green + Golden Yellow', primary: '#1f6f43', accent: '#f4c430' },
  { key: 'deep-red-gold', label: 'Deep Red + Warm Gold', primary: '#8b1a1a', accent: '#d4a017' },
  { key: 'navy-amber', label: 'Navy + Amber', primary: '#1e3a5f', accent: '#f59e0b' },
  { key: 'chocolate-sand', label: 'Chocolate + Sand', primary: '#5a3825', accent: '#d9c2a3' },
  { key: 'charcoal-flame', label: 'Charcoal + Flame Orange', primary: '#2b2b2b', accent: '#ff6a00' },
  { key: 'deep-teal-citrus', label: 'Deep Teal + Citrus', primary: '#0f5e5e', accent: '#f5b700' },
] as const
export type DemoThemeKey = (typeof DEMO_THEMES)[number]['key']

export const DEMO_CATEGORIES = [
  { key: 'burger', label: 'Burger restaurant', recommendedTheme: 'deep-green-gold', lockedTheme: true },
  { key: 'pizza', label: 'Pizza restaurant', recommendedTheme: 'deep-red-gold', lockedTheme: false },
  { key: 'chicken', label: 'Chicken / fast food', recommendedTheme: 'charcoal-flame', lockedTheme: false },
  { key: 'shawarma', label: 'Shawarma', recommendedTheme: 'navy-amber', lockedTheme: false },
  { key: 'nyama-choma', label: 'Nyama choma / BBQ', recommendedTheme: 'charcoal-flame', lockedTheme: false },
  { key: 'restaurant', label: 'Restaurant / takeaway', recommendedTheme: 'deep-teal-citrus', lockedTheme: false },
  { key: 'bakery', label: 'Bakery', recommendedTheme: 'chocolate-sand', lockedTheme: false },
  { key: 'cake-studio', label: 'Cake studio', recommendedTheme: 'chocolate-sand', lockedTheme: false },
  { key: 'pastry', label: 'Pastry / cupcake / doughnut', recommendedTheme: 'chocolate-sand', lockedTheme: false },
  { key: 'cafe', label: 'Café / dessert', recommendedTheme: 'deep-teal-citrus', lockedTheme: false },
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

export function recommendedTheme(category: string): DemoThemeKey {
  const found = DEMO_CATEGORIES.find((c) => c.key === category)
  return (found?.recommendedTheme ?? 'deep-teal-citrus') as DemoThemeKey
}

export function isLockedTheme(category: string): boolean {
  const found = DEMO_CATEGORIES.find((c) => c.key === category)
  return Boolean(found?.lockedTheme)
}

export function themeByKey(key: string): (typeof DEMO_THEMES)[number] | undefined {
  return DEMO_THEMES.find((t) => t.key === key)
}
