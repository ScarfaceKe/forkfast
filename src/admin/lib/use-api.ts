import { useEffect, useState } from 'react'

import { adminGet, type ApiFailure } from './api'

export interface QueryState<T> {
  data: T | null
  error: ApiFailure | null
  loading: boolean
  reload: () => void
}

/** Minimal authenticated GET hook: one fetch per path, with a manual reload. */
export function useAdminQuery<T>(path: string): QueryState<T> {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<ApiFailure | null>(null)
  const [loading, setLoading] = useState(true)
  const [nonce, setNonce] = useState(0)

  useEffect(() => {
    let active = true
    setLoading(true)
    adminGet<T>(path).then((result) => {
      if (!active) return
      if (result.ok) {
        setData(result.data)
        setError(null)
      } else {
        setError(result)
      }
      setLoading(false)
    })
    return () => {
      active = false
    }
  }, [path, nonce])

  return { data, error, loading, reload: () => setNonce((n) => n + 1) }
}
