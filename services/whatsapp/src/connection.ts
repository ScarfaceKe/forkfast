import {
  makeWASocket,
  DisconnectReason,
  makeCacheableSignalKeyStore,
  type WASocket,
  type WAMessage,
  type BaileysEventMap,
} from '@whiskeysockets/baileys'
import { getUrlInfo } from '@whiskeysockets/baileys/lib/Utils/link-preview.js'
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

  // Pairing state guards
  private pairingInProgress = false
  private lastPairingAttemptAt = 0
  private pairingReadyResolve: (() => void) | null = null
  private pairingReadyPromise: Promise<void> | null = null
  // Reload auth from remote storage only after it was cleared or on first use.
  private authStale = false
  private pendingCredsSave: Promise<void> | null = null
  private events: Array<{ t: string; msg: string; data?: unknown }> = []

  constructor(config: ServiceConfig, client: ForkfastClient, push: (path: string, body: unknown) => Promise<void>, onInbound: (msg: WAMessage) => Promise<void>, onStatusUpdate: (id: string, status: string, ts?: string) => Promise<void>) {
    this.config = config
    this.client = client
    this.push = push
    this.onInbound = onInbound
    this.onStatusUpdate = onStatusUpdate
  }

  getState(): ConnectionState { return { ...this.state } }

  getEvents(): Array<{ t: string; msg: string; data?: unknown }> { return [...this.events] }

  private logEvent(msg: string, data?: unknown): void {
    this.events.push({ t: new Date().toISOString(), msg, data })
    if (this.events.length > 300) this.events.shift()
    this.logger.info({ data }, msg)
  }

  async start(): Promise<void> {
    if (this.sock) return
    this.logEvent('start')
    this.state.status = 'initialising'
    await this.pushState()
    if (this.authStale || !this.auth) {
      try {
        this.auth = await useRemoteAuthState(this.client, this.config.authEncryptionKey)
        this.authStale = false
      } catch (e) {
        // Keep the saved session safe. Do not start with fresh credentials,
        // because that shows a QR code and drops the linked phone.
        const msg = e instanceof Error ? e.message : String(e)
        this.logEvent('start.authLoadFailed', { msg })
        this.state.status = 'disconnected'
        this.state.lastError = 'Could not load the saved WhatsApp session. Retrying...'
        await this.pushState()
        setTimeout(() => { if (!this.sock) this.start().catch((err) => this.logger.error(err)) }, 5000)
        return
      }
    }
    // Use the Baileys version shipped with this service instead of fetching the
    // latest one from GitHub at runtime. The network fetch could hang on Render
    // and leave connect/pairing requests loading indefinitely.
    const version: [number, number, number] = [2, 3000, 1058448691]
    const sock = makeWASocket({
      version,
      auth: { creds: this.auth.state.creds, keys: makeCacheableSignalKeyStore(this.auth.state.keys, this.logger) },
      logger: this.logger,
      printQRInTerminal: false,
      browser: ['Chrome', 'Chrome', '1.0.0'],
      // Upload the page photo so the link preview shows the big image card.
      generateHighQualityLinkPreview: true,
    })
    this.sock = sock

    sock.ev.on('creds.update', () => {
      if (this.sock !== sock) return
      const registered = Boolean((this.auth?.state.creds as any)?.registered)
      this.logEvent('creds.update', { registered })
      const save = this.auth?.saveCreds().catch((e) => this.logger.error(e))
      if (save) this.pendingCredsSave = save.then(() => undefined, () => undefined)
    })

    sock.ev.on('connection.update', async (update) => {
      if (this.sock !== sock) return
      const { connection, lastDisconnect, qr } = update
      const updateStatusCode = (lastDisconnect?.error as any)?.output?.statusCode
      const updateErrorMsg = lastDisconnect?.error?.message ?? ''
      this.logEvent('connection.update', { connection: connection ?? null, hasQr: Boolean(qr), statusCode: updateStatusCode ?? null, errorMsg: updateErrorMsg || null, pairingInProgress: this.pairingInProgress, hasCode: Boolean(this.state.pairingCode) })

      // Drop an expired pairing code so the QR code is shown again.
      if (this.state.pairingCode && this.state.pairingCodeExpiresAt && Date.parse(this.state.pairingCodeExpiresAt) <= Date.now()) {
        this.state.pairingCode = null
        this.state.pairingCodeExpiresAt = null
        this.pairingInProgress = false
      }

      // Only show QR when not actively pairing via phone number
      if (qr && !this.pairingInProgress && !this.state.pairingCode) {
        try {
          this.state.qrCode = await QRCode.toDataURL(qr)
        } catch {
          this.state.qrCode = null
        }
        this.state.qrExpiresAt = new Date(Date.now() + 60_000).toISOString()
        this.state.status = 'qr_required'
        this.state.lastError = null
        await this.pushState()
      }

      // Signal that socket is ready for pairing code request
      if (qr && this.pairingReadyResolve) {
        this.pairingReadyResolve()
        this.pairingReadyResolve = null
      }

      if (connection === 'open') {
        const savedMe = (this.auth?.state.creds as any)?.me?.id ?? null
        this.logEvent('open', { userId: this.sock?.user?.id ?? null, savedMe })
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
        this.pairingInProgress = false
        await this.pushState()
        // Save the account identity now so a restart can log in again.
        if (this.pendingCredsSave) { try { await this.pendingCredsSave } catch {} }
        if (this.auth) { try { await this.auth.saveCreds() } catch {} }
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

        // Handle "QR refs attempts ended" - clear auth and restart fresh
        const errorMsg = lastDisconnect?.error?.message ?? ''
        if (errorMsg.includes('QR refs attempts ended') || errorMsg.includes('rate-overlimit')) {
          const paired = Boolean((this.auth?.state?.creds as any)?.me?.id)
          if (paired) {
            // A QR that timed out must never delete a linked session. Keep the
            // saved phone and let the owner press Connect to get a new code.
            this.logEvent('qr.timeout.keepingSession', { errorMsg })
            this.state.status = 'disconnected'
            this.state.lastError = errorMsg.includes('rate-overlimit')
              ? 'WhatsApp rate-limited pairing requests. Please wait 30 minutes and try again.'
              : 'WhatsApp did not link this time. The saved session was kept. Press Connect to try again.'
            await this.pushState()
            if (this.sock === sock) this.sock = null
            return
          }
          this.logger.warn('QR refs exhausted or rate-limited; clearing auth state.')
          try { await this.auth?.clear() } catch {}
          this.state.lastError = errorMsg.includes('rate-overlimit')
            ? 'WhatsApp rate-limited pairing requests. Please wait 30 minutes and try again.'
            : 'QR attempts exhausted. Auth cleared; please retry.'
        }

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

        this.logger.warn({ statusCode, errorMsg, pairingInProgress: this.pairingInProgress }, 'connection closed')

        // During pairing, WhatsApp closes the socket with restartRequired after
        // the phone enters the code; we must reconnect to finish registration.
        if (this.pairingInProgress && restartRequired) {
          this.logEvent('close.restartRequired.duringPairing', { statusCode })
          this.state.status = 'reconnecting'
          this.state.reconnectAttempts += 1
          await this.pushState()
          setTimeout(async () => {
            if (!this.pairingInProgress) return
            if (this.sock !== null && this.sock !== sock) return
            // Persist the new credentials before reconnecting so the new
            // socket registers the device instead of asking for a new QR.
            if (this.pendingCredsSave) { try { await this.pendingCredsSave } catch {} }
            if (this.auth) { try { await this.auth.saveCreds() } catch {} }
            this.sock = null
            this.start().catch((e) => this.logger.error(e))
          }, 1000)
          return
        }

        // Don't auto-reconnect during active pairing attempt (genuine disconnect)
        if (this.pairingInProgress) {
          this.logEvent('close.duringPairing', { statusCode, errorMsg })
          if (this.sock === sock) this.sock = null
          this.state.status = 'disconnected'
          this.state.lastError = this.state.lastError ?? 'Disconnected during pairing.'
          await this.pushState()
          return
        }

        if (restartRequired) {
          this.logEvent('close.restartRequired', { statusCode })
          this.state.status = 'reconnecting'
          this.state.reconnectAttempts += 1
          await this.pushState()
          setTimeout(() => { if (this.pairingInProgress) return; if (this.sock !== null && this.sock !== sock) return; this.sock = null; this.start().catch((e) => this.logger.error(e)) }, 1000)
          return
        }

        this.logEvent('close', { statusCode: statusCode ?? null, errorMsg })
        this.state.status = 'reconnecting'
        this.state.reconnectAttempts += 1
        this.state.lastError = lastDisconnect?.error?.message ?? 'Disconnected.'
        await this.pushState()
        // auto reconnect with backoff
        const delay = Math.min(30_000, 1000 * Math.pow(2, this.state.reconnectAttempts))
        setTimeout(() => { if (this.pairingInProgress) return; if (this.sock !== null && this.sock !== sock) return; this.sock = null; this.start().catch((e) => this.logger.error(e)) }, delay)
      }
    })

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (this.sock !== sock) return
      if (type !== 'notify' && type !== 'append') return
      for (const m of messages) {
        if (m.key.fromMe) {
          continue
        }
        try { await this.onInbound(m) } catch (e) { this.logger.error(e) }
      }
    })

    sock.ev.on('messages.update', async (updates) => {
      if (this.sock !== sock) return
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

    sock.ev.on('message-receipt.update', async (updates) => {
      if (this.sock !== sock) return
      for (const u of updates) {
        if (u.key?.id) {
          try { await this.onStatusUpdate(u.key.id, 'read', new Date().toISOString()) } catch {}
        }
      }
    })
  }

  /** Fresh connection start from the admin page: clears old errors and state. */
  async connect(): Promise<void> {
    this.logEvent('connect')
    this.state.lastError = null
    this.pairingInProgress = false
    if (this.state.status === 'connected' && this.sock) {
      await this.pushState()
      return
    }
    // Drop any stale unpaired socket so WhatsApp issues a fresh QR code.
    if (this.sock) {
      const old = this.sock
      this.sock = null
      try { old.end(undefined) } catch {}
    }
    this.state.qrCode = null
    this.state.qrExpiresAt = null
    this.state.pairingCode = null
    this.state.pairingCodeExpiresAt = null
    await this.start()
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
    this.authStale = true
    this.pairingInProgress = false
    this.logEvent('logout')
    this.state = { status: 'not_connected', phoneNumber: null, displayName: null, qrCode: null, qrExpiresAt: null, pairingCode: null, pairingCodeExpiresAt: null, reconnectAttempts: 0, lastError: null, lastConnectedAt: null }
    await this.pushState()
  }

  async hasSession(): Promise<boolean> {
    if (!this.auth) {
      // Let read errors throw so the caller can retry later. A transient error
      // must not be read as \"no paired session\".
      this.auth = await useRemoteAuthState(this.client, this.config.authEncryptionKey)
    }
    // QR pairing does not set `registered` in Baileys 7, but it does save the
    // account identity. Treat either as a session so a restart resumes without
    // asking for a new QR code (a new pairing writes thousands of auth keys).
    try {
      const creds = this.auth?.state?.creds
      return Boolean(creds?.registered || creds?.me?.id)
    } catch { return false }
  }

  async requestPairingCode(phoneNumber: string): Promise<string> {
    const digits = phoneNumber.replace(/[^0-9]/g, '')
    if (!digits) throw new Error('A valid phone number is required.')
    const normalised = digits.startsWith('0') ? '254' + digits.slice(1) : digits

    // Rate-limit guard: don't allow more than one attempt per 60 seconds
    const now = Date.now()
    if (now - this.lastPairingAttemptAt < 60_000) {
      const waitSec = Math.ceil((60_000 - (now - this.lastPairingAttemptAt)) / 1000)
      throw new Error(`Please wait ${waitSec} seconds before requesting a new pairing code.`)
    }
    this.lastPairingAttemptAt = now

    // Clear any stale QR code and pairing code
    this.state.qrCode = null
    this.state.qrExpiresAt = null
    this.state.pairingCode = null
    this.state.pairingCodeExpiresAt = null
    this.state.lastError = null
    this.pairingInProgress = true
    this.logEvent('pairingCode.request', { normalised })

    try {
      // Clear auth state for a fresh start
      if (this.auth) {
        try { await this.auth.clear() } catch {}
      }
      this.authStale = true

      // Detach and stop any existing socket without letting its async close
      // handler clobber the new socket we are about to create.
      const oldSock = this.sock
      this.sock = null
      if (oldSock) {
        try { oldSock.end(undefined) } catch {}
      }

      // Register the readiness resolver before start so we do not miss the
      // first QR event that tells us the WhatsApp socket is ready.
      const readyPromise = new Promise<void>((resolve) => {
        this.pairingReadyResolve = resolve
        setTimeout(() => {
          if (this.pairingReadyResolve === resolve) {
            this.pairingReadyResolve = null
            resolve()
          }
        }, 12_000)
      })

      // Start a fresh socket, wait for it to be ready, then request the code.
      await this.start()

      if (!this.sock) throw new Error('Socket not available after start.')

      // Requesting the code before the socket is open closes the connection
      // with error 1006. Wait for the QR-ready signal (or the short timeout).
      await readyPromise
      if (!this.sock) throw new Error('Socket closed before the pairing code could be requested.')

      const sock = this.sock as WASocket
      const code = await Promise.race([
        sock.requestPairingCode(normalised),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('WhatsApp did not return a pairing code in time.')), 20_000)),
      ])
      this.logEvent('pairingCode.success', { code })
      const expiresAt = Date.now() + 60_000
      this.state.pairingCode = code
      this.state.pairingCodeExpiresAt = new Date(expiresAt).toISOString()
      this.state.qrCode = null
      this.state.qrExpiresAt = null
      this.state.status = 'qr_required'
      await this.pushState()
      // Clear the expired code so the connection can fall back to a QR code.
      const timer = setTimeout(() => {
        if (this.state.pairingCode !== code) return
        if (this.state.pairingCodeExpiresAt && Date.parse(this.state.pairingCodeExpiresAt) > Date.now()) return
        this.state.pairingCode = null
        this.state.pairingCodeExpiresAt = null
        this.pairingInProgress = false
        this.pushState().catch(() => {})
      }, 61_000)
      timer.unref?.()
      return code
    } catch (e: any) {
      this.pairingInProgress = false
      const msg = e?.message ?? String(e)
      this.logEvent('pairingCode.fail', { msg })
      if (msg.includes('rate-overlimit')) {
        this.state.lastError = 'WhatsApp rate-limited pairing requests. Please wait 30-60 minutes before trying again.'
      } else if (msg.includes('not-authorized') || msg.includes('bad-request')) {
        this.state.lastError = 'Phone number not accepted by WhatsApp. Check the number format and try again.'
      } else if (msg.includes('1006') || msg.includes('Connection Closed') || msg.includes('timed out')) {
        this.state.lastError = 'WhatsApp closed the connection before sending a code. Wait a minute and try again, or use the QR code.'
      } else {
        this.state.lastError = `Pairing code request failed: ${msg}`
      }
      this.state.pairingCode = null
      this.state.pairingCodeExpiresAt = null
      await this.pushState()
      throw new Error(this.state.lastError)
    }
  }

  private sends = new Map<string, Promise<{ providerMessageId: string }>>()

  /**
   * Builds the link preview with the big photo when WhatsApp accepts the
   * upload. If the upload fails or gives no image, it builds the preview again
   * with the small JPEG photo. A message with a link must always show the
   * photo; if no photo can be made after retries, the send fails and nothing
   * goes out.
   */
  private async buildLinkPreview(text: string) {
    const base = { thumbnailWidth: 640, fetchOpts: { timeout: 8000 }, logger: this.logger }
    const upload = (this.sock as any)?.waUploadToServer as ((...args: any[]) => Promise<any>) | undefined
    let lastErr = ''
    // The upload to WhatsApp can time out once and still work on the next try.
    if (upload) {
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const big = await getUrlInfo(text, { ...base, uploadImage: upload })
          if (big && (big.highQualityThumbnail || big.jpegThumbnail)) {
            this.logger.info({ attempt, bigPhoto: Boolean(big.highQualityThumbnail), smallPhoto: Boolean(big.jpegThumbnail) }, 'link preview photo: big upload')
            return big
          }
          lastErr = 'big photo missing'
          this.logger.warn({ attempt, url: big?.['canonical-url'] }, 'big link photo missing; trying again')
        } catch (e) {
          lastErr = e instanceof Error ? e.message : String(e)
          this.logger.warn({ attempt, err: lastErr }, 'big link photo failed; trying again')
        }
        if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 1000))
      }
    }
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const small = await getUrlInfo(text, base)
        if (small?.jpegThumbnail) {
          this.logger.info({ attempt }, 'link preview photo: small photo')
          return small
        }
        lastErr = 'small photo missing'
        this.logger.warn({ attempt, url: small?.['canonical-url'] }, 'small link photo missing; trying again')
      } catch (e) {
        lastErr = e instanceof Error ? e.message : String(e)
        this.logger.warn({ attempt, err: lastErr }, 'small link photo failed; trying again')
      }
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 1000))
    }
    // No photo means no link card, so do not send the message like that.
    this.logger.error({ err: lastErr }, 'link preview has no photo; message not sent')
    throw new Error(`The website photo for the link preview could not be made (${lastErr || 'no photo'}). The message was not sent.`)
  }

  async send(toJid: string, text: string): Promise<{ providerMessageId: string }> {
    if (!this.sock) throw new Error('Socket not connected.')
    const result = await this.sock.sendMessage(toJid, { text }, { getUrlInfo: (t: string) => this.buildLinkPreview(t) } as any)
    const id = result?.key?.id
    if (!id) throw new Error('No message id returned.')
    return { providerMessageId: id }
  }

  /** Waits for saved auth writes and saves the current credentials now. */
  async flushAuth(): Promise<void> {
    try { if (this.pendingCredsSave) await this.pendingCredsSave } catch {}
    try { await this.auth?.saveCreds() } catch {}
  }

  /**
   * Sends a stored message at most once. A repeated HTTP request for the same
   * messageId (a retry) gets the first result instead of a second WhatsApp
   * message. A failed send is forgotten so a person can resend it on purpose.
   */
  async sendOnce(messageId: string, toJid: string, text: string): Promise<{ providerMessageId: string }> {
    if (!messageId) return this.send(toJid, text)
    const existing = this.sends.get(messageId)
    if (existing) return existing
    const promise = this.send(toJid, text)
    this.sends.set(messageId, promise)
    promise.catch(() => {
      if (this.sends.get(messageId) === promise) this.sends.delete(messageId)
    })
    // Keep the map small; old ids only need protection for a short time.
    while (this.sends.size > 300) {
      const oldest = this.sends.keys().next().value
      if (!oldest) break
      this.sends.delete(oldest)
    }
    return promise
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
  if (s === 2) return 'sent'
  if (s === 3) return 'delivered'
  if (s === 4 || s === 5) return 'read'
  return null
}
