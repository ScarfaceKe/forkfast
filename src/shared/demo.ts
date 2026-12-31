export const DEMO_THEMES = [
  { key: 'deep-green-gold', label: 'Deep Green + Golden Yellow', primary: '#104a2f', accent: '#f7c32e' },
  { key: 'deep-red-gold', label: 'Deep Red + Warm Gold', primary: '#8b1a1a', accent: '#d4a017' },
  { key: 'burnt-orange-honey', label: 'Burnt Orange + Honey', primary: '#9a3f0e', accent: '#fbbf24' },
  { key: 'plum-saffron', label: 'Plum + Saffron', primary: '#4b2142', accent: '#f4b942' },
  { key: 'charcoal-flame', label: 'Charcoal + Flame Orange', primary: '#2b2b2b', accent: '#ff6a00' },
  { key: 'deep-teal-citrus', label: 'Deep Teal + Citrus', primary: '#0f5e5e', accent: '#f5b700' },
  { key: 'navy-amber', label: 'Navy + Amber', primary: '#1e3a5f', accent: '#f59e0b' },
  { key: 'chocolate-sand', label: 'Chocolate + Sand', primary: '#5a3825', accent: '#d9c2a3' },
  { key: 'rose-gold', label: 'Deep Rose + Soft Gold', primary: '#8f2d56', accent: '#f3cf8e' },
  { key: 'berry-vanilla', label: 'Berry + Vanilla', primary: '#6d2a5a', accent: '#ffd1dc' },
  { key: 'mocha-peach', label: 'Mocha + Peach', primary: '#46281f', accent: '#fabf8f' },
] as const
export type DemoThemeKey = (typeof DEMO_THEMES)[number]['key']

// Rule: every category preview uses the main My Restaurant burger site layout and
// motion. Each category starts with its own colour theme that matches its food
// (burger keeps the original Deep Green + Golden Yellow). Customers can still
// pick any theme on the preview page, and the choice sticks.
export const DEMO_STYLE_THEME: DemoThemeKey = 'deep-green-gold'

