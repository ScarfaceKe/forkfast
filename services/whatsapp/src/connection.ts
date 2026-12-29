import {
  makeWASocket,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  type WASocket,
  type WAMessage,
  type BaileysEventMap,
} from '@whiskeysockets/baileys'
import pino from 'pino'
import QRCode from 'qrcode'
import { useRemoteAuthState } from './auth-store.js'
import type { ServiceConfig } from './config.js'
import type { ForkfastClient } from './forkfast-client.js'

export interface ConnectionState {
  status: string
  phoneNumber: string | null
  displayName: string | null
  qrCode: string | null
  qrExpiresAt: string | null
  pairingCode: string | null
  pairingCodeExpiresAt: string | null
  reconnectAttempts: number
  lastError: string | null
  lastConnectedAt: string | null
}

export class ConnectionManager {
  private sock: WASocket | null = null
  private auth: Awaited<ReturnType<typeof useRemoteAuthState>> | null = null
  private client: ForkfastClient
  private config: ServiceConfig
  private logger = pino({ level: 'info' })
  private state: ConnectionState = {
    status: 'not_connected',
    phoneNumber: null,
    displayName: null,
    qrCode: null,
    qrExpiresAt: null,
    pairingCode: null,
    pairingCodeExpiresAt: null,
    reconnectAttempts: 0,
    lastError: null,
    lastConnectedAt: null,
  }
  private push: (path: string, body: unknown) => Promise<void>
  private onInbound: (msg: WAMessage) => Promise<void>
  private onStatusUpdate: (id: string, status: string, ts?: string) => Promise<void>

  constructor(config: ServiceConfig, client: ForkfastClient, push: (path: string, body: unknown) => Promise<void>, onInbound: (msg: WAMessage) => Promise<void>, onStatusUpdate: (id: string, status: string, ts?: string) => Promise<void>) {
    this.config = config
    this.client = client
    this.push = push
    this.onInbound = onInbound
    this.onStatusUpdate = onStatusUpdate
  }

  getState(): ConnectionState { return { ...this.state } }

