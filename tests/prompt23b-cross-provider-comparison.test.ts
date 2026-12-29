import { describe, expect, it } from 'vitest'

import { emptyExtraction, type ScreenshotExtractionData } from '../src/shared/screenshot-intelligence'
import { compareProviderExtractions, compareProviderResults } from '../src/server/ai/comparison'

function ex(overrides: Partial<ScreenshotExtractionData> = {}): ScreenshotExtractionData {
  return { ...emptyExtraction(), ...overrides } as ScreenshotExtractionData
}

describe('Cross-provider comparison', () => {
  it('matches identical business names', () => {
    const a = ex({ businessName: 'Alpha Grill', brandName: 'Alpha Grill' })
    const b = ex({ businessName: 'Alpha Grill', brandName: 'Alpha Grill' })
    const result = compareProviderExtractions(a, b)
    const field = result.fields.find((f) => f.field === 'businessName')!
    expect(field.status).toBe('match')
    expect(result.conflicts).toHaveLength(0)
    expect(result.requiresHumanReview).toBe(false)
  })

  it('conflicts on business names', () => {
    const a = ex({ businessName: 'Alpha Grill' })
    const b = ex({ businessName: 'Beta Bites' })
    const result = compareProviderExtractions(a, b)
    const field = result.fields.find((f) => f.field === 'businessName')!
    expect(field.status).toBe('conflict')
    expect(result.conflicts.some((f) => f.field === 'businessName')).toBe(true)
    expect(result.requiresHumanReview).toBe(true)
  })

  it('conflicts on phone numbers', () => {
    const a = ex({ contacts: [{ phone: '0712345678', whatsapp: true, branchName: '', town: '', county: '', estate: '', address: '', evidence: 'a' }] })
    const b = ex({ contacts: [{ phone: '0799999999', whatsapp: false, branchName: '', town: '', county: '', estate: '', address: '', evidence: 'b' }] })
    const result = compareProviderExtractions(a, b)
    const field = result.fields.find((f) => f.field === 'contacts')!
    expect(field.status).toBe('conflict')
    expect(result.requiresHumanReview).toBe(true)
  })

  it('conflicts on locations', () => {
    const a = ex({ locations: [{ county: 'Nairobi', town: 'Nairobi', estate: '', neighbourhood: '', shoppingCentre: '', street: '', address: 'Moi Ave', branchName: '', evidence: 'a' }] })
    const b = ex({ locations: [{ county: 'Mombasa', town: 'Mombasa', estate: '', neighbourhood: '', shoppingCentre: '', street: '', address: 'Beach Rd', branchName: '', evidence: 'b' }] })
    const result = compareProviderExtractions(a, b)
    const field = result.fields.find((f) => f.field === 'locations')!
    expect(field.status).toBe('conflict')
  })

  it('conflicts on websites', () => {
    const a = ex({ websites: ['https://a.example'] })
    const b = ex({ websites: ['https://b.example'] })
    const result = compareProviderExtractions(a, b)
    const field = result.fields.find((f) => f.field === 'websites')!
    expect(field.status).toBe('conflict')
  })

  it('handles incomplete provider responses', () => {
    const a = ex({ businessName: 'Alpha', contacts: [] })
    const b = ex({ businessName: '', contacts: [{ phone: '0712345678', whatsapp: false, branchName: '', town: '', county: '', estate: '', address: '', evidence: 'b' }] })
    const result = compareProviderExtractions(a, b)
    const nameField = result.fields.find((f) => f.field === 'businessName')!
    expect(nameField.status).toBe('missing_groq')
    const contactField = result.fields.find((f) => f.field === 'contacts')!
    expect(contactField.status).toBe('missing_gemini')
    expect(result.requiresHumanReview).toBe(true)
  })

  it('handles missing evidence', () => {
    const a = ex({ businessName: 'Alpha', evidence: [{ field: 'businessName', value: 'Alpha visible' }] })
    const b = ex({ businessName: 'Alpha', evidence: [{ field: 'businessName', value: 'Beta visible' }] })
    const result = compareProviderExtractions(a, b)
    const ev = result.fields.find((f) => f.field === 'evidence')!
    expect(ev.status).toBe('conflict')
  })

  it('preserves both original responses', () => {
    const a = ex({ businessName: 'Alpha' })
    const b = ex({ businessName: 'Beta' })
    const result = compareProviderExtractions(a, b)
    expect(result.preserved.gemini).toBeTruthy()
    expect(result.preserved.groq).toBeTruthy()
  })

  it('records confidence separately', () => {
    const result = compareProviderExtractions({ provider: 'gemini', confidence: 0.9, extraction: ex({ businessName: 'Alpha' }) }, { provider: 'groq', confidence: 0.7, extraction: ex({ businessName: 'Alpha' }) }) as any
    expect(result.confidence.gemini).toBe(0.9)
    expect(result.confidence.groq).toBe(0.7)
  })

  it('supports social handles and menu information', () => {
    const a = ex({ socialProfiles: [{ platform: 'instagram', value: '@alpha', evidence: 'a' }], products: [{ name: 'Burger', price: 'KES 500', category: 'Mains', variations: [] }] })
    const b = ex({ socialProfiles: [{ platform: 'instagram', value: '@alpha', evidence: 'b' }], products: [{ name: 'Burger', price: 'KES 500', category: 'Mains', variations: [] }] })
    const result = compareProviderExtractions(a, b)
    expect(result.fields.find((f) => f.field === 'socialProfiles')!.status).toBe('match')
    expect(result.fields.find((f) => f.field === 'products')!.status).toBe('match')
  })

  it('alias works', () => {
    const a = ex({ businessName: 'Alpha' })
    const b = ex({ businessName: 'Alpha' })
    expect(compareProviderResults(a, b).requiresHumanReview).toBe(false)
  })
})
