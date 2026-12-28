// Merchant payment connection management.
// MegaPay API keys are encrypted at rest with AES-GCM using a key derived from
// the deployment secret MEGAPAY_ENCRYPTION_KEY. There is no built-in fallback
// key: without the secret, credentials cannot be stored or decrypted.

import type { Env } from '../env'
import { nowIso, newId } from '../db/client'

const encoder = new TextEncoder()

/** Returns the deployment encryption key or throws when it is missing. */
export function megapaySecret(env: Pick<Env, 'MEGAPAY_ENCRYPTION_KEY'>): string {
  const secret = (env.MEGAPAY_ENCRYPTION_KEY ?? '').trim()
  if (secret.length < 32) {
    throw new Error('MEGAPAY_ENCRYPTION_KEY must be set to at least 32 characters before connecting MegaPay.')
  }
  return secret
}

async function getEncryptionKey(secret: string, salt: Uint8Array): Promise<CryptoKey> {
  if (!secret || secret.length < 32) throw new Error('MEGAPAY_ENCRYPTION_KEY is missing or too short.')
  const keyMaterial = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'PBKDF2' }, false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: salt as unknown as BufferSource, iterations: 100000, hash: 'SHA-256' },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

const toBase64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes))
const fromBase64 = (value: string): Uint8Array => Uint8Array.from(atob(value), (c) => c.charCodeAt(0))

/** Format: v2:<base64(salt[16] + iv[12] + ciphertext)>. */
export async function encryptApiKey(apiKey: string, secret: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await getEncryptionKey(secret, salt)
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(apiKey))
  const combined = new Uint8Array(salt.length + iv.length + encrypted.byteLength)
  combined.set(salt)
  combined.set(iv, salt.length)
  combined.set(new Uint8Array(encrypted), salt.length + iv.length)
  return `v2:${toBase64(combined)}`
}

export async function decryptApiKey(encrypted: string, secret: string): Promise<string> {
  if (!encrypted.startsWith('v2:')) throw new Error('Unsupported credential format. Re-enter the MegaPay API key.')
  const combined = fromBase64(encrypted.slice(3))
  if (combined.length < 30) throw new Error('Stored credential is corrupted.')
  const salt = combined.slice(0, 16)
  const iv = combined.slice(16, 28)
  const data = combined.slice(28)
  const key = await getEncryptionKey(secret, salt)
  const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data)
  return new TextDecoder().decode(decrypted)
}

export interface ConnectionRow {
  id: string
  tenantType: string
  tenantId: string
  megapayEmail: string
  encryptedApiKey: string
  accountLabel: string | null
  linkedDestination: string | null
  connectionStatus: string
  verificationStatus: string
  connectedAt: string | null
  lastTestAt: string | null
  lastTestResult: string | null
  lastPaymentAt: string | null
  createdAt: string
  updatedAt: string
}

