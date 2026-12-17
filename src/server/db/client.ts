// Centralised database access. Every query in the sales platform goes through
// these helpers so binding, typing and error handling stay in one place.
import type { Env } from '../env'

export class DatabaseUnavailableError extends Error {
  constructor() {
    super('The sales database is not configured for this environment.')
    this.name = 'DatabaseUnavailableError'
  }
}

export function requireDb(env: Env): D1Database {
  if (!env.DB) throw new DatabaseUnavailableError()
  return env.DB
}

export const newId = (): string => crypto.randomUUID()

export const nowIso = (): string => new Date().toISOString()

/** ISO timestamp `seconds` from now, used for job run times and leases. */
export const isoIn = (seconds: number): string => new Date(Date.now() + seconds * 1000).toISOString()

export async function all<T>(db: D1Database, sql: string, ...params: unknown[]): Promise<T[]> {
  const result = await db
    .prepare(sql)
    .bind(...params)
    .all<T>()
  return result.results ?? []
}

export async function first<T>(db: D1Database, sql: string, ...params: unknown[]): Promise<T | null> {
  return db
    .prepare(sql)
    .bind(...params)
    .first<T>()
}

export async function run(db: D1Database, sql: string, ...params: unknown[]): Promise<number> {
  const result = await db
    .prepare(sql)
    .bind(...params)
    .run()
  return result.meta?.changes ?? 0
}

/** Parses a JSON text column without throwing on bad data. */
export function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback
  try {
    return JSON.parse(value) as T
  } catch {
    return fallback
  }
}
