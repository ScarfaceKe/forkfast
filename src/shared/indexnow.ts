export const INDEXNOW_KEY = '1234567890abcdef1234567890abcdef'

// Marketing URLs worth notifying IndexNow about. Shared by the daily cron and
// the content-change hook so the two stay in sync.
const BLOG_SLUGS = [
  'how-to-get-restaurant-website-kenya',
  'best-online-ordering-system-kenya',
  'why-restaurant-needs-website-kenya',
  'restaurant-website-cost-kenya',
  'mpesa-online-ordering-restaurants-kenya',
  'increase-restaurant-sales-online-kenya',
  'restaurant-website-design-kenya',
  'restaurant-delivery-ordering-system-kenya',
  'take-food-orders-online-kenya',
  'restaurant-menu-online-kenya',
  'small-restaurant-website-kenya',
  'rank-restaurant-google-kenya',
  'monthly-vs-lifetime-restaurant-website-kenya',
]

export function marketingUrls(origin: string): string[] {
  const clean = origin.replace(/\/+$/, '')
  const urls = [`${clean}/`, `${clean}/sitemap.xml`]
  for (const slug of ['restaurant-website-kenya', 'restaurant-website-cost-kenya', 'online-ordering-system-kenya']) urls.push(`${clean}/${slug}/`)
  urls.push(`${clean}/blog/`)
  urls.push(`${clean}/blog/rss.xml`)
  for (const slug of BLOG_SLUGS) urls.push(`${clean}/blog/${slug}/`)
  return urls
}

export async function pingIndexNow(origin: string, urlList: string[]): Promise<void> {
  const cleanOrigin = origin.replace(/\/+$/, '')
  let host = ''
  try {
    host = new URL(cleanOrigin).hostname
  } catch {
    return
  }
  const keyLocation = `${cleanOrigin}/${INDEXNOW_KEY}.txt`
  const list = urlList.length ? urlList : [`${cleanOrigin}/`]
  try {
    await fetch('https://api.indexnow.org/indexnow', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ host, key: INDEXNOW_KEY, keyLocation, urlList: list }),
    })
  } catch {
    // Network errors must not break the calling flow.
  }
}