export const DEMO_CATEGORIES = [
  { key: 'burger', label: 'Burger restaurant', recommendedTheme: 'deep-green-gold', lockedTheme: true },
  { key: 'pizza', label: 'Pizza restaurant', recommendedTheme: 'deep-red-gold', lockedTheme: false },
  { key: 'chicken', label: 'Chicken / fast food', recommendedTheme: 'burnt-orange-honey', lockedTheme: false },
  { key: 'shawarma', label: 'Shawarma', recommendedTheme: 'plum-saffron', lockedTheme: false },
  { key: 'nyama-choma', label: 'Nyama choma / BBQ', recommendedTheme: 'charcoal-flame', lockedTheme: false },
  { key: 'fish', label: 'Fish / seafood', recommendedTheme: 'deep-teal-citrus', lockedTheme: false },
  { key: 'restaurant', label: 'Restaurant / takeaway', recommendedTheme: 'navy-amber', lockedTheme: false },
  { key: 'bakery', label: 'Bakery', recommendedTheme: 'chocolate-sand', lockedTheme: false },
  { key: 'cake-studio', label: 'Cake studio', recommendedTheme: 'rose-gold', lockedTheme: false },
  { key: 'pastry', label: 'Pastry / cupcake / doughnut', recommendedTheme: 'berry-vanilla', lockedTheme: false },
  { key: 'cafe', label: 'Café / dessert', recommendedTheme: 'mocha-peach', lockedTheme: false },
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
    { name: 'Classic Beef Burger', description: 'Beef patty, lettuce, tomato and house sauce.', price: 650, image: null },
    { name: 'Chicken Burger', description: 'Crispy chicken fillet with mayo and slaw.', price: 600, image: null },
    { name: 'Fries', description: 'Golden crispy fries with a pinch of salt.', price: 250, image: null },
    { name: 'Soda', description: 'Chilled soft drink.', price: 150, image: null },
    { name: 'Double Cheese Burger', description: 'Two beef patties, double cheese, pickles and onions.', price: 850, image: null },
    { name: 'Veggie Burger', description: 'Herb chickpea patty with lettuce, tomato and relish.', price: 550, image: null },
    { name: 'Loaded Cheese Fries', description: 'Fries topped with cheese sauce, jalapeños and herbs.', price: 450, image: null },
    { name: 'Chicken Wings (6)', description: 'Crispy wings tossed in smoky barbecue sauce.', price: 700, image: null },
    { name: 'Strawberry Milkshake', description: 'Creamy milkshake with whipped cream.', price: 450, image: null },
    { name: 'Family Feast', description: 'Two beef burgers, two chicken burgers, four fries and four drinks.', price: 2600, image: null },
  ],
  pizza: [
    { name: 'Margherita (Medium)', description: 'Tomato, mozzarella and fresh basil.', price: 900, image: '/images/photos/pizza-margherita.webp' },
    { name: 'Pepperoni (Large)', description: 'Pepperoni, mozzarella and oregano.', price: 1500, image: '/images/photos/pizza-pepperoni.webp' },
    { name: 'Garlic Bread', description: 'Freshly baked bread with garlic butter.', price: 350, image: '/images/photos/bread.webp' },
    { name: 'BBQ Chicken (Large)', description: 'Grilled chicken, red onion, barbecue sauce and cheese.', price: 1650, image: '/images/photos/pizza-board.webp' },
    { name: 'Veggie Supreme (Medium)', description: 'Mushrooms, peppers, olives, onion and mozzarella.', price: 1200, image: '/images/photos/pizza-margherita.webp' },
    { name: 'Chicken Wings (6)', description: 'Oven-baked wings with a smoky glaze.', price: 700, image: '/images/photos/wings.webp' },
    { name: 'Family Pizza Combo', description: 'Two large pizzas, garlic bread and a chilled soda.', price: 2600, image: '/images/photos/pizza-board.webp' },
    { name: 'Soda', description: 'Chilled cola soda with ice and lemon.', price: 150, image: '/images/photos/soda.webp' },
  ],
  chicken: [
    { name: 'Chicken Combo', description: 'Sticky fried chicken pieces with fresh salad and fries.', price: 750, image: '/images/photos/chicken-bowl.webp' },
    { name: 'Chicken Burger', description: 'Crispy chicken fillet with mayo and slaw in a soft bun.', price: 600, image: '/images/photos/chicken-burger.webp' },
    { name: 'Spicy Wings (6)', description: 'Hot wings with chilli sauce.', price: 700, image: '/images/photos/wings.webp' },
    { name: 'Chicken Wrap', description: 'Crispy chicken, lettuce and mayo in a soft wrap.', price: 500, image: '/images/photos/wrap.webp' },
    { name: 'Chicken Bucket (8)', description: 'Eight pieces of fried chicken with two dips.', price: 1500, image: '/images/photos/chicken-bowl.webp' },
    { name: 'Fresh Garden Salad', description: 'Crisp lettuce, tomato, cucumber and onion.', price: 200, image: '/images/photos/salad.webp' },
    { name: 'Fries', description: 'Golden crispy fries.', price: 250, image: '/images/photos/fries.webp' },
    { name: 'Soda', description: 'Chilled cola soda with ice and lemon.', price: 150, image: '/images/photos/soda.webp' },
  ],
  shawarma: [
    { name: 'Chicken Shawarma', description: 'Warm wrap packed with grilled chicken, garlic sauce and fresh salad.', price: 400, image: '/images/photos/chicken-shawarma.webp' },
    { name: 'Beef Shawarma', description: 'Warm wrap packed with beef strips, tahini sauce and fresh salad.', price: 450, image: '/images/photos/beef-shawarma.webp' },
    { name: 'Mixed Shawarma', description: 'Chicken and beef together in a warm wrap with garlic sauce, pickles, tomato and fries.', price: 500, image: '/images/photos/mixed-shawarma.webp' },
    { name: 'Shawarma Platter', description: 'Sliced shawarma meat served with fries, fresh salad, sauce and warm pita bread.', price: 900, image: '/images/photos/shawarma-platter.webp' },
    { name: 'Chicken Caesar Wrap', description: 'Grilled chicken with crisp lettuce, parmesan and creamy dressing in a soft wrap.', price: 550, image: '/images/photos/wrap.webp' },
    { name: 'Cheesy Fries', description: 'Golden fries topped with melted cheese sauce.', price: 350, image: '/images/photos/fries.webp' },
    { name: 'Fresh Garden Salad', description: 'Crisp lettuce, tomato, cucumber, onion and feta cheese.', price: 250, image: '/images/photos/salad.webp' },
    { name: 'Strawberry Milkshake', description: 'Cold and creamy strawberry milkshake with whipped cream.', price: 450, image: '/images/photos/shake.webp' },
    { name: 'Soda', description: 'Chilled cola soda with ice and a slice of lemon.', price: 150, image: '/images/photos/soda.webp' },
  ],
  'nyama-choma': [
    { name: 'Nyama Choma (500g)', description: 'Charcoal-grilled meat served with kachumbari.', price: 1100, image: '/images/photos/nyama-choma.webp' },
    { name: 'Beef Ribs (500g)', description: 'Smoky grilled ribs with kachumbari.', price: 1300, image: '/images/photos/nyama-choma.webp' },
    { name: 'Grilled Chicken (Half)', description: 'Charcoal-grilled chicken with chilli sauce and salad.', price: 950, image: '/images/photos/chicken-bowl.webp' },
    { name: 'Cheesy Chips', description: 'Golden chips topped with melted cheese.', price: 300, image: '/images/photos/fries.webp' },
    { name: 'Kachumbari', description: 'Fresh tomato and onion salad.', price: 100, image: '/images/photos/salad.webp' },
    { name: 'Soda', description: 'Chilled cola soda with ice and lemon.', price: 150, image: '/images/photos/soda.webp' },
  ],
  fish: [
    { name: 'Fried Tilapia', description: 'Whole fried tilapia served with chips or ugali.', price: 900, image: '/images/photos/fish-fried-tilapia.webp' },
    { name: 'Grilled Fish', description: 'Charcoal-grilled fish with kachumbari.', price: 1000, image: '/images/photos/fish-grilled.webp' },
    { name: 'Fish Fingers', description: 'Crispy fish fingers with dipping sauce.', price: 600, image: '/images/photos/fish-fingers.webp' },
    { name: 'Chips', description: 'Golden crispy chips.', price: 250, image: '/images/photos/fries.webp' },
    { name: 'Kachumbari', description: 'Fresh tomato and onion salad.', price: 100, image: '/images/photos/salad.webp' },
    { name: 'Soda', description: 'Chilled cola soda with ice and lemon.', price: 150, image: '/images/photos/soda.webp' },
  ],
  restaurant: [
    { name: 'House Special', description: 'Chef special of the day with two sides.', price: 800, image: '/images/photos/pilau.webp' },
    { name: 'Rice and Stew', description: 'Steamed rice with rich beef stew.', price: 550, image: '/images/photos/rice-stew.webp' },
    { name: 'Pilau with Beef', description: 'Spiced pilau rice with tender beef.', price: 650, image: '/images/photos/pilau.webp' },
    { name: 'Chicken & Rice Bowl', description: 'Sticky chicken pieces with salad and rice.', price: 750, image: '/images/photos/chicken-bowl.webp' },
    { name: 'Fresh Garden Salad', description: 'Crisp lettuce, tomato, cucumber and onion.', price: 200, image: '/images/photos/salad.webp' },
    { name: 'Strawberry Milkshake', description: 'Cold and creamy strawberry milkshake.', price: 350, image: '/images/photos/shake.webp' },
    { name: 'Soda', description: 'Chilled cola soda with ice and lemon.', price: 150, image: '/images/photos/soda.webp' },
  ],
  bakery: [
    { name: 'Fresh Bread', description: 'Freshly baked artisan loaf, crisp outside and soft inside.', price: 120, image: '/images/photos/bread.webp' },
    { name: 'Croissant', description: 'Flaky butter croissant.', price: 200, image: '/images/photos/croissant.webp' },
    { name: 'Pastry', description: 'Buttery pastry with a sweet filling.', price: 150, image: '/images/photos/pastries.webp' },
    { name: 'Doughnut', description: 'Glazed doughnut.', price: 120, image: '/images/photos/doughnut.webp' },
    { name: 'Cupcake', description: 'Decorated cupcake with soft frosting.', price: 180, image: '/images/photos/cupcake.webp' },
    { name: 'Cake Slice', description: 'Slice of our daily chocolate cake.', price: 300, image: '/images/photos/cake.webp' },
    { name: 'Chocolate Cake (1kg)', description: 'Rich chocolate layer cake with glossy ganache drip.', price: 3000, image: '/images/photos/chocolate-cake.webp' },
    { name: 'Coffee', description: 'Freshly brewed coffee.', price: 250, image: '/images/photos/coffee.webp' },
  ],
  'cake-studio': [
    { name: 'Birthday Cake (1kg)', description: 'Festive two-tier birthday cake with strawberries, macarons and candles.', price: 2800, image: '/images/photos/birthday-cake.webp' },
    { name: 'Wedding Cake (tiered)', description: 'Elegant three-tier wedding cake with roses and gold accents.', price: 9000, image: '/images/photos/wedding-cake.webp' },
    { name: 'Chocolate Cake (1kg)', description: 'Rich chocolate layer cake with glossy ganache drip and chocolate shavings.', price: 3000, image: '/images/photos/chocolate-cake.webp' },
    { name: 'Red Velvet Cake (1kg)', description: 'Moist red velvet cake with cream cheese frosting and fresh raspberries.', price: 3200, image: '/images/photos/red-velvet-cake.webp' },
    { name: 'Vanilla Cake (1kg)', description: 'Soft vanilla sponge cake with white buttercream, berries and edible flowers.', price: 2800, image: '/images/photos/vanilla-cake.webp' },
    { name: 'Cupcakes (6)', description: 'Box of six cupcakes with pink and white buttercream, sprinkles and a cherry.', price: 1200, image: '/images/photos/cupcakes-box.webp' },
    { name: 'Cake Slice', description: 'Slice of our daily chocolate cake with cherry on top.', price: 300, image: '/images/photos/cake.webp' },
    { name: 'Cake Pops (12)', description: 'Twelve sweet cake pops with white chocolate and flowers.', price: 1000, image: '/images/photos/cake-pops.webp' },
  ],
  pastry: [
    { name: 'Cupcake', description: 'Decorated cupcake with soft frosting.', price: 180, image: '/images/photos/cupcake.webp' },
    { name: 'Doughnut', description: 'Glazed doughnut.', price: 120, image: '/images/photos/doughnut.webp' },
    { name: 'Pastry Box', description: 'Assorted pastries for sharing.', price: 900, image: '/images/photos/pastries.webp' },
    { name: 'Croissant', description: 'Flaky butter croissant.', price: 200, image: '/images/photos/croissant.webp' },
    { name: 'Chocolate Cake Slice', description: 'Slice of rich chocolate cake with cherry on top.', price: 300, image: '/images/photos/cake.webp' },
    { name: 'Cupcakes Box (6)', description: 'Box of six cupcakes with pink and white buttercream and a cherry.', price: 1200, image: '/images/photos/cupcakes-box.webp' },
    { name: 'Cake Pops (12)', description: 'Twelve sweet cake pops with white chocolate and flowers.', price: 1000, image: '/images/photos/cake-pops.webp' },
    { name: 'Strawberry Milkshake', description: 'Cold and creamy strawberry milkshake.', price: 450, image: '/images/photos/shake.webp' },
  ],
  cafe: [
    { name: 'Coffee', description: 'Freshly brewed coffee.', price: 250, image: '/images/photos/coffee.webp' },
    { name: 'Tea', description: 'Hot tea with milk or lemon.', price: 150, image: '/images/photos/tea.webp' },
    { name: 'Cappuccino', description: 'Espresso with steamed milk and foam.', price: 300, image: '/images/photos/coffee.webp' },
    { name: 'Strawberry Milkshake', description: 'Cold and creamy strawberry milkshake.', price: 450, image: '/images/photos/shake.webp' },
    { name: 'Samosa (2)', description: 'Crispy beef samosas.', price: 150, image: '/images/photos/samosa.webp' },
    { name: 'Chicken Caesar Wrap', description: 'Grilled chicken with lettuce, parmesan and creamy dressing in a soft wrap.', price: 550, image: '/images/photos/wrap.webp' },
    { name: 'Cake Slice', description: 'Slice of our daily chocolate cake.', price: 300, image: '/images/photos/cake.webp' },
  ],
}

