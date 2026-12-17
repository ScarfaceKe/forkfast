export const PURCHASE_THEMES = [
  { key: 'deep-green-gold', label: 'Deep Green + Golden Yellow', primary: '#1f6f43', accent: '#f4c430' },
  { key: 'deep-red-gold', label: 'Deep Red + Warm Gold', primary: '#8b1a1a', accent: '#d4a017' },
  { key: 'navy-amber', label: 'Navy + Amber', primary: '#1e3a5f', accent: '#f59e0b' },
  { key: 'chocolate-sand', label: 'Chocolate + Sand', primary: '#5a3825', accent: '#d9c2a3' },
  { key: 'charcoal-flame', label: 'Charcoal + Flame Orange', primary: '#2b2b2b', accent: '#ff6a00' },
  { key: 'deep-teal-citrus', label: 'Deep Teal + Citrus', primary: '#0f5e5e', accent: '#f5b700' },
] as const

export type PurchaseThemeKey = (typeof PURCHASE_THEMES)[number]['key']

export function themeByKey(key: string) {
  return PURCHASE_THEMES.find((t) => t.key === key) ?? PURCHASE_THEMES[0]
}

export function formatKes(minor: number): string {
  const shillings = Math.round(minor) / 100
  return `KSh ${shillings.toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

