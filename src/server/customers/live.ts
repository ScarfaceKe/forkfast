import { DEMO_STYLE_THEME } from '../../shared/demo'
import type { SiteContent, SiteProduct } from '../../worker/site'

export interface LiveSite {
  websiteId: string
  subdomain: string | null
  businessName: string
  category: string
  themeKey: string
  content: SiteContent
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

async function hydrate(db: D1Database, row: any): Promise<LiveSite> {
  const content = parseJson<SiteContent>(row.preview_content, {})
  if (!Array.isArray(content.products)) content.products = []
  const onboarding = await db
    .prepare('SELECT * FROM onboarding_submissions WHERE website_id = ?')
    .bind(row.id)
    .first<any>()

  if (onboarding) {
    if (onboarding.business_description) content.about = onboarding.business_description
    if (onboarding.location) content.location = onboarding.location
    if (onboarding.phone || onboarding.whatsapp) content.contactPhone = onboarding.phone || onboarding.whatsapp
    if (onboarding.delivery_arrangements || onboarding.collection_arrangements) {
      content.deliveryNote = onboarding.delivery_arrangements || onboarding.collection_arrangements
    }
    const rawProducts = parseJson<any[]>(onboarding.products_json, [])
    const prices = parseJson<Record<string, unknown>>(onboarding.product_prices_json, {})
    const photos = parseJson<string[]>(onboarding.product_photos_json, [])
    if (rawProducts.length) {
      content.products = rawProducts.map((item, index) => {
        if (typeof item === 'string') {
          const price = prices[item]
          return {
            name: item,
            description: '',
            price: typeof price === 'number' || typeof price === 'string' ? price : null,
            image: typeof photos[index] === 'string' ? photos[index] : null,
          } satisfies SiteProduct
        }
        const name = String(item?.name ?? item?.title ?? 'Menu item')
        const price = item?.price ?? prices[name]
        return {
          name,
          description: String(item?.description ?? ''),
          price: typeof price === 'number' || typeof price === 'string' ? price : null,
          image: typeof item?.image === 'string' && item.image ? item.image : (typeof photos[index] === 'string' ? photos[index] : null),
        } satisfies SiteProduct
      })
    }
  }

  const businessName = row.business_name || row.preview_business_name || 'Our restaurant'
  return {
    websiteId: row.id,
    subdomain: row.subdomain ?? null,
    businessName,
    category: row.category || 'restaurant',
    themeKey: row.theme_key || row.preview_theme || DEMO_STYLE_THEME,
    content,
  }
}

async function loadByRef(db: D1Database, ref: string): Promise<LiveSite | null> {
  const row = await db
    .prepare(
      `SELECT w.id, w.subdomain, w.business_name, w.theme_key, w.status,
              p.category, p.content AS preview_content, p.theme AS preview_theme, p.business_name AS preview_business_name
         FROM customer_websites w
         LEFT JOIN demo_previews p ON p.id = w.preview_id
        WHERE (w.subdomain = ? OR w.id = ? OR w.project_ref = ?)
        LIMIT 1`,
    )
    .bind(ref, ref, ref)
    .first<any>()
  if (!row || row.status !== 'live') return null
  return hydrate(db, row)
}

/** Live site by subdomain, website id or project reference (used by /site/:ref). */
export async function findLiveSiteByRef(db: D1Database, ref: string): Promise<LiveSite | null> {
  if (!ref) return null
  return loadByRef(db, ref.trim())
}

/** Live site by request hostname: assigned subdomain under forkfast.app or a verified custom domain. */
export async function findLiveSiteForHost(db: D1Database, hostname: string): Promise<LiveSite | null> {
  const host = hostname.trim().toLowerCase().replace(/\.$/, '')
  if (!host) return null
  if (host.endsWith('.forkfast.app')) {
    const subdomain = host.slice(0, -'.forkfast.app'.length)
    if (!subdomain || subdomain.includes('.')) return null
    return loadByRef(db, subdomain)
  }
  const row = await db
    .prepare(
      `SELECT w.id, w.subdomain, w.business_name, w.theme_key, w.status,
              p.category, p.content AS preview_content, p.theme AS preview_theme, p.business_name AS preview_business_name
         FROM customer_websites w
         LEFT JOIN demo_previews p ON p.id = w.preview_id
        WHERE lower(w.custom_domain) = ? AND w.status = 'live' AND w.domain_status IN ('verified', 'active')
        LIMIT 1`,
    )
    .bind(host)
    .first<any>()
  if (!row) return null
  return hydrate(db, row)
}
