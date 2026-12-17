// Business knowledge used by the rules engine. It is category-aware on
// purpose: a cake studio gets cake-request features, a pizza business gets
// sizes/toppings, a shawarma business gets varieties and meal combos. Nothing
// here is presented as an observed fact; product lists built from this file are
// labelled as category-typical when the lead did not record its own offerings.
import type { LeadDetail } from '../../shared/leads'

export interface CategoryProfile {
  label: string
  /** Typical products, used only when the lead recorded none. */
  products: string[]
  features: string[]
  ordering: string[]
  workflow: string[]
  heroHint: string
  madeToOrder: boolean
}

const profile = (
  label: string,
  products: string[],
  features: string[],
  ordering: string[],
  workflow: string[],
  heroHint: string,
  madeToOrder = false,
): CategoryProfile => ({ label, products, features, ordering, workflow, heroHint, madeToOrder })

export const CATEGORY_PROFILES: Record<string, CategoryProfile> = {
  burger_restaurant: profile(
    'Burger restaurant',
    ['Burgers', 'Fries and sides', 'Chicken', 'Drinks', 'Meal combinations'],
    ['Burger menu with photographs', 'Meal combinations', 'Add-ons and extras', 'Cart and checkout', 'Delivery or collection', 'Card or mobile payment'],
    ['Burger selection', 'Choose a meal or single item', 'Add extras', 'Choose delivery or collection', 'Pay online'],
    ['Browse burgers and combos', 'Customise extras and sides', 'Choose delivery or collection', 'Pay and receive an order confirmation'],
    'A clear photograph of the signature burger',
  ),
  pizza_restaurant: profile(
    'Pizza restaurant',
    ['Pizzas', 'Pizza sizes', 'Toppings', 'Sides', 'Drinks'],
    ['Pizza sizes and topping selection', 'Half-and-half or extra toppings', 'Sides and drinks', 'Cart and checkout', 'Delivery or collection'],
    ['Choose a pizza', 'Pick a size', 'Select toppings', 'Add sides and drinks', 'Checkout'],
    ['Browse pizzas by size', 'Select toppings and extras', 'Add sides and drinks', 'Choose delivery or collection', 'Pay online'],
    'A top-down photograph of a finished pizza',
  ),
  fried_chicken: profile(
    'Fried chicken restaurant',
    ['Fried chicken pieces', 'Chicken buckets', 'Burgers', 'Fries', 'Drinks'],
    ['Bucket and piece selection', 'Spice-level choice', 'Combos', 'Cart and checkout', 'Delivery or collection'],
    ['Choose pieces or a bucket', 'Pick sides and drinks', 'Choose spice level', 'Checkout'],
    ['Browse buckets and combos', 'Choose pieces, sides and spice level', 'Choose delivery or collection', 'Pay online'],
    'A photograph of a freshly packed chicken bucket',
  ),
  grilled_chicken: profile(
    'Grilled chicken restaurant',
    ['Grilled chicken', 'Quarter/half/whole portions', 'Sides', 'Salads', 'Drinks'],
    ['Portion selection', 'Sides and salads', 'Combos', 'Cart and checkout', 'Delivery or collection'],
    ['Choose a portion', 'Add sides and salads', 'Choose delivery or collection', 'Checkout'],
    ['Browse portions and combos', 'Add sides and salads', 'Choose delivery or collection', 'Pay online'],
    'A photograph of grilled chicken off the grill',
  ),
  shawarma: profile(
    'Shawarma restaurant',
    ['Shawarma varieties', 'Wraps', 'Platters', 'Sides', 'Drinks'],
    ['Shawarma varieties', 'Wrap or platter choice', 'Extras and sauces', 'Meal combinations', 'Cart and checkout', 'Delivery and collection'],
    ['Choose a shawarma', 'Choose wrap or platter', 'Add extras and sauces', 'Checkout'],
    ['Browse shawarma varieties', 'Choose wrap or platter and sauces', 'Add a drink or side', 'Choose delivery or collection', 'Pay online'],
    'A close photograph of a shawarma wrap being prepared',
  ),
  fast_food: profile(
    'Fast-food business',
    ['Main dishes', 'Combos', 'Sides', 'Drinks'],
    ['Categorised menu', 'Combos', 'Cart and checkout', 'Delivery or collection'],
    ['Browse the menu', 'Choose items and combos', 'Checkout'],
    ['Browse categories', 'Build an order', 'Choose delivery or collection', 'Pay online'],
    'The best-selling item, photographed clearly',
  ),
  restaurant: profile(
    'General restaurant',
    ['Main dishes', 'Starters', 'Sides', 'Drinks', 'Desserts'],
    ['Categorised menu', 'Dish photographs', 'Cart and checkout', 'Delivery or collection', 'Table or pre-order option'],
    ['Browse the menu', 'Choose dishes', 'Choose delivery, collection or pre-order', 'Checkout'],
    ['Browse menu categories', 'Read dish descriptions and prices', 'Build an order', 'Choose fulfilment', 'Pay online'],
    'A signature dish photographed in the restaurant',
  ),
  takeaway: profile(
    'Takeaway',
    ['Main dishes', 'Combos', 'Sides', 'Drinks'],
    ['Pickup menu', 'Combos', 'Cart and checkout', 'Collection scheduling'],
    ['Browse the menu', 'Choose items', 'Choose a collection time', 'Pay online'],
    ['Browse the menu', 'Build an order', 'Choose a collection time', 'Pay online'],
    'The most popular takeaway item',
  ),
  nyama_choma: profile(
    'Nyama choma business',
    ['Grilled meat', 'Portions by weight', 'Sides', 'Drinks'],
    ['Portion and weight selection', 'Sides', 'Group platters', 'Cart and checkout', 'Delivery or collection'],
    ['Choose meat and portion size', 'Add sides', 'Choose delivery or collection', 'Checkout'],
    ['Browse meat portions and platters', 'Choose sides', 'Choose delivery or collection', 'Pay online'],
    'A photograph of meat grilling over charcoal',
  ),
  barbecue: profile(
    'Barbecue business',
    ['Barbecue meats', 'Platters', 'Sides', 'Drinks'],
    ['Platter selection', 'Sides', 'Group orders', 'Cart and checkout', 'Delivery or collection'],
    ['Choose a platter', 'Add sides', 'Choose delivery or collection', 'Checkout'],
    ['Browse platters', 'Choose sides', 'Choose delivery or collection', 'Pay online'],
    'A photograph of the grill or a loaded platter',
  ),
  bakery: profile(
    'Bakery',
    ['Bread', 'Cakes', 'Cupcakes', 'Pastries', 'Doughnuts'],
    ['Product catalogue with photographs', 'Categories for bread, pastries and cakes', 'Ready-made ordering', 'Collection scheduling', 'Custom cake request form'],
    ['Browse categories', 'Choose ready-made items', 'Add a custom cake request if needed', 'Choose collection or delivery', 'Pay or request a quotation'],
    ['Browse bread, pastry and cake categories', 'Add items to a cart', 'Upload a reference photo for a custom cake', 'Choose collection or delivery', 'Pay online or request a quotation'],
    'A photograph of the bakery counter or the best-looking cake',
  ),
  cake_shop: profile(
    'Cake shop',
    ['Ready-made cakes', 'Birthday cakes', 'Cupcakes', 'Pastries'],
    ['Ready-made cake catalogue', 'Cake categories and photographs', 'Custom cake request', 'Collection or delivery date', 'Quotation request'],
    ['Browse ready-made cakes', 'Choose size and flavour', 'Add an inscription', 'Choose a date', 'Pay online or request a quotation'],
    ['Browse ready-made cakes', 'Select size, flavour and inscription', 'Upload a reference photograph', 'Choose collection or delivery date', 'Pay online or request a quotation'],
    'A photograph of the most attractive finished cake',
  ),
  cake_studio: profile(
    'Cake studio',
    ['Custom cakes', 'Birthday cakes', 'Wedding cakes', 'Cupcakes', 'Desserts'],
    ['Cake design gallery', 'Custom cake request form', 'Reference photograph upload', 'Flavour, size and tier selection', 'Personalised inscription', 'Required date', 'Quotation request', 'Ready-made cakes for immediate order'],
    ['Browse the cake gallery', 'Choose a cake type and size', 'Describe the theme, decorations and inscription', 'Upload a reference photograph', 'Choose the required date', 'Request a quotation or pay for a fixed-price cake'],
    ['Browse the cake design gallery', 'Select cake type, size, flavour and tiers', 'Add theme, decorations and inscription', 'Upload a reference photograph', 'Choose the required date', 'Request a quotation or pay online'],
    'A photograph of a signature wedding or birthday cake',
    true,
  ),
  wedding_cakes: profile(
    'Wedding cake business',
    ['Wedding cakes', 'Tiered cakes', 'Tastings', 'Cupcakes'],
    ['Wedding cake gallery', 'Tier and serving selection', 'Flavour selection', 'Tasting request', 'Reference photograph upload', 'Quotation request'],
    ['Browse wedding cake designs', 'Choose tiers, flavour and servings', 'Upload inspiration photographs', 'Request a tasting or quotation'],
    ['Browse the wedding gallery', 'Select tiers, flavour and servings', 'Upload reference photographs', 'Request a tasting or quotation'],
    'A photograph of a completed tiered wedding cake',
    true,
  ),
  birthday_cakes: profile(
    'Birthday cake business',
    ['Birthday cakes', 'Themed cakes', 'Cupcakes', 'Number cakes'],
    ['Birthday cake gallery', 'Theme and colour selection', 'Inscription', 'Reference photograph upload', 'Collection or delivery date', 'Quotation request'],
    ['Browse birthday cake designs', 'Choose size and flavour', 'Describe the theme and inscription', 'Choose a date', 'Request a quotation'],
    ['Browse birthday designs', 'Select size, flavour and theme', 'Add an inscription and reference photo', 'Choose the date', 'Request a quotation'],
    'A photograph of a colourful birthday cake',
    true,
  ),
  cupcakes: profile(
    'Cupcake business',
    ['Cupcake boxes', 'Mini cupcakes', 'Themed cupcakes', 'Celebration boxes'],
    ['Cupcake catalogue', 'Box and quantity selection', 'Flavour selection', 'Themed decorations', 'Collection or delivery date', 'Quotation request for events'],
    ['Browse cupcake boxes', 'Choose quantity and flavours', 'Choose a date', 'Checkout or request a quotation'],
    ['Browse cupcake boxes', 'Choose quantity, flavours and decorations', 'Choose a date', 'Pay online or request a quotation'],
    'A photograph of an arranged cupcake box',
    true,
  ),
  doughnuts: profile(
    'Doughnut shop',
    ['Doughnuts', 'Doughnut boxes', 'Coffee', 'Drinks'],
    ['Doughnut catalogue', 'Box and quantity selection', 'Flavour selection', 'Collection or delivery', 'Cart and checkout'],
    ['Browse doughnuts', 'Choose a box size and flavours', 'Checkout'],
    ['Browse doughnut flavours', 'Build a box', 'Choose collection or delivery', 'Pay online'],
    'A photograph of a full doughnut box',
  ),
  pastry: profile(
    'Pastry shop',
    ['Pastries', 'Croissants', 'Cakes', 'Coffee'],
    ['Pastry catalogue', 'Categories', 'Collection scheduling', 'Cart and checkout'],
    ['Browse pastries', 'Add items to a cart', 'Choose collection or delivery', 'Pay online'],
    ['Browse pastry categories', 'Add items to a cart', 'Choose collection or delivery', 'Pay online'],
    'A photograph of the pastry display',
  ),
  dessert: profile(
    'Dessert shop',
    ['Desserts', 'Ice cream', 'Cakes', 'Drinks'],
    ['Dessert catalogue', 'Categories', 'Cart and checkout', 'Delivery or collection'],
    ['Browse desserts', 'Build an order', 'Choose delivery or collection', 'Checkout'],
    ['Browse dessert categories', 'Build an order', 'Choose delivery or collection', 'Pay online'],
    'A photograph of the signature dessert',
  ),
  bread: profile(
    'Bread business',
    ['Bread loaves', 'Buns', 'Pastries'],
    ['Bread catalogue', 'Order quantities', 'Collection scheduling', 'Wholesale enquiry'],
    ['Browse bread types', 'Choose quantities', 'Choose collection or delivery', 'Pay online or request wholesale pricing'],
    ['Browse bread and bun types', 'Choose quantities', 'Choose collection or delivery', 'Pay online or request wholesale pricing'],
    'A photograph of fresh loaves',
  ),
  cafe: profile(
    'Café',
    ['Coffee', 'Breakfast', 'Sandwiches', 'Cakes', 'Drinks'],
    ['Menu with photographs', 'Cart and checkout', 'Collection or table pre-order', 'Opening hours and location'],
    ['Browse the menu', 'Choose items', 'Choose collection or pre-order', 'Checkout'],
    ['Browse menu categories', 'Choose items and customisations', 'Choose collection or pre-order', 'Pay online'],
    'A photograph of the café interior or signature coffee',
  ),
  other: profile(
    'Food business',
    ['Main products', 'Sides', 'Drinks'],
    ['Categorised product catalogue', 'Product photographs', 'Cart and checkout', 'Delivery or collection'],
    ['Browse products', 'Build an order', 'Choose delivery or collection', 'Checkout'],
    ['Browse product categories', 'Build an order', 'Choose delivery or collection', 'Pay online'],
    'A clear photograph of the best-selling product',
  ),
}

