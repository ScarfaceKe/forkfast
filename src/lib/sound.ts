// Central sound service for My Restaurant.
//
// All sounds are original synthesised tones built with the Web Audio API, so
// there are no copyrighted assets and no extra network downloads. Sound is OFF
// by default until the user enables it. Preferences are stored per surface
// (customer storefront, restaurant dashboard, administrator dashboard) in
// localStorage, using the same safe this-browser storage as the cart.

export type SoundContext = 'customer' | 'restaurant' | 'admin'

export interface SoundPrefs {
  enabled: Record<SoundContext, boolean>
  volume: number
}

export const SOUND_STORAGE_KEY = 'my-restaurant-sound-v1'

export const DEFAULT_SOUND_PREFS: SoundPrefs = {
  enabled: { customer: false, restaurant: false, admin: false },
  volume: 0.6,
}

export const SOUND_NAMES = [
  'addToCart',
  'removeFromCart',
  'qtyUp',
  'qtyDown',
  'selection',
  'customisationComplete',
  'openCart',
  'clearCart',
  'success',
  'error',
  'warning',
  'paymentInitiated',
  'paymentSuccess',
  'paymentFailed',
  'orderPlaced',
  'notification',
  'websiteEnquiry',
  'navigation',
  'saveComplete',
  'purchaseSuccess',
] as const
export type SoundName = (typeof SOUND_NAMES)[number]

export const SOUND_LABELS: Record<SoundName, string> = {
  addToCart: 'Add to cart',
  removeFromCart: 'Remove from cart',
  qtyUp: 'Increase quantity',
  qtyDown: 'Decrease quantity',
  selection: 'Select option',
  customisationComplete: 'Customisation complete',
  openCart: 'Open cart',
  clearCart: 'Clear cart',
  success: 'Success',
  error: 'Error',
  warning: 'Warning',
  paymentInitiated: 'Payment started',
  paymentSuccess: 'Payment confirmed',
  paymentFailed: 'Payment failed',
  orderPlaced: 'Order placed',
  notification: 'Notification',
  websiteEnquiry: 'Website enquiry',
  navigation: 'Navigation',
  saveComplete: 'Save complete',
  purchaseSuccess: 'Website purchase',
}

export function clampVolume(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return DEFAULT_SOUND_PREFS.volume
  return Math.min(1, Math.max(0, Math.round(n * 100) / 100))
}

function sanitiseEnabled(value: unknown): Record<SoundContext, boolean> {
  const v = (value ?? {}) as Record<string, unknown>
  return {
    customer: v.customer === true,
    restaurant: v.restaurant === true,
    admin: v.admin === true,
  }
}

export function readSoundPrefs(storage?: Pick<Storage, 'getItem'> | null): SoundPrefs {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
    if (!store) return { ...DEFAULT_SOUND_PREFS, enabled: { ...DEFAULT_SOUND_PREFS.enabled } }
    const raw = store.getItem(SOUND_STORAGE_KEY)
    if (!raw) return { ...DEFAULT_SOUND_PREFS, enabled: { ...DEFAULT_SOUND_PREFS.enabled } }
    const parsed = JSON.parse(raw) as { enabled?: unknown; volume?: unknown }
    return { enabled: sanitiseEnabled(parsed.enabled), volume: clampVolume(parsed.volume) }
  } catch {
    return { ...DEFAULT_SOUND_PREFS, enabled: { ...DEFAULT_SOUND_PREFS.enabled } }
  }
}

export function writeSoundPrefs(prefs: SoundPrefs, storage?: Pick<Storage, 'setItem'> | null): SoundPrefs {
  const clean: SoundPrefs = { enabled: sanitiseEnabled(prefs.enabled), volume: clampVolume(prefs.volume) }
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
    store?.setItem(SOUND_STORAGE_KEY, JSON.stringify(clean))
  } catch {
    // Private mode or full storage: preferences still apply for this visit.
  }
  return clean
}

// ---------------------------------------------------------------------------
// Synthesis

interface ToneStep {
  freq: number
  /** Start offset in seconds from now. */
  at: number
  /** Duration in seconds. */
  dur: number
  type?: OscillatorType
  gain?: number
  /** Optional glide target frequency. */
  to?: number
}