function mapConnection(row: any): ConnectionRow {
  return {
    id: row.id,
    tenantType: row.tenant_type,
    tenantId: row.tenant_id,
    megapayEmail: row.megapay_email,
    encryptedApiKey: row.encrypted_api_key,
    accountLabel: row.account_label,
    linkedDestination: row.linked_destination,
    connectionStatus: row.connection_status,
    verificationStatus: row.verification_status,
    connectedAt: row.connected_at,
    lastTestAt: row.last_test_at,
    lastTestResult: row.last_test_result,
    lastPaymentAt: row.last_payment_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export async function getConnection(db: D1Database, tenantType: string, tenantId: string): Promise<ConnectionRow | null> {
  const row = await db.prepare(
    'SELECT * FROM merchant_payment_connections WHERE tenant_type = ? AND tenant_id = ?'
  ).bind(tenantType, tenantId).first<any>()
  return row ? mapConnection(row) : null
}

export async function getConnectionById(db: D1Database, id: string): Promise<ConnectionRow | null> {
  const row = await db.prepare('SELECT * FROM merchant_payment_connections WHERE id = ?').bind(id).first<any>()
  return row ? mapConnection(row) : null
}

export async function upsertConnection(
  db: D1Database,
  secret: string,
  tenantType: string,
  tenantId: string,
  megapayEmail: string,
  apiKey: string,
  accountLabel?: string,
): Promise<ConnectionRow> {
  const existing = await getConnection(db, tenantType, tenantId)
  const encrypted = await encryptApiKey(apiKey, secret)
  const now = nowIso()

  if (existing) {
    await db.prepare(
      `UPDATE merchant_payment_connections SET megapay_email = ?, encrypted_api_key = ?, account_label = ?, connection_status = 'connected', updated_at = ? WHERE id = ?`
    ).bind(megapayEmail, encrypted, accountLabel || null, now, existing.id).run()

    // Audit
    await db.prepare(
      `INSERT INTO merchant_connection_audit (id, connection_id, action, actor_type, detail, created_at) VALUES (?, ?, 'credentials_updated', ?, 'API key replaced', ?)`
    ).bind(newId(), existing.id, tenantType, now).run()

    return (await getConnectionById(db, existing.id))!
  }

  const id = newId()
  await db.prepare(
    `INSERT INTO merchant_payment_connections (id, tenant_type, tenant_id, megapay_email, encrypted_api_key, account_label, connection_status, verification_status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'connected', 'unverified', ?, ?)`
  ).bind(id, tenantType, tenantId, megapayEmail, encrypted, accountLabel || null, now, now).run()

  await db.prepare(
    `INSERT INTO merchant_connection_audit (id, connection_id, action, actor_type, detail, created_at) VALUES (?, ?, 'connected', ?, 'Initial connection', ?)`
  ).bind(newId(), id, tenantType, now).run()

  return (await getConnectionById(db, id))!
}

export async function disconnectConnection(db: D1Database, tenantType: string, tenantId: string): Promise<void> {
  const existing = await getConnection(db, tenantType, tenantId)
  if (!existing) return

  const now = nowIso()
  await db.prepare(
    `UPDATE merchant_payment_connections SET connection_status = 'disconnected', encrypted_api_key = '', updated_at = ? WHERE id = ?`
  ).bind(now, existing.id).run()

  await db.prepare(
    `INSERT INTO merchant_connection_audit (id, connection_id, action, actor_type, detail, created_at) VALUES (?, ?, 'disconnected', ?, 'Account disconnected', ?)`
  ).bind(newId(), existing.id, tenantType, now).run()
}

export async function testConnection(db: D1Database, secret: string, tenantType: string, tenantId: string): Promise<{ success: boolean; message: string }> {
  const conn = await getConnection(db, tenantType, tenantId)
  if (!conn || conn.connectionStatus === 'disconnected') {
    return { success: false, message: 'No connection configured.' }
  }

  const apiKey = await decryptApiKey(conn.encryptedApiKey, secret)
  const { checkTransactionStatus } = await import('./adapter')
  // Use a dummy request ID to test credentials (will fail but confirms auth)
  const result = await checkTransactionStatus({ apiKey, email: conn.megapayEmail }, 'TEST-CONNECTION')

  const now = nowIso()
  // MegaPay returns an error for invalid request ID, but if credentials are wrong it returns auth error
  const isAuthError = result.resultDesc?.toLowerCase().includes('invalid') || result.resultDesc?.toLowerCase().includes('unauthorized') || result.resultDesc?.toLowerCase().includes('api key')

  if (isAuthError) {
    await db.prepare(
      `UPDATE merchant_payment_connections SET connection_status = 'failed', verification_status = 'failed', last_test_at = ?, last_test_result = ? WHERE id = ?`
    ).bind(now, 'Authentication failed: ' + (result.resultDesc || 'Unknown error'), conn.id).run()
    return { success: false, message: 'Authentication failed. Check your API key and email.' }
  }

  // Credentials accepted (even if request ID is invalid, that means auth worked)
  await db.prepare(
    `UPDATE merchant_payment_connections SET connection_status = 'verified', verification_status = 'verified', last_test_at = ?, last_test_result = ? WHERE id = ?`
  ).bind(now, 'Connection verified successfully.', conn.id).run()

  await db.prepare(
    `INSERT INTO merchant_connection_audit (id, connection_id, action, actor_type, detail, created_at) VALUES (?, ?, 'test', ?, ?, ?)`
  ).bind(newId(), conn.id, tenantType, 'Connection test passed.', now).run()

  return { success: true, message: 'Connection verified successfully.' }
}

export async function getCredentials(db: D1Database, secret: string, tenantType: string, tenantId: string): Promise<{ apiKey: string; email: string } | null> {
  const conn = await getConnection(db, tenantType, tenantId)
  if (!conn || conn.connectionStatus !== 'verified' && conn.connectionStatus !== 'connected') return null
  if (!conn.encryptedApiKey) return null
  const apiKey = await decryptApiKey(conn.encryptedApiKey, secret)
  return { apiKey, email: conn.megapayEmail }
}

export async function verifyTransactionViaApi(
  db: D1Database,
  secret: string,
  tx: any,
): Promise<{ verified: boolean; status: string; transactionId: string | null; transactionReceipt: string | null; resultCode: string | null; resultDesc: string | null; amount: number | null }> {
  const conn = await getConnectionById(db, tx.connection_id)
  if (!conn || !conn.encryptedApiKey) {
    return { verified: false, status: 'failed', transactionId: null, transactionReceipt: null, resultCode: null, resultDesc: 'No connection found', amount: null }
  }

  let apiKey: string
  try {
    apiKey = await decryptApiKey(conn.encryptedApiKey, secret)
  } catch {
    return { verified: false, status: 'failed', transactionId: null, transactionReceipt: null, resultCode: null, resultDesc: 'Stored credentials could not be decrypted.', amount: null }
  }
  const creds = { apiKey, email: conn.megapayEmail }
  const { checkTransactionStatus } = await import('./adapter')
  const result = await checkTransactionStatus(creds, tx.transaction_request_id)

  const isCompleted = result.transactionStatus === 'Completed' || result.resultCode === '0'
  const status = isCompleted ? 'completed' : 'failed'

  // Amount must be present and must match the server-side expected amount.
  const verifiedAmount = result.transactionAmount ? Number(result.transactionAmount) : null
  const amountMatches = verifiedAmount !== null && Number.isFinite(verifiedAmount) && Math.abs(verifiedAmount - (tx.amount_minor / 100)) < 0.01

  const verified = isCompleted && amountMatches

  return {
    verified,
    status,
    transactionId: result.transactionId,
    transactionReceipt: result.transactionReceipt,
    resultCode: result.resultCode,
    resultDesc: result.resultDesc,
    amount: verifiedAmount,
  }
}

export function maskApiKey(apiKey: string): string {
  if (apiKey.length <= 8) return '****'
  return apiKey.slice(0, 4) + '****' + apiKey.slice(-4)
}
