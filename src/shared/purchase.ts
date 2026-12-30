import { DEMO_THEMES, themeByKey as demoThemeByKey } from './demo'

// The preview, checkout and live site all use the same theme list.
export const PURCHASE_THEMES = DEMO_THEMES

export type PurchaseThemeKey = (typeof PURCHASE_THEMES)[number]['key']

export function themeByKey(key: string) {
  return demoThemeByKey(key) ?? PURCHASE_THEMES[0]
}

export function formatKes(minor: number): string {
  const shillings = Math.round(minor) / 100
  return `KSh ${shillings.toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

