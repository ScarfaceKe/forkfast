// Food vocabulary used by the investigator to recognise products, categories
// and location signals in public evidence. Nothing here is treated as a fact:
// matches are recorded with the sentence/source that contained them.

export interface FoodProduct {
  key: string
  label: string
  description: string
  /** Patterns that count as explicit product evidence. */
  patterns: RegExp[]
  /** Demo category this product most strongly supports. */
  category: string
}

export const FOOD_PRODUCTS: FoodProduct[] = [
  {
    key: 'shawarma',
    label: 'Shawarma',
    description: 'Wrapped grilled meat with sauce and vegetables.',
    patterns: [/\bshawarma(s)?\b/i, /\bshawurma(s)?\b/i, /\bshwarma(s)?\b/i],
    category: 'shawarma',
  },
  {
    key: 'burger',
    label: 'Burgers',
    description: 'Beef or chicken burgers with toppings and sauce.',
    patterns: [/\bburger(s)?\b/i, /\bcheeseburger(s)?\b/i],
    category: 'burger',
  },
  {
    key: 'chips',
    label: 'Chips / Fries',
    description: 'Golden crispy chips or fries.',
    patterns: [/\bchips\b/i, /\bfries\b/i, /\bfrench fries\b/i, /\bmasala chips\b/i],
    category: 'chicken',
  },
  {
    key: 'fried_chicken',
    label: 'Fried chicken',
    description: 'Crispy fried chicken pieces and combos.',
    patterns: [/\b(fried|crispy|broasted)\s+chicken\b/i, /\bchicken\s+(bucket|combo|piece|pieces|wings|drumstick)\b/i, /\bkfc\b/i],
    category: 'chicken',
  },
  {
    key: 'grilled_chicken',
    label: 'Grilled chicken',
    description: 'Charcoal-grilled chicken portions.',
    patterns: [/\b(grilled|charcoal|roast(ed)?)\s+chicken\b/i, /\bchicken\s+(quarter|half|whole)\b/i],
    category: 'chicken',
  },
  {
    key: 'pizza',
    label: 'Pizza',
    description: 'Pizza with a choice of sizes and toppings.',
    patterns: [/\bpizza(s)?\b/i, /\bmargherita\b/i, /\bpepperoni\b/i],
    category: 'pizza',
  },
  {
    key: 'nyama_choma',
    label: 'Nyama choma',
    description: 'Grilled meat served with kachumbari.',
    patterns: [/\bnyama\s*choma\b/i, /\bchoma\b/i, /\bgrilled\s+(meat|beef|goat|mutton)\b/i, /\bbbq\b/i, /\bbarbecue\b/i],
    category: 'nyama-choma',
  },
  {
    key: 'cake',
    label: 'Cakes',
    description: 'Celebration and custom cakes.',
    patterns: [/\bcake(s)?\b/i, /\bbirthday\s+cake(s)?\b/i, /\bwedding\s+cake(s)?\b/i],
    category: 'cake-studio',
  },
  {
    key: 'cupcake',
    label: 'Cupcakes',
    description: 'Decorated cupcakes and celebration boxes.',
    patterns: [/\bcupcake(s)?\b/i],
    category: 'pastry',
  },
  {
    key: 'pastry',
    label: 'Pastries',
    description: 'Fresh pastries and baked snacks.',
    patterns: [/\bpastr(y|ies)\b/i, /\bcroissant(s)?\b/i, /\bsamosa(s)?\b/i, /\bmandazi\b/i],
    category: 'pastry',
  },
  {
    key: 'doughnut',
    label: 'Doughnuts',
    description: 'Glazed and decorated doughnuts.',
    patterns: [/\bdoughnut(s)?\b/i, /\bdonut(s)?\b/i],
    category: 'pastry',
  },
  {
    key: 'bread',
    label: 'Bread',
    description: 'Freshly baked bread and buns.',
    patterns: [/\b(bread|loaf|loaves|buns?)\b/i],
    category: 'bakery',
  },
  {
    key: 'rice',
    label: 'Rice dishes',
    description: 'Rice served with stew, chicken or vegetables.',
    patterns: [/\brice\b/i, /\bpilau\b/i, /\bbiryani\b/i],
    category: 'restaurant',
  },
  {
    key: 'chicken',
    label: 'Chicken',
    description: 'Chicken dishes and combos.',
    patterns: [/\bchicken\b/i],
    category: 'chicken',
  },
  {
    key: 'drinks',
    label: 'Drinks and juices',
    description: 'Soft drinks, fresh juices and milkshakes.',
    patterns: [/\b(soft\s+)?drinks?\b/i, /\bjuice(s)?\b/i, /\b(shake|shakes|milkshake(s)?|smoothie(s)?)\b/i, /\bsoda(s)?\b/i, /\bwater\b/i],
    category: 'cafe',
  },
  {
    key: 'coffee',
    label: 'Coffee and tea',
    description: 'Freshly brewed coffee and tea.',
    patterns: [/\bcoffee\b/i, /\bcappuccino\b/i, /\blatte\b/i, /\btea\b/i],
    category: 'cafe',
  },
  {
    key: 'fish',
    label: 'Fish dishes',
    description: 'Fried or grilled fish.',
    patterns: [/\bfish\b/i, /\btilapia\b/i],
    category: 'restaurant',
  },
  {
    key: 'chapati',
    label: 'Chapati and wraps',
    description: 'Chapati, wraps and rolls.',
    patterns: [/\bchapati\b/i, /\bchapatti\b/i, /\bwrap(s)?\b/i, /\broll(s)?\b/i],
    category: 'shawarma',
  },
  {
    key: 'dessert',
    label: 'Desserts',
    description: 'Sweet desserts and treats.',
    patterns: [/\bdessert(s)?\b/i, /\bice\s*cream\b/i, /\bpudding\b/i],
    category: 'cafe',
  },
]

