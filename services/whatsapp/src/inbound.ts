import type { WAMessage } from '@whiskeysockets/baileys'
import { downloadMediaMessage } from '@whiskeysockets/baileys'
import type { ForkfastClient } from './forkfast-client.js'
import type { ServiceConfig } from './config.js'

export async function pushInbound(config: ServiceConfig, client: ForkfastClient, msg: WAMessage): Promise<void> {
  const key = msg.key
  const remoteJid = key?.remoteJid ?? ''
  // WhatsApp sometimes addresses a chat by LID (a random number) instead of
  // the phone number. The phone number JID is in remoteJidAlt then. Use it so
  // the reply matches the right contact and the answer goes to their number.
  const altJid = key?.remoteJidAlt ?? ''
  const fromJid = remoteJid.endsWith('@lid') && altJid ? altJid : remoteJid
  const fromPhone = fromJid.split('@')[0]?.split(':')[0] ?? ''
  const providerMessageId = key?.id ?? ''
  if (!providerMessageId) return

  // text extraction
  const m = msg.message ?? {}
  let body = ''
  let messageType = 'text'
  if (m.conversation) body = m.conversation
  else if (m.extendedTextMessage?.text) body = m.extendedTextMessage.text
  else if (m.imageMessage) { messageType = 'image'; body = m.imageMessage.caption ?? '' }
  else if (m.videoMessage) { messageType = 'video'; body = m.videoMessage.caption ?? '' }
  else if (m.documentMessage) { messageType = 'document'; body = m.documentMessage.caption ?? '' }
  else if (m.audioMessage) { messageType = 'audio' }
  else if (m.stickerMessage) { messageType = 'sticker' }
  else if (m.locationMessage) { messageType = 'location' }
  else if (m.contactMessage) { messageType = 'contact' }
  else messageType = 'other'

  // media download (best effort, within limits)
  let mediaStorageKey: string | null = null
  let mediaFileName: string | null = null
  let mediaContentType: string | null = null
  let mediaSizeBytes: number | null = null
  const mediaMax = Number(process.env.WHATSAPP_MEDIA_MAX_BYTES ?? '5242880')
  const mediaMsg = m.imageMessage || m.videoMessage || m.documentMessage || m.audioMessage || m.stickerMessage
  if (mediaMsg) {
    try {
      const buffer = await downloadMediaMessage(msg, 'buffer', {}) as Buffer
      if (buffer && buffer.length <= mediaMax) {
        mediaStorageKey = `inline:${buffer.toString('base64')}`
        mediaFileName = (mediaMsg as any).fileName ?? `${messageType}`
        mediaContentType = (mediaMsg as any).mimetype ?? 'application/octet-stream'
        mediaSizeBytes = buffer.length
      }
    } catch {
      // ignore
    }
  }

  const payload = {
    providerMessageId,
    fromJid,
    fromPhone,
    toJid: msg.key?.remoteJid ?? '',
    body,
    messageType,
    mediaStorageKey,
    mediaFileName,
    mediaContentType,
    mediaSizeBytes,
    messageTimestamp: msg.messageTimestamp ? new Date(Number(msg.messageTimestamp) * 1000).toISOString() : new Date().toISOString(),
    fromMe: Boolean(key?.fromMe),
  }
  await client.push('/api/internal/whatsapp/events/inbound', payload)
}