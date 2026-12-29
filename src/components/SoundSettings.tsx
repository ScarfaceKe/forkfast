import { RefreshCw, Volume2, VolumeX } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { cx } from '../lib/hooks'
import {
  readSoundPrefs,
  sound,
  SOUND_LABELS,
  SOUND_NAMES,
  type SoundContext,
  type SoundName,
  type SoundPrefs,
} from '../lib/sound'

/**
 * Accessible sound control. Sound is off by default; this lets a user turn it
 * on, set the volume, preview each sound and reset to defaults. Preferences
 * are stored per surface so customer, restaurant and admin settings stay
 * independent.
 */
export function SoundSettings({ context = 'customer', tone = 'light', className }: { context?: SoundContext; tone?: 'light' | 'dark'; className?: string }) {
  const [open, setOpen] = useState(false)
  const [prefs, setPrefs] = useState<SoundPrefs>(() => readSoundPrefs())
  const [previewing, setPreviewing] = useState<SoundName | null>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    sound.setContext(context)
    setPrefs(sound.getPrefs())
  }, [context])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open])

  const enabled = prefs.enabled[context] === true

  const toggle = () => {
    sound.setContext(context)
    setPrefs(sound.setEnabled(!enabled))
  }

  const changeVolume = (value: number) => {
    sound.setContext(context)
    setPrefs(sound.setVolume(value))
  }

  const reset = () => {
    sound.setContext(context)
    const next = sound.reset()
    setPrefs(next)
  }

  const preview = (name: SoundName) => {
    setPreviewing(name)
    sound.preview(name)
    window.setTimeout(() => setPreviewing((cur) => (cur === name ? null : cur)), 600)
  }

  const dark = tone === 'dark'

  return (
    <div className={cx('relative', className)}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={enabled ? 'Sound settings, sound on' : 'Sound settings, sound off'}
        className={cx(
          'round inline-flex h-10 items-center gap-1.5 rounded-full px-3 text-[14px] transition-colors',
          dark ? 'text-white hover:bg-white/10' : 'text-zinc-600 hover:bg-zinc-100',
        )}
      >
        {enabled ? <Volume2 className="size-[18px]" aria-hidden /> : <VolumeX className="size-[18px]" aria-hidden />}
        <span className="max-sm:hidden">Sound</span>
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-40" aria-hidden onClick={() => setOpen(false)} />
          <div
            ref={panelRef}
            role="dialog"
            aria-label="Sound settings"
            className={cx(
              'absolute right-0 z-50 mt-2 w-72 rounded-2xl border p-4 shadow-xl',
              dark ? 'border-white/15 bg-forest text-white' : 'border-zinc-200 bg-white text-zinc-900',
            )}
          >
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-[14px] font-semibold">Sound effects</p>
                <p className={cx('text-[12px]', dark ? 'text-white/60' : 'text-zinc-500')}>
                  {enabled ? 'On for this device' : 'Off by default'}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={enabled}
                aria-label="Enable sound effects"
                onClick={toggle}
                className={cx('relative h-7 w-12 shrink-0 rounded-full transition-colors', enabled ? 'bg-sun' : dark ? 'bg-white/20' : 'bg-zinc-300')}
              >
                <span
                  className={cx(
                    'absolute top-1 size-5 rounded-full bg-white shadow transition-all',
                    enabled ? 'left-6' : 'left-1',
                    enabled && dark ? 'bg-forest' : '',
                  )}
                />
              </button>
            </div>

            <label className="mt-4 flex flex-col gap-1.5">
              <span className={cx('flex items-center justify-between text-[12px] font-medium', dark ? 'text-white/80' : 'text-zinc-600')}>
                Volume <span className="tabular-nums">{Math.round(prefs.volume * 100)}%</span>
              </span>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={Math.round(prefs.volume * 100)}
                onChange={(e) => changeVolume(Number(e.target.value) / 100)}
                aria-label="Sound volume"
                className="w-full accent-[var(--color-sun)]"
              />
            </label>

            <p className={cx('mt-4 text-[11px] font-semibold tracking-wide uppercase', dark ? 'text-white/50' : 'text-zinc-400')}>Preview sounds</p>
            <div className="mt-2 grid max-h-48 grid-cols-2 gap-1.5 overflow-y-auto pr-1">
              {SOUND_NAMES.map((name) => (
                <button
                  key={name}
                  type="button"
                  onClick={() => preview(name)}
                  className={cx(
                    'truncate rounded-lg px-2 py-1.5 text-left text-[12px] transition-colors',
                    dark ? 'bg-white/10 hover:bg-white/20' : 'bg-zinc-100 hover:bg-zinc-200',
                    previewing === name && (dark ? 'ring-1 ring-sun' : 'ring-1 ring-zinc-400'),
                  )}
                  title={SOUND_LABELS[name]}
                >
                  {SOUND_LABELS[name]}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={reset}
              className={cx(
                'mt-4 inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium transition-colors',
                dark ? 'bg-white/10 hover:bg-white/20' : 'bg-zinc-100 hover:bg-zinc-200',
              )}
            >
              <RefreshCw className="size-3.5" aria-hidden /> Restore defaults
            </button>
          </div>
        </>
      )}
    </div>
  )
}
