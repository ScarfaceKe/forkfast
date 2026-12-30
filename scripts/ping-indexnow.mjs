// Post-deploy hook: notify IndexNow that marketing content changed.
// Runs automatically via `npm run deploy`; can also be run manually.
const origin = (process.env.APP_ORIGIN || 'https://myrestaurant.cc.cd').replace(/\/+$/, '')
const urls = [
  `${origin}/`,
  `${origin}/sitemap.xml`,
  `${origin}/restaurant-website-kenya/`,
  `${origin}/restaurant-website-cost-kenya/`,
  `${origin}/online-ordering-system-kenya/`,
  `${origin}/blog/`,
]
try {
  const res = await fetch(`${origin}/api/indexnow`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ urlList: urls }),
  })
  const text = await res.text()
  console.log(`IndexNow ping: ${res.status} ${text.slice(0, 200)}`)
} catch (err) {
  console.error('IndexNow ping failed:', err)
  process.exitCode = 0
}