// Each recipe is a short, soft phrase. Kept gentle and low-gain so the app
// sounds premium rather than game-like.
const RECIPES: Record<SoundName, { steps: ToneStep[]; id: string }> = {
  addToCart: { id: 'addToCart', steps: [{ freq: 523, at: 0, dur: 0.09, gain: 0.5 }, { freq: 784, at: 0.07, dur: 0.14, gain: 0.45 }] },
  removeFromCart: { id: 'removeFromCart', steps: [{ freq: 420, at: 0, dur: 0.1, gain: 0.4 }, { freq: 280, at: 0.07, dur: 0.14, gain: 0.32 }] },
  qtyUp: { id: 'qtyUp', steps: [{ freq: 660, at: 0, dur: 0.07, gain: 0.3 }] },
  qtyDown: { id: 'qtyDown', steps: [{ freq: 392, at: 0, dur: 0.07, gain: 0.28 }] },
  selection: { id: 'selection', steps: [{ freq: 700, at: 0, dur: 0.07, gain: 0.32, type: 'triangle' }] },
  customisationComplete: { id: 'customisationComplete', steps: [{ freq: 523, at: 0, dur: 0.08, gain: 0.36 }, { freq: 659, at: 0.07, dur: 0.08, gain: 0.36 }, { freq: 880, at: 0.14, dur: 0.16, gain: 0.38 }] },
  openCart: { id: 'openCart', steps: [{ freq: 320, at: 0, dur: 0.14, gain: 0.26, to: 480 }] },
  clearCart: { id: 'clearCart', steps: [{ freq: 520, at: 0, dur: 0.09, gain: 0.28 }, { freq: 380, at: 0.08, dur: 0.09, gain: 0.26 }, { freq: 260, at: 0.16, dur: 0.14, gain: 0.24 }] },
  success: { id: 'success', steps: [{ freq: 660, at: 0, dur: 0.1, gain: 0.4 }, { freq: 880, at: 0.09, dur: 0.18, gain: 0.42 }] },
  error: { id: 'error', steps: [{ freq: 240, at: 0, dur: 0.12, gain: 0.34, type: 'triangle' }, { freq: 180, at: 0.11, dur: 0.16, gain: 0.3, type: 'triangle' }] },
  warning: { id: 'warning', steps: [{ freq: 440, at: 0, dur: 0.1, gain: 0.32 }, { freq: 392, at: 0.11, dur: 0.14, gain: 0.3 }] },
  paymentInitiated: { id: 'paymentInitiated', steps: [{ freq: 440, at: 0, dur: 0.09, gain: 0.34 }, { freq: 554, at: 0.08, dur: 0.12, gain: 0.34 }] },
  paymentSuccess: { id: 'paymentSuccess', steps: [{ freq: 523, at: 0, dur: 0.12, gain: 0.4 }, { freq: 659, at: 0.09, dur: 0.12, gain: 0.38 }, { freq: 784, at: 0.18, dur: 0.12, gain: 0.38 }, { freq: 1046, at: 0.27, dur: 0.3, gain: 0.4 }] },
  paymentFailed: { id: 'paymentFailed', steps: [{ freq: 330, at: 0, dur: 0.14, gain: 0.36, type: 'triangle' }, { freq: 247, at: 0.13, dur: 0.22, gain: 0.32, type: 'triangle' }] },
  orderPlaced: { id: 'orderPlaced', steps: [{ freq: 523, at: 0, dur: 0.1, gain: 0.38 }, { freq: 659, at: 0.08, dur: 0.1, gain: 0.38 }, { freq: 784, at: 0.16, dur: 0.2, gain: 0.4 }] },
  notification: { id: 'notification', steps: [{ freq: 880, at: 0, dur: 0.1, gain: 0.34 }, { freq: 1174, at: 0.11, dur: 0.16, gain: 0.32 }] },
  websiteEnquiry: { id: 'websiteEnquiry', steps: [{ freq: 587, at: 0, dur: 0.1, gain: 0.38 }, { freq: 784, at: 0.08, dur: 0.1, gain: 0.38 }, { freq: 988, at: 0.16, dur: 0.2, gain: 0.4 }] },
  navigation: { id: 'navigation', steps: [{ freq: 420, at: 0, dur: 0.06, gain: 0.24 }] },
  saveComplete: { id: 'saveComplete', steps: [{ freq: 600, at: 0, dur: 0.08, gain: 0.34 }, { freq: 800, at: 0.07, dur: 0.14, gain: 0.34 }] },
  purchaseSuccess: { id: 'purchaseSuccess', steps: [{ freq: 523, at: 0, dur: 0.12, gain: 0.42 }, { freq: 659, at: 0.09, dur: 0.12, gain: 0.4 }, { freq: 784, at: 0.18, dur: 0.12, gain: 0.4 }, { freq: 1046, at: 0.27, dur: 0.32, gain: 0.42 }] },
}

type AudioCtor = typeof AudioContext

class SoundEngine {
  private ctx: AudioContext | null = null
  private master: GainNode | null = null
  private context: SoundContext = 'customer'
  private prefs: SoundPrefs = readSoundPrefs()
  private active = 0
  private lastPlayed: Record<string, number> = {}

  getPrefs(): SoundPrefs {
    return { enabled: { ...this.prefs.enabled }, volume: this.prefs.volume }
  }

  setContext(context: SoundContext) {
    this.context = context
    this.prefs = readSoundPrefs()
  }

