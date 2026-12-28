import { getPlatformProxy } from 'wrangler'

import type { Env } from '../src/server/env'

// Tests run against a real local D1 database in workerd via wrangler's platform
// proxy: the same SQL, constraints and triggers the deployed Worker uses.
export interface TestEnv {
  env: Env
  dispose: () => Promise<void>
}

export async function createTestEnv(overrides: Partial<Env> = {}): Promise<TestEnv> {
  const proxy = await getPlatformProxy<Env>({
    configPath: 'wrangler.jsonc',
    persist: false,
  })
  // The platform proxy reads .dev.vars, which may hold QA email secrets. Tests
  // must start from a clean slate; any file that needs a key sets it explicitly.
  const env = { ...proxy.env, EMAIL_API_KEY: '', EMAIL_WEBHOOK_SECRET: '', EMAIL_UNSUBSCRIBE_SECRET: '', EMAIL_TEST_RECIPIENT: '', EMAIL_API_BASE_URL: '', OTP_TEST_MODE: 'true', ...overrides } as Env
  return { env, dispose: proxy.dispose }
}

/** Minimal in-memory R2 stand-in: same put/get/delete calls the real bucket gets. */
export function createMemoryBucket() {
  const objects = new Map<string, { data: ArrayBuffer; contentType: string | null }>()
  const bucket = {
    put: async (key: string, value: ArrayBuffer | Uint8Array | string, options?: { httpMetadata?: { contentType?: string } }) => {
      const data =
        typeof value === 'string'
          ? new TextEncoder().encode(value).buffer
          : value instanceof Uint8Array
            ? value.slice().buffer
            : value
      objects.set(key, { data, contentType: options?.httpMetadata?.contentType ?? null })
      return { key }
    },
    get: async (key: string) => {
      const object = objects.get(key)
      if (!object) return null
      return { body: new Response(object.data).body, size: object.data.byteLength, httpMetadata: { contentType: object.contentType } }
    },
    delete: async (key: string) => {
      objects.delete(key)
    },
    has: (key: string) => objects.has(key),
    keys: () => [...objects.keys()],
  }
  return bucket
}

export const executionContext = {
  waitUntil: () => undefined,
  passThroughOnException: () => undefined,
} as unknown as ExecutionContext

export const stubAssets = {
  fetch: async () => new Response('asset', { status: 200 }),
} as unknown as Fetcher

export function jsonRequest(url: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}