export const FOOD_IDENTITY_PATTERN =
  /\b(foods?|restaurants?|kitchens?|bistro|cafe|caf[eé]|eatery|takeaway|take\s*away|grill|grills|choma|butchery|bakery|bakehouse|cake|pastry|fast\s*foods?|diner|pizzeria|creamery|juice|bar\s*and\s*grill|hotel|lounge|eats|dish(es)?|meal(s)?|menu|order|delivery)\b/i

export const NON_FOOD_PATTERN =
  /\b(car\s*wash|salon|barber|hardware|pharmacy|clinic|law\s*firm|real\s*estate|electronics|phone\s*shop|clothing|boutique|laundry|cleaning\s*service|school|college|insurance|bank|fuel\s*station|petrol\s*station)\b/i

/** Product names explicitly listed in administrator offerings. */
export function productFromSpeciality(slug: string): { label: string; description: string } {
  const clean = slug.replace(/_speciality$/, '').replace(/_/g, ' ').trim()
  const found = FOOD_PRODUCTS.find((entry) => clean.includes(entry.key) || entry.patterns.some((pattern) => pattern.test(clean)))
  if (found) return { label: found.label, description: found.description }
  const label = clean ? clean.charAt(0).toUpperCase() + clean.slice(1) : 'Food item'
  return { label, description: `Freshly prepared ${clean || 'food item'}.` }
}

export function productForLabel(label: string): { name: string; description: string } {
  const cleaned = label.replace(/\s+/g, ' ').trim()
  const found = FOOD_PRODUCTS.find((entry) => entry.patterns.some((pattern) => pattern.test(cleaned)))
  if (found) return { name: found.label, description: found.description }
  const title = cleaned ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1) : 'Food item'
  return { name: title, description: `Freshly prepared ${title.toLowerCase()}.` }
}

export function categoryFromProductKeys(keys: string[]): string | null {
  const scores = new Map<string, number>()
  for (const key of keys) {
    const product = FOOD_PRODUCTS.find((entry) => entry.key === key)
    if (!product) continue
    // Primary meal categories outweigh generic drinks/sides.
    const weight = ['drinks', 'coffee', 'dessert'].includes(product.key) ? 1 : 3
    scores.set(product.category, (scores.get(product.category) ?? 0) + weight)
  }
  const sorted = [...scores.entries()].sort((a, b) => b[1] - a[1])
  if (!sorted.length) return null
  const best = sorted[0][0]
  // A shawarma business with burgers/chicken stays shawarma-focused.
  if (best === 'burger' && keys.includes('shawarma')) return 'shawarma'
  return best
}

/** Kenyan counties and common towns used only to recognise text evidence. */
export const KENYA_LOCATION_TERMS = [
  'Nairobi', 'Mombasa', 'Kisumu', 'Nakuru', 'Eldoret', 'Thika', 'Nyeri', 'Meru', 'Machakos', 'Kitengela',
  'Kajiado', 'Kiambu', 'Kikuyu', 'Karen', 'Westlands', 'Kilimani', 'Kasarani', 'Ruiru', 'Juja', 'Ngong',
  'Rongai', 'Kiserian', 'Athi River', 'Syokimau', 'Mlolongo', 'Imara Daima', 'Buruburu', 'Umoja', 'Donholm',
  'Embakasi', 'Langata', 'Lavington', 'Parklands', 'Eastleigh', 'Ngara', 'Downtown', 'CBD', 'Kisii', 'Kakamega',
  'Bungoma', 'Busia', 'Homa Bay', 'Migori', 'Kericho', 'Bomet', 'Narok', 'Naivasha', 'Gilgil', 'Nanyuki',
  'Embu', 'Kitui', 'Malindi', 'Kilifi', 'Diani', 'Lamu', 'Garissa', 'Isiolo', 'Marsabit', 'Lodwar', 'Kitale',
  'Bungoma', 'Voi', 'Wundanyi', 'Kerugoya', 'Murang\'a', 'Karatina', 'Nyahururu', 'Ol Kalou', 'Limuru',
] as const

