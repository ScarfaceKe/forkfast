import { describe, it, expect } from 'vitest'

import {
  clampVolume,
  DEFAULT_SOUND_PREFS,
  readSoundPrefs,
  SOUND_NAMES,
  SOUND_STORAGE_KEY,
  writeSoundPrefs,
} from '../src/lib/sound'

function fakeStorage(initial?: string) {
  const map = new Map<string, string>()
  if (initial !== undefined) map.set(SOUND_STORAGE_KEY, initial)
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => void map.set(k, v),
    dump: () => map.get(SOUND_STORAGE_KEY),
  }
}

describe('sound preferences', () => {
  it('is off by default for every surface', () => {
    const storage = fakeStorage()
    const prefs = readSoundPrefs(storage)
    expect(prefs.enabled).toEqual({ customer: false, restaurant: false, admin: false })
    expect(prefs).toEqual(DEFAULT_SOUND_PREFS)
  })

  it('persists enabled state per surface and volume', () => {
    const storage = fakeStorage()
    writeSoundPrefs({ enabled: { customer: true, restaurant: false, admin: true }, volume: 0.4 }, storage)
    const read = readSoundPrefs(storage)
    expect(read.enabled.customer).toBe(true)
    expect(read.enabled.admin).toBe(true)
    expect(read.enabled.restaurant).toBe(false)
    expect(read.volume).toBe(0.4)
  })

  it('falls back to defaults on corrupt or hostile storage', () => {
    expect(readSoundPrefs(fakeStorage('not json')).enabled.customer).toBe(false)
    const weird = readSoundPrefs(fakeStorage(JSON.stringify({ enabled: { customer: 'yes' }, volume: 'loud' })))
    expect(weird.enabled).toEqual({ customer: false, restaurant: false, admin: false })
    expect(weird.volume).toBe(DEFAULT_SOUND_PREFS.volume)
  })

  it('clamps volume to 0..1', () => {
    expect(clampVolume(-3)).toBe(0)
    expect(clampVolume(12)).toBe(1)
    expect(clampVolume(0.456)).toBe(0.46)
    expect(clampVolume('nope')).toBe(DEFAULT_SOUND_PREFS.volume)
  })

  it('exposes the full semantic sound library', () => {
    expect(SOUND_NAMES).toContain('addToCart')
    expect(SOUND_NAMES).toContain('removeFromCart')
    expect(SOUND_NAMES).toContain('paymentSuccess')
    expect(SOUND_NAMES).toContain('websiteEnquiry')
    expect(SOUND_NAMES).toContain('notification')
    expect(SOUND_NAMES.length).toBeGreaterThanOrEqual(12)
  })
})