  setEnabled(enabled: boolean): SoundPrefs {
    this.prefs = { ...this.prefs, enabled: { ...this.prefs.enabled, [this.context]: enabled } }
    this.prefs = writeSoundPrefs(this.prefs)
    return this.getPrefs()
  }

  setVolume(volume: number): SoundPrefs {
    this.prefs = writeSoundPrefs({ ...this.prefs, volume: clampVolume(volume) })
    if (this.master && this.ctx) {
      try {
        this.master.gain.setTargetAtTime(this.currentGain(), this.ctx.currentTime, 0.01)
      } catch {
        // ignore
      }
    }
    return this.getPrefs()
  }

  reset(): SoundPrefs {
    const defaults: SoundPrefs = { enabled: { ...DEFAULT_SOUND_PREFS.enabled }, volume: DEFAULT_SOUND_PREFS.volume }
    this.prefs = writeSoundPrefs(defaults)
    return this.getPrefs()
  }

  isEnabled(): boolean {
    return this.prefs.enabled[this.context] === true
  }

  private currentGain(): number {
    // A gentle curve keeps low volume levels usable.
    return Math.pow(this.prefs.volume, 1.4) * 0.5
  }

  private ensureContext(): AudioContext | null {
    if (this.ctx) return this.ctx
    try {
      const Ctor: AudioCtor | undefined =
        typeof window !== 'undefined'
          ? (window.AudioContext as AudioCtor | undefined) ?? ((window as unknown as { webkitAudioContext?: AudioCtor }).webkitAudioContext as AudioCtor | undefined)
          : undefined
      if (!Ctor) return null
      this.ctx = new Ctor()
      this.master = this.ctx.createGain()
      this.master.gain.value = this.currentGain()
      this.master.connect(this.ctx.destination)
      return this.ctx
    } catch {
      return null
    }
  }

  play(name: SoundName, opts: { force?: boolean } = {}): boolean {
    try {
      if (!opts.force && !this.isEnabled()) return false
      if (this.prefs.volume <= 0 && !opts.force) return false
      const ctx = this.ensureContext()
      if (!ctx || !this.master) return false
      if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined)
      const recipe = RECIPES[name]
      const now = ctx.currentTime
      const stamp = Date.now()
      // Throttle the same sound so rapid repeats stay pleasant.
      if (!opts.force && stamp - (this.lastPlayed[recipe.id] ?? 0) < 45) return false
      if (this.active > 8) return false
      this.lastPlayed[recipe.id] = stamp
      this.active += 1
      let remaining = recipe.steps.length
      for (const step of recipe.steps) {
        const osc = ctx.createOscillator()
        const gain = ctx.createGain()
        osc.type = step.type ?? 'sine'
        const start = now + step.at
        const end = start + step.dur
        const peak = Math.max(0.0001, (step.gain ?? 0.35) * 0.6)
        osc.frequency.setValueAtTime(step.freq, start)
        if (step.to) osc.frequency.exponentialRampToValueAtTime(Math.max(1, step.to), end)
        gain.gain.setValueAtTime(0.0001, start)
        gain.gain.exponentialRampToValueAtTime(peak, start + Math.min(0.02, step.dur / 3))
        gain.gain.exponentialRampToValueAtTime(0.0001, end)
        osc.connect(gain)
        gain.connect(this.master)
        osc.start(start)
        osc.stop(end + 0.02)
        osc.onended = () => {
          remaining -= 1
          if (remaining <= 0) this.active = Math.max(0, this.active - 1)
          try {
            osc.disconnect()
            gain.disconnect()
          } catch {
            // ignore
          }
        }
      }
      return true
    } catch {
      return false
    }
  }

  preview(name: SoundName): boolean {
    return this.play(name, { force: true })
  }
}

export const sound = new SoundEngine()

// Semantic helpers used across the app.
export const playAddToCart = () => sound.play('addToCart')
export const playRemoveFromCart = () => sound.play('removeFromCart')
export const playQtyUp = () => sound.play('qtyUp')
export const playQtyDown = () => sound.play('qtyDown')
export const playSelection = () => sound.play('selection')
export const playCustomisationComplete = () => sound.play('customisationComplete')
export const playOpenCart = () => sound.play('openCart')
export const playClearCart = () => sound.play('clearCart')
export const playSuccess = () => sound.play('success')
export const playError = () => sound.play('error')
export const playWarning = () => sound.play('warning')
export const playPaymentSuccess = () => sound.play('paymentSuccess')
export const playPaymentFailed = () => sound.play('paymentFailed')
export const playOrderPlaced = () => sound.play('orderPlaced')
export const playNotification = () => sound.play('notification')
export const playWebsiteEnquiry = () => sound.play('websiteEnquiry')
export const playNavigation = () => sound.play('navigation')
export const playSaveComplete = () => sound.play('saveComplete')
export const playPurchaseSuccess = () => sound.play('purchaseSuccess')