// Names from older sample menus that were replaced by better items.
export const LEGACY_GENERATED_NAMES = [
  'Fries', 'Chicken Shawarma Combo', 'Extra Cheese', 'Cheese & Herb Dip', 'Chicken Pieces (4)', 'Coleslaw',
  'Chips', 'Ugali', 'Ugali, Sukuma & Beef', 'Chicken Curry & Rice', 'Chapati (2)', 'Fresh Juice', 'Chocolate Muffin',
  'Chocolate Brownie', 'Cinnamon Roll', 'Macarons (6)', 'Snack', 'Dessert', 'Iced Latte',
]

// Demo prices used only when a preview product has no price yet, so every
// demo can still show and test the cart and checkout.
const DEMO_FALLBACK_PRICES: Record<string, number> = {
  burger: 650, pizza: 900, chicken: 750, shawarma: 450, 'nyama-choma': 1100, fish: 900,
  restaurant: 650, bakery: 200, 'cake-studio': 2800, pastry: 250, cafe: 300,
}

export interface DemoMenuItem {
  id: string
  name: string
  description: string
  priceMinor: number
  image: string | null
}

/**
 * Products shown on a preview page. Old generated previews stored only the
 * sample products of that time, so those are replaced by the current category
 * menu. Admin-written custom menus are kept.
 */
