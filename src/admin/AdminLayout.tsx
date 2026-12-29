import { LogOut, Menu, X } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link, NavLink, useLocation } from 'react-router'

import type { SessionResponse } from '../shared/sales-api'
import { SoundSettings } from '../components/SoundSettings'
import { cx } from '../lib/hooks'
import { AdminNotifications } from './AdminNotifications'
import { ADMIN_NAV, labelFor } from './nav'

function initials(email: string, name: string | null): string {
  const source = (name ?? email).trim()
  const parts = source.split(/[\s@.]+/).filter(Boolean)
  return ((parts[0]?.[0] ?? '?') + (parts[1]?.[0] ?? '')).toUpperCase()
}

function SidebarContent({ session, onNavigate }: { session: SessionResponse; onNavigate?: () => void }) {
  return (
    <div className="flex h-full flex-col bg-forest text-white">
      <div className="flex items-center justify-between gap-2 px-5 py-5">
        <Link to="/admin" onClick={onNavigate} className="min-w-0">
          <p className="text-[11px] font-semibold tracking-[0.16em] text-sun uppercase">My Restaurant</p>
          <p className="truncate text-[16px] font-semibold">AI Sales Centre</p>
        </Link>
        <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-white/80 uppercase">
          {session.system.appEnv}
        </span>
      </div>

      <nav aria-label="Admin" className="flex-1 space-y-5 overflow-y-auto px-3 pb-4">
        {ADMIN_NAV.map((group) => (
          <div key={group.label}>
            <p className="px-2 pb-1.5 text-[10px] font-semibold tracking-[0.14em] text-white/40 uppercase">{group.label}</p>
            <ul className="space-y-0.5">
              {group.items.map((item) => (
                <li key={item.to}>
                  <NavLink
                    to={item.to}
                    end={item.to === '/admin'}
                    onClick={onNavigate}
                    className={({ isActive }) =>
                      cx(
                        'flex min-h-9 items-center gap-2.5 rounded-lg px-2.5 text-[13.5px] font-medium transition-colors',
                        isActive ? 'bg-white/15 text-white' : 'text-white/70 hover:bg-white/10 hover:text-white',
                      )
                    }
                  >
                    <item.icon className="size-4 shrink-0" aria-hidden />
                    <span className="truncate">{item.label}</span>
                    {item.stage && (
                      <span className="ml-auto rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold text-white/60">
                        S{item.stage}
                      </span>
                    )}
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>

      <div className="border-t border-white/10 px-4 py-4">
        <div className="flex items-center gap-2.5">
          <span className="grid size-8 shrink-0 place-items-center rounded-full bg-sun text-[12px] font-bold text-forest">
            {initials(session.admin.email, session.admin.displayName)}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] font-medium">{session.admin.displayName ?? session.admin.email}</p>
            <p className="truncate text-[11px] text-white/50">
              {session.admin.role} · {session.admin.email}
            </p>
          </div>
          <form method="post" action="/auth/freebuff/signout">
            <button
              type="submit"
              aria-label="Sign out"
              className="grid size-8 place-items-center rounded-lg text-white/60 transition-colors hover:bg-white/10 hover:text-white"
            >
              <LogOut className="size-4" aria-hidden />
            </button>
          </form>
        </div>
      </div>
    </div>
  )
}

export function AdminLayout({ session, children }: { session: SessionResponse; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const { pathname } = useLocation()
  const title = labelFor(pathname)

  return (
    <div className="min-h-screen bg-zinc-50 text-zinc-900">
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-64 lg:block">
        <SidebarContent session={session} />
      </aside>

      {open && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-black/50" onClick={() => setOpen(false)} aria-hidden />
          <div className="absolute inset-y-0 left-0 w-72 max-w-[85%] shadow-xl">
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close menu"
              className="absolute top-4 right-3 z-10 grid size-8 place-items-center rounded-lg text-white/70 hover:bg-white/10"
            >
              <X className="size-4" aria-hidden />
            </button>
            <SidebarContent session={session} onNavigate={() => setOpen(false)} />
          </div>
        </div>
      )}

      <div className="lg:pl-64">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-zinc-200 bg-white/95 px-4 backdrop-blur sm:px-6">
          <button
            type="button"
            onClick={() => setOpen(true)}
            aria-label="Open menu"
            className="grid size-9 place-items-center rounded-lg text-zinc-600 hover:bg-zinc-100 lg:hidden"
          >
            <Menu className="size-5" aria-hidden />
          </button>
          <p className="text-[14px] font-semibold text-zinc-800">{title}</p>
          <div className="ml-auto flex items-center gap-2 text-[12px] text-zinc-500">
            <AdminNotifications />
            <SoundSettings context="admin" tone="light" />
            <span className="hidden sm:inline">
              {session.system.timezone} · {session.system.currency}
            </span>
            <span className="hidden size-1 rounded-full bg-zinc-300 sm:inline" aria-hidden />
            <span className="hidden sm:inline">Signed in as {session.admin.email}</span>
          </div>
        </header>
        <main className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">{children}</main>
      </div>
    </div>
  )
}
