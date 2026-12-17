import Database from 'better-sqlite3'
import { BufferJSON, initAuthCreds, type AuthenticationCreds, type AuthenticationState, type SignalKeyStore } from '@whiskeysockets/baileys'
import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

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
  saveCreds: () => void
  clear: () => void
}

export function useEncryptedSqliteAuthState(dbPath: string, secret: string): EncryptedAuthState {
  mkdirSync(dirname(dbPath), { recursive: true })
  const db = new Database(dbPath)
  db.pragma('journal_mode = WAL')
  db.exec('CREATE TABLE IF NOT EXISTS auth_keys (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  const key = deriveKey(secret)

  const readRow = (k: string): string | null => {
    const row = db.prepare('SELECT value FROM auth_keys WHERE key = ?').get(k) as { value: string } | undefined
    return row?.value ?? null
  }
  const writeRow = (k: string, v: string) => {
    db.prepare('INSERT INTO auth_keys (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v)
  }
  const deleteRow = (k: string) => {
    db.prepare('DELETE FROM auth_keys WHERE key = ?').run(k)
  }

  const readData = (k: string): any => {
    const blob = readRow(k)
    if (!blob) return null
    try {
      const json = decrypt(blob, key)
      return JSON.parse(json, BufferJSON.reviver)
    } catch {
      return null
    }
  }
  const writeData = (k: string, v: any) => {
    const json = JSON.stringify(v, BufferJSON.replacer)
    writeRow(k, encrypt(json, key))
  }

  let creds: AuthenticationCreds = (readData('creds') as AuthenticationCreds | null) ?? initAuthCreds()

  const saveCreds = () => {
    writeData('creds', creds)
  }

  const keys: SignalKeyStore = {
    get: (type, ids) => {
      const result: Record<string, any> = {}
      for (const id of ids) {
        const val = readData(`${type}:${id}`)
        if (val != null) result[id] = val
      }
      return result
    },
    set: (data) => {
      for (const [type, entries] of Object.entries(data)) {
        for (const [id, value] of Object.entries(entries as Record<string, any>)) {
          if (value == null) deleteRow(`${type}:${id}`)
          else writeData(`${type}:${id}`, value)
        }
      }
    },
  }

  return {
    state: { creds, keys },
    saveCreds,
    clear: () => {
      db.exec('DELETE FROM auth_keys')
    },
  }
}