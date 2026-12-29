import { useState, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router'

import { adminPost } from './lib/api'

const shell = 'min-h-screen bg-zinc-50'

function Frame({ children }: { children: ReactNode }) {
  return (
    <div className={`${shell} flex min-h-screen items-center justify-center px-4 py-16`}>
      <div className="w-full max-w-lg">{children}</div>
    </div>
  )
}

export function AdminSplash() {
  return (
    <div className={`${shell} flex min-h-screen items-center justify-center`}>
      <div className="flex items-center gap-3 text-[14px] text-zinc-500">
        <span className="size-4 animate-spin rounded-full border-2 border-zinc-300 border-t-forest" aria-hidden /> Checking your administrator session…
      </div>
    </div>
  )
}

export function SignInScreen() {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const password = String(form.get('password') ?? '')
    setBusy(true)
    setError(null)
    const result = await adminPost('/api/admin/auth/login', { password })
    if (!result.ok) {
      setBusy(false)
      setError(result.status === 401 ? 'Incorrect password. Try again.' : result.message)
      return
    }
    window.location.assign('/admin')
  }

  return (
    <Frame>
      <div className="overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-sm">
        <div className="bg-forest px-7 py-8 text-white">
          <p className="text-[12px] font-semibold tracking-[0.14em] text-sun uppercase">My Restaurant</p>
          <h1 className="mt-2 text-2xl font-semibold">AI Sales Centre</h1>
          <p className="mt-2 max-w-sm text-[14px] leading-relaxed text-white/70">Internal sales platform for restaurant websites. Administrator access only.</p>
        </div>
        <form onSubmit={submit} className="space-y-4 px-7 py-7">
          <p className="text-[14px] leading-relaxed text-zinc-600">Enter the administrator password to continue.</p>
          <label className="block">
            <span className="mb-1 block text-[12.5px] font-medium text-zinc-700">Administrator password</span>
            <input
              type="password"
              name="password"
              autoComplete="current-password"
              autoFocus
              required
              aria-label="Administrator password"
              className="h-11 w-full rounded-lg border border-zinc-300 bg-white px-3 text-[14px] text-zinc-900 outline-none focus:border-forest focus:ring-2 focus:ring-forest/15"
            />
          </label>
          {error && (
            <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-[12.5px] text-red-700">
              {error}
            </p>
          )}
          <button
            type="submit"
            disabled={busy}
            className="inline-flex h-11 w-full items-center justify-center rounded-lg bg-forest px-4 text-[14px] font-semibold text-white transition-colors hover:bg-forest-2 disabled:opacity-60"
          >
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
          <p className="text-[12px] leading-relaxed text-zinc-500">
            The password is checked on the server and never stored in the browser. Repeated failed attempts are throttled and logged.
          </p>
          <Link to="/" className="inline-block text-[13px] font-medium text-forest hover:underline">
            Back to the storefront
          </Link>
        </form>
      </div>
    </Frame>
  )
}

export function UnavailableScreen({ message }: { message: string }) {
  return (
    <Frame>
      <div className="rounded-2xl border border-amber-200 bg-white p-7 shadow-sm">
        <p className="text-[12px] font-semibold tracking-[0.14em] text-amber-700 uppercase">Not configured</p>
        <h1 className="mt-2 text-xl font-semibold text-zinc-900">The sales platform is not ready on this deployment</h1>
        <p className="mt-2 text-[14px] leading-relaxed text-zinc-600">{message}</p>
        <p className="mt-4 text-[13px] leading-relaxed text-zinc-500">
          The public storefront is unaffected. Add the missing deployment secret and reload.
        </p>
        <Link to="/" className="mt-5 inline-block text-[13px] font-medium text-forest hover:underline">
          Back to the storefront
        </Link>
      </div>
    </Frame>
  )
}
