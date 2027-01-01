import { BufferJSON, initAuthCreds, type AuthenticationCreds, type AuthenticationState, type SignalKeyStore } from '@whiskeysockets/baileys'
import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto'
import type { ForkfastClient } from './forkfast-client.js'

function deriveKey(secret: string): Buffer {
  return createHash('sha256').update(secret).digest()
}

function encrypt(plaintext: string, key: Buffer): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `${iv.toString('base64')}.${tag.toString('base64')}.${enc.toString('base64')}`
}

function decrypt(blob: string, key: Buffer): string {
  const [ivB64, tagB64, dataB64] = blob.split('.')
  const iv = Buffer.from(ivB64, 'base64')
  const tag = Buffer.from(tagB64, 'base64')
  const data = Buffer.from(dataB64, 'base64')
  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)
  const dec = Buffer.concat([decipher.update(data), decipher.final()])
  return dec.toString('utf8')
}

export interface EncryptedAuthState {
  state: AuthenticationState
  saveCreds: () => Promise<void>
  clear: () => Promise<void>
  epoch: () => string
}

// The current session's keys live under "<epoch>|<key>". Clearing the auth
// state writes one row with a new epoch and leaves the old rows behind; the
// worker sweeps them slowly. Deleting a full key set used to cost tens of
// thousands of D1 row writes per clear.
const EPOCH_KEY = '__epoch__'
const newEpoch = (): string => randomBytes(8).toString('hex')

export async function useRemoteAuthState(client: ForkfastClient, secret: string): Promise<EncryptedAuthState> {
  const key = deriveKey(secret)
  // Plaintext JSON of each cached value (or null when the key is missing).
  const cache = new Map<string, string | null>()

  const loadEpoch = async (): Promise<string> => {
    let res: any = null
    let lastError: unknown = null
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        res = await client.get('/api/internal/whatsapp/events/auth/get', { key: EPOCH_KEY })
        if (!res || typeof res !== 'object') throw new Error('empty response from worker')
        lastError = null
        break
      } catch (e) {
        lastError = e
        await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)))
      }
    }
    if (lastError) {
      // Never treat a failed read as "no saved session". A new epoch on a
      // temporary worker error hides the linked phone and asks for a new QR.
      throw new Error(`Could not read WhatsApp auth epoch: ${lastError instanceof Error ? lastError.message : String(lastError)}`)
    }
    // The worker usually wraps the reply as { ok, data: { value } }.
    const payload = res.data && typeof res.data === 'object' ? res.data : res
    if (typeof payload.value === 'string' && payload.value) return String(payload.value)
    // No epoch yet (first start ever). Only now create a fresh one.
    const fresh = newEpoch()
    await client.push('/api/internal/whatsapp/events/auth/set', { key: EPOCH_KEY, value: fresh })
    return fresh
  }

  let epoch = await loadEpoch()
  const scoped = (k: string): string => `${epoch}|${k}`

  const readData = async (k: string): Promise<any> => {
    const cached = cache.get(k)
    if (cached !== undefined) return cached === null ? null : JSON.parse(cached, BufferJSON.reviver)
    let blob: string | null = null
    let lastError: unknown = null
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await client.get('/api/internal/whatsapp/events/auth/get', { key: k })
        if (!res || typeof res !== 'object') throw new Error('empty response from worker')
        const payload = (res as any).data && typeof (res as any).data === 'object' ? (res as any).data : res
        blob = typeof payload.value === 'string' ? payload.value : null
        lastError = null
        break
      } catch (e) {
        lastError = e
        await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)))
      }
    }
    if (lastError) {
      // Never treat a failed read as "no saved session". That would throw away
      // a working pairing and ask for a new QR code.
      throw new Error(`Could not read WhatsApp auth key "${k}": ${lastError instanceof Error ? lastError.message : String(lastError)}`)
    }
    if (!blob) {
      cache.set(k, null)
      return null
    }
    let json: string
    let value: any
    try {
      json = decrypt(blob, key)
      value = JSON.parse(json, BufferJSON.reviver)
    } catch {
      throw new Error(`Could not decrypt WhatsApp auth key "${k}"`)
    }
    cache.set(k, json)
    return value
  }

  // Serialise writes so an older value can never overwrite a newer one.
  let writeChain: Promise<void> = Promise.resolve()
  const queueWrite = (fn: () => Promise<void>): Promise<void> => {
    const next = writeChain.then(fn, fn)
    writeChain = next.catch(() => {})
    return next
  }

  const encode = (value: any): { json: string; blob: string } => {
    const json = JSON.stringify(value, BufferJSON.replacer)
    return { json, blob: encrypt(json, key) }
  }

  // Skips values that match the cache, so repeated identical writes cost nothing.
  const setOne = async (k: string, value: any): Promise<void> => {
    const { json, blob } = encode(value)
    if (cache.has(k) && cache.get(k) === json) return
    cache.set(k, json)
    await client.push('/api/internal/whatsapp/events/auth/set', { key: k, value: blob })
  }

  const setMany = async (entries: Array<{ k: string; value: any }>): Promise<void> => {
    const changed: Array<{ key: string; value: string }> = []
    for (const { k, value } of entries) {
      const { json, blob } = encode(value)
      if (cache.has(k) && cache.get(k) === json) continue
      cache.set(k, json)
      changed.push({ key: k, value: blob })
    }
    if (changed.length === 0) return
    try {
      await client.push('/api/internal/whatsapp/events/auth/set-batch', { items: changed })
    } catch {
      // Older worker without the batch endpoint: fall back to single writes.
      for (const item of changed) await client.push('/api/internal/whatsapp/events/auth/set', item)
    }
  }

  const deleteData = async (k: string): Promise<void> => {
    if (cache.has(k) && cache.get(k) === null) return
    cache.set(k, null)
    await client.push('/api/internal/whatsapp/events/auth/delete', { key: k })
  }

  const state: AuthenticationState = {
    creds: (await readData(scoped('creds')) as AuthenticationCreds | null) ?? initAuthCreds(),
    keys: undefined as unknown as SignalKeyStore,
  }

  const saveCreds = async (): Promise<void> => {
    await queueWrite(() => setOne(scoped('creds'), state.creds))
  }

  const keys: SignalKeyStore = {
    get: async (type, ids) => {
      const result: Record<string, any> = {}
      for (const id of ids) {
        const val = await readData(scoped(`${type}:${id}`))
        if (val != null) result[id] = val
      }
      return result
    },
    set: async (data) => {
      const entries: Array<{ k: string; value: any }> = []
      const deletions: string[] = []
      for (const [type, entriesOfType] of Object.entries(data)) {
        for (const [id, value] of Object.entries(entriesOfType as Record<string, any>)) {
          const k = scoped(`${type}:${id}`)
          if (value == null) deletions.push(k)
          else entries.push({ k, value })
        }
      }
      if (entries.length || deletions.length) {
        await queueWrite(async () => {
          if (entries.length) await setMany(entries)
          for (const k of deletions) await deleteData(k)
        })
      }
    },
  }

  state.keys = keys

  return {
    state,
    saveCreds,
    epoch: () => epoch,
    clear: async () => {
      epoch = newEpoch()
      cache.clear()
      state.creds = initAuthCreds()
      await queueWrite(async () => {
        await client.push('/api/internal/whatsapp/events/auth/set', { key: EPOCH_KEY, value: epoch })
      })
      // Best-effort cleanup of a bounded number of rows from old epochs.
      try {
        await client.push('/api/internal/whatsapp/events/auth/sweep', { epoch })
      } catch {
        // The daily worker sweep will catch up.
      }
    },
  }
}