  async start(): Promise<void> {
    if (this.sock) return
    this.state.status = 'initialising'
    await this.pushState()
    this.auth = await useRemoteAuthState(this.client, this.config.authEncryptionKey)
    const { version } = await fetchLatestBaileysVersion()
    this.sock = makeWASocket({
      version,
      auth: { creds: this.auth.state.creds, keys: makeCacheableSignalKeyStore(this.auth.state.keys, this.logger) },
      logger: this.logger,
      printQRInTerminal: false,
      browser: ['Forkfast', 'Chrome', '1.0.0'],
    })

    this.sock.ev.on('creds.update', () => { this.auth?.saveCreds().catch((e) => this.logger.error(e)) })

    this.sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update
      if (qr && !this.state.pairingCode) {
        try {
          this.state.qrCode = await QRCode.toDataURL(qr)
        } catch {
          this.state.qrCode = null
        }
        this.state.qrExpiresAt = new Date(Date.now() + 60_000).toISOString()
        this.state.status = 'qr_required'
        await this.pushState()
      }
      if (connection === 'open') {
        this.state.status = 'connected'
        this.state.qrCode = null
        this.state.qrExpiresAt = null
        this.state.pairingCode = null
        this.state.pairingCodeExpiresAt = null
        this.state.reconnectAttempts = 0
        this.state.lastError = null
        this.state.lastConnectedAt = new Date().toISOString()
        const user = this.sock?.user
        this.state.phoneNumber = user?.id?.split(':')[0] ?? null
        this.state.displayName = user?.name ?? null
        await this.pushState()
      }
      if (connection === 'connecting') {
        this.state.status = 'connecting'
        await this.pushState()
      }
      if (connection === 'close') {
        const statusCode = (lastDisconnect?.error as any)?.output?.statusCode
        const loggedOut = statusCode === DisconnectReason.loggedOut
        const replaced = statusCode === DisconnectReason.connectionReplaced
        const restartRequired = statusCode === DisconnectReason.restartRequired
        if (loggedOut) {
          this.state.status = 'logged_out'
          this.auth?.clear().catch(() => {})
          this.auth?.saveCreds().catch(() => {})
          await this.pushState()
          await this.stop()
          return
        }
        if (replaced) {
          this.state.status = 'disconnected'
          this.state.lastError = 'Connection replaced by another instance.'
          await this.pushState()
          await this.stop()
          return
        }
        this.state.status = 'reconnecting'
        this.state.reconnectAttempts += 1
        this.state.lastError = lastDisconnect?.error?.message ?? 'Disconnected.'
        await this.pushState()
        // auto reconnect with backoff
        const delay = Math.min(30_000, 1000 * Math.pow(2, this.state.reconnectAttempts))
        setTimeout(() => { this.sock = null; this.start().catch((e) => this.logger.error(e)) }, delay)
      }
    })

    this.sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify' && type !== 'append') return
      for (const m of messages) {
        if (m.key.fromMe) {
          // outbound status will be handled by messages.update; ignore here
          continue
        }
        try { await this.onInbound(m) } catch (e) { this.logger.error(e) }
      }
    })

    this.sock.ev.on('messages.update', async (updates) => {
      for (const u of updates) {
        if (!u.key?.id) continue
        const status = u.update?.status
        if (status == null) continue
        const mapped = mapStatus(status)
        if (mapped) {
          try { await this.onStatusUpdate(u.key.id, mapped, new Date().toISOString()) } catch (e) { this.logger.error(e) }
        }
      }
    })

    this.sock.ev.on('message-receipt.update', async (updates) => {
      for (const u of updates) {
        // best effort: mark read
        if (u.key?.id) {
          try { await this.onStatusUpdate(u.key.id, 'read', new Date().toISOString()) } catch {}
        }
      }
    })
  }

  async stop(): Promise<void> {
    if (this.sock) {
      try { this.sock.end(undefined) } catch {}
      this.sock = null
    }
    this.state.status = this.state.status === 'logged_out' ? 'logged_out' : 'disconnected'
    await this.pushState()
  }

  async logout(): Promise<void> {
    if (this.sock) {
      try { await this.sock.logout() } catch {}
      this.sock = null
    }
    await this.auth?.clear().catch(() => {})
    this.state = { status: 'not_connected', phoneNumber: null, displayName: null, qrCode: null, qrExpiresAt: null, pairingCode: null, pairingCodeExpiresAt: null, reconnectAttempts: 0, lastError: null, lastConnectedAt: null }
    await this.pushState()
  }

  async hasSession(): Promise<boolean> {
    if (!this.auth) {
      try { this.auth = await useRemoteAuthState(this.client, this.config.authEncryptionKey) } catch { return false }
    }
    try { return Boolean(this.auth?.state?.creds?.registered) } catch { return false }
  }

  async requestPairingCode(phoneNumber: string): Promise<string> {
    const digits = phoneNumber.replace(/[^0-9]/g, '')
    if (!digits) throw new Error('A valid phone number is required.')
    // Normalise local Kenyan format (07XX/01XX) to international (254...).
    const normalised = digits.startsWith('0') ? '254' + digits.slice(1) : digits
    // Clear any stale QR code so the UI shows only the pairing code.
    this.state.qrCode = null
    this.state.qrExpiresAt = null
    this.state.pairingCode = null
    this.state.pairingCodeExpiresAt = null
    if (!this.sock) await this.start()
    // Give the socket a moment to initialise.
    await new Promise((resolve) => setTimeout(resolve, 1500))
    if (!this.sock) throw new Error('Socket not available.')
    const code = await this.sock.requestPairingCode(normalised)
    this.state.pairingCode = code
    this.state.pairingCodeExpiresAt = new Date(Date.now() + 60_000).toISOString()
    this.state.qrCode = null
    this.state.qrExpiresAt = null
    this.state.status = 'qr_required'
    await this.pushState()
    return code
  }

  async send(toJid: string, text: string): Promise<{ providerMessageId: string }> {
    if (!this.sock) throw new Error('Socket not connected.')
    const result = await this.sock.sendMessage(toJid, { text })
    const id = result?.key?.id
    if (!id) throw new Error('No message id returned.')
    return { providerMessageId: id }
  }

  private async pushState(): Promise<void> {
    try {
      await this.push('/api/internal/whatsapp/events/connection', {
        status: this.state.status,
        phoneNumber: this.state.phoneNumber,
        displayName: this.state.displayName,
        qrCode: this.state.qrCode,
        qrExpiresAt: this.state.qrExpiresAt,
        pairingCode: this.state.pairingCode,
        pairingCodeExpiresAt: this.state.pairingCodeExpiresAt,
        reconnectAttempts: this.state.reconnectAttempts,
        lastError: this.state.lastError,
        lastConnectedAt: this.state.lastConnectedAt,
      })
    } catch (e) {
      this.logger.error(e)
    }
  }
}

function mapStatus(s: number): string | null {
  // WAMessageStatus: SERVER_ACK=2, DELIVERY_ACK=3, READ=4, PLAYED=5
  if (s === 2) return 'sent'
  if (s === 3) return 'delivered'
  if (s === 4 || s === 5) return 'read'
  return null
}