export const COUNTY_BY_TOWN: Record<string, string> = {
  nairobi: 'Nairobi',
  cbd: 'Nairobi',
  westlands: 'Nairobi',
  kilimani: 'Nairobi',
  karen: 'Nairobi',
  kasarani: 'Nairobi',
  embakasi: 'Nairobi',
  langata: 'Nairobi',
  lavington: 'Nairobi',
  parklands: 'Nairobi',
  eastleigh: 'Nairobi',
  ruiru: 'Kiambu',
  juja: 'Kiambu',
  kiambu: 'Kiambu',
  kikuyu: 'Kiambu',
  limuru: 'Kiambu',
  thika: 'Kiambu',
  kitengela: 'Kajiado',
  kajiado: 'Kajiado',
  ngong: 'Kajiado',
  rongai: 'Kajiado',
  kiserian: 'Kajiado',
  'athi river': 'Machakos',
  syokimau: 'Machakos',
  mlolongo: 'Machakos',
  machakos: 'Machakos',
  mombasa: 'Mombasa',
  nyali: 'Mombasa',
  malindi: 'Kilifi',
  kilifi: 'Kilifi',
  diani: 'Kwale',
  nakuru: 'Nakuru',
  naivasha: 'Nakuru',
  kisumu: 'Kisumu',
  eldoret: 'Uasin Gishu',
  kitale: 'Trans Nzoia',
  nyeri: 'Nyeri',
  meru: 'Meru',
  embu: 'Embu',
  kitui: 'Kitui',
  kericho: 'Kericho',
  bomet: 'Bomet',
  narok: 'Narok',
  garissa: 'Garissa',
  kisii: 'Kisii',
  kakamega: 'Kakamega',
  bungoma: 'Bungoma',
  busia: 'Busia',
  'homa bay': 'Homa Bay',
  migori: 'Migori',
}

export function findLocationMention(text: string): { value: string; kind: 'town' | 'county' | 'area'; snippet: string } | null {
  const compact = text.replace(/\s+/g, ' ')
  // Prefer a named county or town in a natural address phrase first.
  const phrase = compact.match(
    /\b(?:located|based|situated|address|find us|visit us|come to|at)\s+(?:in|at|along|on|near)?\s*([A-Z][A-Za-z' -]{2,40})/i,
  )
  for (const term of KENYA_LOCATION_TERMS) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const pattern = new RegExp(`\\b${escaped}\\b`, 'i')
    const match = compact.match(pattern)
    if (!match) continue
    const index = match.index ?? 0
    const snippet = compact.slice(Math.max(0, index - 60), Math.min(compact.length, index + match[0].length + 60)).trim()
    const lower = term.toLowerCase()
    const kind = COUNTY_BY_TOWN[lower] ? (lower === COUNTY_BY_TOWN[lower].toLowerCase() ? 'county' : 'town') : 'county'
    return { value: match[0], kind, snippet }
  }
  if (phrase) {
    const value = phrase[1].trim().replace(/[.,;]+$/, '')
    if (value.length >= 3 && value.length <= 40) {
      return { value, kind: 'area', snippet: phrase[0].trim() }
    }
  }
  return null
}

export function normaliseLocationValue(value: string): string {
  return value.toLowerCase().replace(/\b(county|town|city|estate|area|road|rd|street|st|near|opposite|next to)\b/g, '').replace(/[^a-z0-9]+/g, ' ').trim()
}

export function extractPhones(text: string): string[] {
  const out = new Set<string>()
  const pattern = /(?:\+?254|0)[17]\d{8}\b/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text))) out.add(match[0])
  return [...out]
}

export function extractEmails(text: string): string[] {
  const out = new Set<string>()
  const pattern = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text))) out.add(match[0].toLowerCase())
  return [...out]
}

export function extractWhatsAppLinks(html: string): string[] {
  const out = new Set<string>()
  const pattern = /(?:wa\.me\/|api\.whatsapp\.com\/send\?phone=)(\+?\d{9,15})/gi
  let match: RegExpExecArray | null
  while ((match = pattern.exec(html))) out.add(match[1])
  return [...out]
}
