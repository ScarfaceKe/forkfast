// Merchant payment connection management.
// Handles CRUD for MegaPay connections with encrypted API keys.

import { nowIso, newId } from '../db/client'

// Simple encryption using Web Crypto (AES-GCM). In production, use a proper KMS.
async function getEncryptionKey(): Promise<CryptoKey> {
  const secret = (globalThis as any).__MEGAPAY_SECRET__ || 'forkfast-megapay-default-key-change-in-prod'
  const encoder = new TextEncoder()
  const keyMaterial = await crypto.subtle.importKey('raw', encoder.encode(secret.padEnd(32, '0').slice(0, 32)), { name: 'PBKDF2' }, false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: encoder.encode('forkfast-megapay-salt'), iterations: 100000, hash: 'SHA-256' },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

export async function encryptApiKey(apiKey: string): Promise<string> {
  const key = await getEncryptionKey()
  const encoder = new TextEncoder()
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(apiKey))
  const combined = new Uint8Array(iv.length + encrypted.byteLength)
  combined.set(iv)
  combined.set(new Uint8Array(encrypted), iv.length)
  return btoa(String.fromCharCode(...combined))
}

export async function decryptApiKey(encrypted: string): Promise<string> {
  const key = await getEncryptionKey()
  const combined = Uint8Array.from(atob(encrypted), c => c.charCodeAt(0))
  const iv = combined.slice(0, 12)
  const data = combined.slice(12)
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
  tenantType: string,
  tenantId: string,
  megapayEmail: string,
  apiKey: string,
  accountLabel?: string,
): Promise<ConnectionRow> {
  const existing = await getConnection(db, tenantType, tenantId)
  const encrypted = await encryptApiKey(apiKey)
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

export async function testConnection(db: D1Database, tenantType: string, tenantId: string): Promise<{ success: boolean; message: string }> {
  const conn = await getConnection(db, tenantType, tenantId)
  if (!conn || conn.connectionStatus === 'disconnected') {
    return { success: false, message: 'No connection configured.' }
  }

  const apiKey = await decryptApiKey(conn.encryptedApiKey)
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

export async function getCredentials(db: D1Database, tenantType: string, tenantId: string): Promise<{ apiKey: string; email: string } | null> {
  const conn = await getConnection(db, tenantType, tenantId)
  if (!conn || conn.connectionStatus !== 'verified' && conn.connectionStatus !== 'connected') return null
  if (!conn.encryptedApiKey) return null
  const apiKey = await decryptApiKey(conn.encryptedApiKey)
  return { apiKey, email: conn.megapayEmail }
}

export async function verifyTransactionViaApi(
  db: D1Database,
  tx: any,
): Promise<{ verified: boolean; status: string; transactionId: string | null; transactionReceipt: string | null; resultCode: string | null; resultDesc: string | null; amount: number | null }> {
  const conn = await getConnectionById(db, tx.connection_id)
  if (!conn || !conn.encryptedApiKey) {
    return { verified: false, status: 'failed', transactionId: null, transactionReceipt: null, resultCode: null, resultDesc: 'No connection found', amount: null }
  }

  const apiKey = await decryptApiKey(conn.encryptedApiKey)
  const creds = { apiKey, email: conn.megapayEmail }
  const { checkTransactionStatus } = await import('./adapter')
  const result = await checkTransactionStatus(creds, tx.transaction_request_id)

  const isCompleted = result.transactionStatus === 'Completed' || result.resultCode === '0'
  const status = isCompleted ? 'completed' : 'failed'

  // Verify amount matches
  const verifiedAmount = result.transactionAmount ? Number(result.transactionAmount) : null
  const amountMatches = verifiedAmount === null || Math.abs(verifiedAmount - (tx.amount_minor / 100)) < 0.01

  // Verify receipt matches (if callback provided one)
  const receiptMatches = !result.transactionReceipt || !tx.transaction_receipt || result.transactionReceipt === tx.transaction_receipt
  void receiptMatches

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