export function resolveDemoProducts(category: string, stored: unknown): DemoProduct[] {
  const key = category as DemoCategoryKey
  const defaults = CATEGORY_PRODUCTS[key] ?? []
  const list = (Array.isArray(stored) ? stored : []).filter((p): p is Record<string, unknown> => Boolean(p) && typeof p === 'object')
  const fromDefaults = list.length > 0 && list.every((p) => defaults.some((d) => d.name === p.name) || LEGACY_GENERATED_NAMES.includes(String(p.name ?? '')))
  if ((fromDefaults || list.length === 0) && defaults.length) return defaults.map((d) => ({ ...d }))
  return list
    .map((p, index) => {
      const rawPrice = p.price == null || p.price === '' ? null : Number(p.price)
      const fallbackDefault = defaults.length ? defaults[index % defaults.length] : null
      const fallbackPrice = DEMO_FALLBACK_PRICES[key] ?? fallbackDefault?.price ?? 500
      return {
        name: String(p.name ?? 'Menu item'),
        description: String(p.description ?? ''),
        price: rawPrice != null && Number.isFinite(rawPrice) && rawPrice > 0 ? rawPrice : fallbackPrice,
        image: typeof p.image === 'string' && p.image ? p.image : demoPhotoForProduct(key, String(p.name ?? ''), index),
      }
    })
    .filter((p) => p.name)
}

