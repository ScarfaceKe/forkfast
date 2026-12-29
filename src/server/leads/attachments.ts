// Private lead attachments. Files are sniffed by their bytes (never by the
// extension), stored in the private R2 bucket and only ever handed back through
// an authenticated admin endpoint. No public bucket URL exists.
import { ATTACHMENT_CATEGORIES, MAX_ATTACHMENT_BYTES } from '../../shared/leads'
import { all, first, newId, nowIso, requireDb } from '../db/client'
import type { Env } from '../env'
import { ApiError } from '../http/errors'

export interface SniffedFile {
  contentType: 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf'
  extension: '.jpg' | '.png' | '.webp' | '.pdf'
}

const startsWith = (bytes: Uint8Array, signature: number[]): boolean =>
  signature.every((value, index) => bytes[index] === value)

/** Magic-byte detection: a renamed executable is rejected here. */
export function sniffFile(bytes: Uint8Array): SniffedFile | null {
  // Five bytes is enough for the shortest signature we accept; the WebP test
  // below compares a 12-byte stamp and simply fails on a shorter buffer.
  if (bytes.length < 5) return null
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return { contentType: 'image/jpeg', extension: '.jpg' }
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { contentType: 'image/png', extension: '.png' }
  const riff = String.fromCharCode(...bytes.slice(0, 4))
  const webp = String.fromCharCode(...bytes.slice(8, 12))
  if (riff === 'RIFF' && webp === 'WEBP') return { contentType: 'image/webp', extension: '.webp' }
  const pdf = String.fromCharCode(...bytes.slice(0, 5))
  if (pdf === '%PDF-') return { contentType: 'application/pdf', extension: '.pdf' }
  return null
}

export function safeFilename(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? 'attachment'
  const cleaned = base.replace(/[\u0000-\u001f\u007f"]/g, '').trim()
  return (cleaned || 'attachment').slice(0, 180)
}

const sha256 = async (buffer: ArrayBuffer): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', buffer)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export interface StoredAttachment {
  id: string
  category: string
  originalFilename: string
  contentType: string
  sizeBytes: number
  description: string | null
  uploadedBy: string
  createdAt: string
  previewable: boolean
}

export async function storeAttachment(
  env: Env,
  leadId: string,
  adminId: string,
  file: File,
  category: string,
  description: string | null,
): Promise<StoredAttachment> {
  const db = requireDb(env)
  if (!env.FILES) {
    throw new ApiError(503, 'storage_unavailable', 'Private attachment storage is not configured for this deployment.')
  }
  if (!ATTACHMENT_CATEGORIES.some((entry) => entry.value === category)) {
    throw new ApiError(422, 'invalid_category', 'Choose a known attachment category.')
  }
  if (file.size === 0) throw new ApiError(422, 'empty_file', 'That file is empty.')
  if (file.size > MAX_ATTACHMENT_BYTES) {
    throw new ApiError(413, 'file_too_large', 'Attachments must be 8 MB or smaller.')
  }

  const buffer = await file.arrayBuffer()
  const sniffed = sniffFile(new Uint8Array(buffer.slice(0, 16)))
  if (!sniffed) {
    throw new ApiError(415, 'unsupported_file', 'Only JPG, PNG, WebP and PDF files are accepted, checked by file content.')
  }

  const lead = await first<{ id: string }>(db, 'SELECT id FROM leads WHERE id = ?', leadId)
  if (!lead) throw new ApiError(404, 'not_found', 'That lead does not exist.')

  const count = await first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM lead_attachments WHERE lead_id = ?', leadId)
  if ((count?.n ?? 0) >= 500) throw new ApiError(409, 'attachment_limit', 'This lead already has 500 attachments.')

  const id = newId()
  const storageKey = `leads/${leadId}/${id}${sniffed.extension}`
  const now = nowIso()
  const filename = safeFilename(file.name)

  await env.FILES.put(storageKey, buffer, {
    httpMetadata: { contentType: sniffed.contentType },
    customMetadata: { leadId, uploadedBy: adminId },
  })

  // Read the object back before reporting success. A file is only accepted
  // when private storage can actually return it with the expected size.
  const verified = await env.FILES.get(storageKey).catch(() => null)
  if (!verified || (typeof verified.size === 'number' && verified.size !== buffer.byteLength)) {
    await env.FILES.delete(storageKey).catch(() => undefined)
    throw new ApiError(503, 'storage_verification_failed', 'The file could not be verified in private storage. Try the upload again.')
  }

  try {
    await db
      .prepare(
        `INSERT INTO lead_attachments (id, lead_id, category, original_filename, content_type, size_bytes, storage_key, sha256, description, uploaded_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        leadId,
        category,
        filename,
        sniffed.contentType,
        buffer.byteLength,
        storageKey,
        await sha256(buffer),
        description?.slice(0, 500) ?? null,
        adminId,
        now,
      )
      .run()
  } catch (error) {
    // Never leave an orphan object behind if the row cannot be written.
    await env.FILES.delete(storageKey).catch(() => undefined)
    throw error
  }

  return {
    id,
    category,
    originalFilename: filename,
    contentType: sniffed.contentType,
    sizeBytes: buffer.byteLength,
    description: description?.slice(0, 500) ?? null,
    uploadedBy: adminId,
    createdAt: now,
    previewable: sniffed.contentType.startsWith('image/'),
  }
}

interface AttachmentRow {
  id: string
  lead_id: string
  category: string
  original_filename: string
  content_type: string
  size_bytes: number
  storage_key: string
  description: string | null
  uploaded_by: string
  created_at: string
}

export async function attachmentRow(env: Env, attachmentId: string): Promise<AttachmentRow | null> {
  const db = requireDb(env)
  return first<AttachmentRow>(db, 'SELECT * FROM lead_attachments WHERE id = ?', attachmentId)
}

/**
 * Streams one attachment back to an authorised administrator. The response is
 * explicitly non-cacheable and framed so a PDF cannot run script on this origin.
 */
export async function attachmentResponse(env: Env, attachmentId: string): Promise<Response> {
  const row = await attachmentRow(env, attachmentId)
  if (!row) throw new ApiError(404, 'not_found', 'That attachment does not exist.')
  if (!env.FILES) throw new ApiError(503, 'storage_unavailable', 'Private attachment storage is not configured.')

  const object = await env.FILES.get(row.storage_key)
  if (!object) throw new ApiError(404, 'not_found', 'The stored file is missing.')

  const inline = row.content_type.startsWith('image/')
  const headers = new Headers({
    'Content-Type': row.content_type,
    'Content-Length': String(row.size_bytes),
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${row.original_filename.replace(/"/g, "'")}"`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
    'Referrer-Policy': 'no-referrer',
  })
  return new Response(object.body, { status: 200, headers })
}

export async function deleteAttachment(env: Env, attachmentId: string): Promise<AttachmentRow | null> {
  const row = await attachmentRow(env, attachmentId)
  if (!row) return null
  if (env.FILES) await env.FILES.delete(row.storage_key).catch(() => undefined)
  await requireDb(env).prepare('DELETE FROM lead_attachments WHERE id = ?').bind(attachmentId).run()
  return row
}

export async function leadAttachmentCount(env: Env, leadId: string): Promise<number> {
  const rows = await all<{ n: number }>(requireDb(env), 'SELECT COUNT(*) AS n FROM lead_attachments WHERE lead_id = ?', leadId)
  return rows[0]?.n ?? 0
}
