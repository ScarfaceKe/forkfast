import { Bell } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'

import { playNotification, playPaymentSuccess, sound } from '../lib/sound'
import { adminGet } from './lib/api'

interface AdminEvent {
  id: string
  type: 'enquiry' | 'purchase' | 'payment' | 'maintenance'
  title: string
  detail: string
  at: string
}

const SEEN_KEY = 'my-restaurant-admin-seen-notifications'
// Each poll writes an API request metric row and index entry to D1, so keep
// the interval longer. Focus and page loads still refresh immediately.
const POLL_MS = 30_000

function loadSeen(): string[] {
  try {
    const raw = localStorage.getItem(SEEN_KEY)
    const parsed = raw ? (JSON.parse(raw) as unknown) : []
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

function saveSeen(ids: string[]) {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify(ids.slice(-200)))
  } catch {
    // storage unavailable: de-duplication still works for this visit
  }
}

/**
 * Polls the admin notifications endpoint. Real events (new enquiries, new
 * purchases, verified payments) play a sound once. Stable event ids are kept
 * in localStorage, so a reload or a later poll never repeats a sound for the
 * same event, and the first load never plays a burst of old events.
 */
export function AdminNotifications() {
  const [events, setEvents] = useState<AdminEvent[]>([])
  const [unread, setUnread] = useState<Set<string>>(new Set())
  const [open, setOpen] = useState(false)
  const seenRef = useRef<Set<string>>(new Set())
  const initialisedRef = useRef(false)

  const poll = useCallback(async () => {
    const result = await adminGet<{ events: AdminEvent[] }>('/api/admin/notifications')
    if (!result.ok) return
    const list = result.data.events ?? []
    setEvents(list)
    const seen = seenRef.current
    if (!initialisedRef.current) {
      // Seed with everything present at first load; do not play old events.
      for (const e of list) seen.add(e.id)
      initialisedRef.current = true
      saveSeen([...seen])
      return
    }
    const fresh = list.filter((e) => !seen.has(e.id))
    if (!fresh.length) return
    for (const e of fresh) seen.add(e.id)
    saveSeen([...seen])
    setUnread((prev) => {
      const next = new Set(prev)
      for (const e of fresh) next.add(e.id)
      return next
    })
    try {
      sound.setContext('admin')
      if (fresh.some((e) => e.type === 'payment')) playPaymentSuccess()
      else playNotification()
    } catch {
      // Sound must never break the notification list.
    }
  }, [])

  useEffect(() => {
    seenRef.current = new Set(loadSeen())
    initialisedRef.current = false
    void poll()
    const timer = window.setInterval(() => void poll(), POLL_MS)
    const onFocus = () => void poll()
    window.addEventListener('focus', onFocus)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
    }
  }, [poll])

  const toggle = () => {
    setOpen((v) => !v)
    if (!open) setUnread(new Set())
  }

  const count = unread.size

  return (
    <div className="relative">
      <button
        type="button"
        onClick={toggle}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={count ? `${count} new notification${count === 1 ? '' : 's'}` : 'Notifications'}
        className="relative grid size-9 place-items-center rounded-lg text-zinc-600 hover:bg-zinc-100"
      >
        <Bell className="size-[18px]" aria-hidden />
        {count > 0 && (
          <span className="absolute -top-0.5 -right-0.5 grid min-w-4 place-items-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white">
            {count > 9 ? '9+' : count}
          </span>
        )}
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" aria-hidden onClick={() => setOpen(false)} />
          <div role="dialog" aria-label="Notifications" className="absolute right-0 z-50 mt-2 w-80 rounded-2xl border border-zinc-200 bg-white p-2 shadow-xl">
            <p className="px-2 py-1.5 text-[12px] font-semibold text-zinc-500 uppercase">Recent activity</p>
            {events.length === 0 ? (
              <p className="px-2 py-3 text-[13px] text-zinc-500">No notifications yet.</p>
            ) : (
              <ul className="max-h-80 divide-y divide-zinc-100 overflow-y-auto">
                {events.map((e) => (
                  <li key={e.id} className="px-2 py-2">
                    <p className="text-[13px] font-medium text-zinc-900">{e.title}</p>
                    <p className="text-[12px] text-zinc-500">
                      {e.detail ? `${e.detail} · ` : ''}
                      {new Date(e.at).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  )
}
