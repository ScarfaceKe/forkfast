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
}

export async function useRemoteAuthState(client: ForkfastClient, secret: string): Promise<EncryptedAuthState> {
  const key = deriveKey(secret)
  const cache = new Map<string, any>()

  const readData = async (k: string): Promise<any> => {
    if (cache.has(k)) return cache.get(k)
    let blob: string | null = null
    try {
      const res = await client.get('/api/internal/whatsapp/events/auth/get', { key: k })
      blob = (res && typeof res.value === 'string') ? res.value : null
    } catch {
      blob = null
    }
    if (!blob) {
      cache.set(k, null)
      return null
    }
    try {
      const json = decrypt(blob, key)
      const val = JSON.parse(json, BufferJSON.reviver)
      cache.set(k, val)
      return val
    } catch {
      cache.set(k, null)
      return null
    }
  }

  const writeData = async (k: string, v: any): Promise<void> => {
    const json = JSON.stringify(v, BufferJSON.replacer)
    const blob = encrypt(json, key)
    cache.set(k, v)
    await client.push('/api/internal/whatsapp/events/auth/set', { key: k, value: blob })
  }

  const deleteData = async (k: string): Promise<void> => {
    cache.delete(k)
    cache.set(k, null)
    await client.push('/api/internal/whatsapp/events/auth/delete', { key: k })
  }

  let creds: AuthenticationCreds = (await readData('creds') as AuthenticationCreds | null) ?? initAuthCreds()

  const saveCreds = async (): Promise<void> => {
    await writeData('creds', creds)
  }

  const keys: SignalKeyStore = {
    get: async (type, ids) => {
      const result: Record<string, any> = {}
      for (const id of ids) {
        const val = await readData(`${type}:${id}`)
        if (val != null) result[id] = val
      }
      return result
    },
    set: async (data) => {
      for (const [type, entries] of Object.entries(data)) {
        for (const [id, value] of Object.entries(entries as Record<string, any>)) {
          if (value == null) await deleteData(`${type}:${id}`)
          else await writeData(`${type}:${id}`, value)
        }
      }
    },
  }

  return {
    state: { creds, keys },
    saveCreds,
    clear: async () => {
      cache.clear()
      await client.push('/api/internal/whatsapp/events/auth/clear', {})
    },
  }
}