export const profileFor = (category: string | null | undefined): CategoryProfile =>
  CATEGORY_PROFILES[category ?? ''] ?? CATEGORY_PROFILES.other

export interface ProductResolution {
  products: string[]
  basis: 'recorded' | 'category-typical'
  note: string
}

/** Recorded specialities always win over category defaults. */
export function resolveProducts(lead: LeadDetail): ProductResolution {
  if (lead.offeringLabels.length) {
    return {
      products: lead.offeringLabels,
      basis: 'recorded',
      note: 'Products come from the specialities recorded on this lead.',
    }
  }
  const category = profileFor(lead.category)
  return {
    products: category.products,
    basis: 'category-typical',
    note: `No products were recorded on the lead, so the list is typical for a ${category.label.toLowerCase()} and is not confirmed for this business.`,
  }
}

export interface OrderingResolution {
  features: string[]
  requirements: string[]
  workflow: string[]
  customFields: string[]
}

const CUSTOM_CAKE_FIELDS = [
  'Cake flavour',
  'Size or number of servings',
  'Number of tiers',
  'Theme and colour scheme',
  'Decorations',
  'Personalised inscription',
  'Reference photograph',
  'Required collection or delivery date',
  'Special instructions',
]

export function resolveOrdering(lead: LeadDetail): OrderingResolution {
  const category = profileFor(lead.category)
  const madeToOrder = category.madeToOrder || lead.businessModel === 'made_to_order' || lead.businessModel === 'both'
  const customFields = madeToOrder ? CUSTOM_CAKE_FIELDS : []
  const requirements = [...category.ordering]
  if (madeToOrder) {
    requirements.push('Quotation-based pricing for customised products')
    requirements.push('Required date and reference photograph on custom requests')
  }
  if (lead.businessModel === 'both') {
    requirements.push('Separate ready-made catalogue from made-to-order requests')
  }
  return { features: category.features, requirements, workflow: category.workflow, customFields }
}

export function heroImageFor(lead: LeadDetail): { attachmentId: string | null; description: string } | null {
  const preferred = ['cake', 'food', 'product', 'logo', 'menu', 'website_screenshot', 'exterior', 'interior']
  const image = [...lead.attachments]
    .filter((attachment) => attachment.contentType.startsWith('image/'))
    .sort((a, b) => preferred.indexOf(a.category) - preferred.indexOf(b.category))[0]
  if (!image) return null
  return {
    attachmentId: image.id,
    description: `${image.originalFilename}${image.description ? ` — ${image.description}` : ''} (${image.category.replace(/_/g, ' ')})`,
  }
}