/** Priced products that a preview visitor can add to the demo cart. */
export function demoMenuItems(category: string, stored: unknown): DemoMenuItem[] {
  return resolveDemoProducts(category, stored)
    .map((p, index) => ({
      id: `demo-${index + 1}`,
      name: p.name,
      description: p.description,
      priceMinor: p.price != null && Number.isFinite(Number(p.price)) ? Math.round(Number(p.price) * 100) : 0,
      image: p.image,
    }))
    .filter((item) => item.priceMinor > 0)
}

// Default story copy for demo previews, per category.
export const DEMO_STORY: Record<DemoCategoryKey, { tagline: string; about: string }> = {
  burger: { tagline: 'Juicy burgers, crispy fries and cold drinks, made fresh when you order.', about: 'Every burger is made to order with fresh beef, crisp vegetables and our house sauce. From a quick lunch to a family feast, we have a meal for everyone.' },
  pizza: { tagline: 'Hand-stretched pizza baked fresh in a hot stone oven.', about: 'We stretch and top every pizza by hand, then bake it until the crust is golden and the cheese is bubbling. Dine in, collect or get it delivered hot.' },
  chicken: { tagline: 'Crispy fried chicken, hot wings and combos everyone loves.', about: 'Our chicken is marinated for hours, coated in our secret spice mix and fried fresh throughout the day. Pair it with fries and a cold drink for the perfect meal.' },
  shawarma: { tagline: 'Warm wraps packed with grilled meat, fresh salad and rich sauce.', about: 'We grill the meat fresh daily and wrap it with crisp salad and sauce in soft flatbread. Fast, filling and full of flavour.' },
  'nyama-choma': { tagline: 'Charcoal-grilled meat served hot with kachumbari and sides.', about: 'We grill quality meat over charcoal the traditional way, served with fresh kachumbari, chips or ugali. Perfect for sharing with friends and family.' },
  fish: { tagline: 'Fresh tilapia, grilled or fried, served with chips or ugali.', about: 'We source fresh fish every day and prepare it to order, grilled over charcoal or fried until golden. Served with kachumbari and your choice of sides.' },
  restaurant: { tagline: 'Home-style meals cooked fresh every day for dine-in, takeaway and delivery.', about: 'From pilau and stews to chapati and fresh juices, our kitchen serves generous, affordable meals made with care every day.' },
  bakery: { tagline: 'Fresh bread, pastries and cakes baked in our ovens every morning.', about: 'We bake in small batches every day using quality flour, real butter and no shortcuts. Come in early for warm bread straight from the oven.' },
  'cake-studio': { tagline: 'Custom cakes for birthdays, weddings and every sweet celebration.', about: 'We design and bake cakes for every occasion, made to your taste, theme and size. Tell us your idea and we will make it a sweet reality.' },
  pastry: { tagline: 'Cupcakes, doughnuts and pastries made fresh for your sweet tooth.', about: 'Our pastry kitchen makes small batches of cupcakes, doughnuts, brownies and more throughout the day, so there is always something fresh in the case.' },
  cafe: { tagline: 'Fresh coffee, tea, snacks and desserts in a warm and friendly café.', about: 'We brew quality coffee, serve comforting tea and make light bites and desserts fresh every day. Pull up a chair and stay a while.' },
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

/** JPEG share image (1200x630) so WhatsApp and social apps show the link photo. */
export function demoOgImage(category: string): string {
  const key = Object.prototype.hasOwnProperty.call(DEMO_HERO_PHOTOS, category) ? category : 'restaurant'
  return `/images/og/${key}.jpg`
}

export const DEMO_CATEGORY_PHOTOS: Record<DemoCategoryKey, string[]> = {
  burger: ['/images/photos/burger.webp', '/images/photos/chicken-burger.webp', '/images/photos/fries.webp', '/images/photos/soda.webp', '/images/photos/burger.webp', '/images/photos/veggie-burger.webp', '/images/photos/fries.webp', '/images/photos/wings.webp', '/images/photos/shake.webp', '/images/photos/burger-stack.webp'],
  pizza: ['/images/photos/pizza-margherita.webp', '/images/photos/pizza-pepperoni.webp', '/images/photos/bread.webp', '/images/photos/pizza-board.webp', '/images/photos/pizza-margherita.webp', '/images/photos/wings.webp', '/images/photos/pizza-board.webp', '/images/photos/soda.webp'],
  chicken: ['/images/photos/chicken-bowl.webp', '/images/photos/chicken-burger.webp', '/images/photos/wings.webp', '/images/photos/wrap.webp', '/images/photos/chicken-bowl.webp', '/images/photos/salad.webp', '/images/photos/fries.webp', '/images/photos/soda.webp'],
  shawarma: ['/images/photos/chicken-shawarma.webp', '/images/photos/beef-shawarma.webp', '/images/photos/mixed-shawarma.webp', '/images/photos/shawarma-platter.webp', '/images/photos/wrap.webp', '/images/photos/fries.webp', '/images/photos/salad.webp', '/images/photos/shake.webp', '/images/photos/soda.webp'],
  'nyama-choma': ['/images/photos/nyama-choma.webp', '/images/photos/chicken-bowl.webp', '/images/photos/fries.webp', '/images/photos/salad.webp', '/images/photos/soda.webp'],
  fish: ['/images/photos/fish-fried-tilapia.webp', '/images/photos/fish-grilled.webp', '/images/photos/fish-fingers.webp', '/images/photos/fries.webp', '/images/photos/salad.webp', '/images/photos/soda.webp'],
  restaurant: ['/images/photos/pilau.webp', '/images/photos/rice-stew.webp', '/images/photos/chicken-bowl.webp', '/images/photos/salad.webp', '/images/photos/shake.webp', '/images/photos/soda.webp'],
  bakery: ['/images/photos/bread.webp', '/images/photos/croissant.webp', '/images/photos/pastries.webp', '/images/photos/doughnut.webp', '/images/photos/cupcake.webp', '/images/photos/cake.webp', '/images/photos/chocolate-cake.webp', '/images/photos/coffee.webp'],
  'cake-studio': ['/images/photos/birthday-cake.webp', '/images/photos/wedding-cake.webp', '/images/photos/chocolate-cake.webp', '/images/photos/red-velvet-cake.webp', '/images/photos/vanilla-cake.webp', '/images/photos/cupcakes-box.webp', '/images/photos/cake.webp', '/images/photos/cake-pops.webp'],
  pastry: ['/images/photos/cupcake.webp', '/images/photos/doughnut.webp', '/images/photos/pastries.webp', '/images/photos/croissant.webp', '/images/photos/cake.webp', '/images/photos/cupcakes-box.webp', '/images/photos/cake-pops.webp', '/images/photos/shake.webp'],
  cafe: ['/images/photos/coffee.webp', '/images/photos/tea.webp', '/images/photos/shake.webp', '/images/photos/samosa.webp', '/images/photos/wrap.webp', '/images/photos/cake.webp'],
}

// Product-name to photo mapping. This is data, not keyword matching: add an
// entry here (or to a category photo list above) to change a preview photo.
export const DEMO_PRODUCT_PHOTOS: Record<string, string> = {}

export function demoPhotoForProduct(category: string, name: string | null | undefined, index = 0): string {
  const key = String(name ?? '').trim().toLowerCase()
  if (key && DEMO_PRODUCT_PHOTOS[key]) return DEMO_PRODUCT_PHOTOS[key]
  const photos = DEMO_CATEGORY_PHOTOS[category as DemoCategoryKey]
  if (Array.isArray(photos) && photos.length) { const photo = photos[index % photos.length]; if (typeof photo === 'string' && photo) return photo }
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
  'chicken shawarma': '/images/photos/chicken-shawarma.webp',
  'beef shawarma': '/images/photos/beef-shawarma.webp',
  'mixed shawarma': '/images/photos/mixed-shawarma.webp',
  'shawarma platter': '/images/photos/shawarma-platter.webp',
  'chicken caesar wrap': '/images/photos/wrap.webp',
  'cheesy fries': '/images/photos/fries.webp',
  'fresh garden salad': '/images/photos/salad.webp',
  'garden salad': '/images/photos/salad.webp',
  'salad': '/images/photos/salad.webp',
  'strawberry milkshake': '/images/photos/shake.webp',
  'milkshake': '/images/photos/shake.webp',
  'veggie burger': '/images/photos/veggie-burger.webp',
  'chicken burger': '/images/photos/chicken-burger.webp',
  'chicken wings': '/images/photos/wings.webp',
  'chicken wrap': '/images/photos/wrap.webp',
  'family pizza combo': '/images/photos/pizza-board.webp',
  'family feast': '/images/photos/burger-stack.webp',
  'chicken bucket': '/images/photos/chicken-bowl.webp',
  'beef ribs': '/images/photos/nyama-choma.webp',
  'cheesy chips': '/images/photos/fries.webp',
  'burgers': '/images/photos/burger.webp',
  'chips / fries': '/images/photos/fries.webp',
  'fried chicken': '/images/photos/wings.webp',
  'grilled chicken': '/images/photos/chicken-bowl.webp',
  'pizza': '/images/photos/pizza-pepperoni.webp',
  'nyama choma': '/images/photos/nyama-choma.webp',
  'cakes': '/images/photos/birthday-cake.webp',
  'birthday cake': '/images/photos/birthday-cake.webp',
  'birthday cakes': '/images/photos/birthday-cake.webp',
  'wedding cake': '/images/photos/wedding-cake.webp',
  'wedding cakes': '/images/photos/wedding-cake.webp',
  'chocolate cake': '/images/photos/chocolate-cake.webp',
  'red velvet cake': '/images/photos/red-velvet-cake.webp',
  'red velvet cake (1kg)': '/images/photos/red-velvet-cake.webp',
  'vanilla cake': '/images/photos/vanilla-cake.webp',
  'vanilla cake (1kg)': '/images/photos/vanilla-cake.webp',
  'cupcakes': '/images/photos/cupcakes-box.webp',
  'cupcakes (6)': '/images/photos/cupcakes-box.webp',
  'cake slice': '/images/photos/cake.webp',
  'cake pops': '/images/photos/cake-pops.webp',
  'cake pops (12)': '/images/photos/cake-pops.webp',
  'birthday cake (1kg)': '/images/photos/birthday-cake.webp',
  'wedding cake (tiered)': '/images/photos/wedding-cake.webp',
  'chocolate cake (1kg)': '/images/photos/chocolate-cake.webp',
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
