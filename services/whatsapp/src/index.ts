import express from 'express'
import { loadConfig } from './config.js'
import { ForkfastClient } from './forkfast-client.js'
import { ConnectionManager } from './connection.js'
import { pushInbound } from './inbound.js'

const config = loadConfig()
const client = new ForkfastClient(config)

let manager: ConnectionManager

const push = async (path: string, body: unknown) => {
  await client.push(path, body)
}

manager = new ConnectionManager(
  config,
  client,
  push,
  async (msg) => { await pushInbound(config, client, msg) },
  async (id, status, ts) => { await client.push('/api/internal/whatsapp/events/status-update', { providerMessageId: id, status, timestamp: ts }) },
)

const app = express()
app.use(express.json({ limit: '10mb' }))

// health
app.get('/health', (_req, res) => res.json({ ok: true }))

// status
app.get('/status', (_req, res) => res.json({ state: manager.getState() }))

// debug (secret-protected): recent connection events
app.get('/debug', (req, res) => {
  const secret = (config.serviceSecret ?? '').trim()
  const auth = req.headers.authorization ?? ''
  if (auth !== `Bearer ${secret}`) return res.status(401).json({ error: 'unauthorized' })
  res.json({ state: manager.getState(), events: manager.getEvents() })
})

// connect/start
app.post('/connect', async (_req, res) => {
  try {
    await manager.connect()
    res.json({ ok: true, state: manager.getState() })
  } catch (e: any) {
    res.status(500).json({ error: e?.message ?? 'start_failed' })
  }
})

// request pairing code (phone number method)
app.post('/pairing-code', async (req, res) => {
  const secret = (config.serviceSecret ?? '').trim()
  const auth = req.headers.authorization ?? ''
  if (auth !== `Bearer ${secret}`) return res.status(401).json({ error: 'unauthorized' })
  const { phoneNumber } = req.body ?? {}
  try {
    const code = await manager.requestPairingCode(String(phoneNumber ?? ''))
    res.json({ ok: true, code, state: manager.getState() })
  } catch (e: any) {
    res.status(500).json({ error: e?.message ?? 'pairing_code_failed' })
  }
})

// disconnect
app.post('/disconnect', async (_req, res) => {
  await manager.stop()
  res.json({ ok: true, state: manager.getState() })
})

// logout
app.post('/logout', async (_req, res) => {
  await manager.logout()
  res.json({ ok: true, state: manager.getState() })
})

// send
app.post('/send', async (req, res) => {
  const secret = (config.serviceSecret ?? '').trim()
  const auth = req.headers.authorization ?? ''
  if (auth !== `Bearer ${secret}`) return res.status(401).json({ error: 'unauthorized' })
  // signature check
  const sig = String(req.headers['x-my-restaurant-signature'] ?? req.headers['x-forkfast-signature'] ?? '')
  const raw = JSON.stringify(req.body)
  const { createHmac } = await import('node:crypto')
  const expected = createHmac('sha256', secret).update(raw).digest('hex')
  if (sig !== expected) return res.status(401).json({ error: 'bad_signature' })
  const { messageId, toJid, text } = req.body ?? {}
  try {
    const result = await manager.sendOnce(String(messageId ?? ''), String(toJid), String(text))
    res.json({ providerMessageId: result.providerMessageId })
  } catch (e: any) {
    res.status(502).json({ error: e?.message ?? 'send_failed' })
  }
})

// Save the WhatsApp session before a deploy or restart stops this process.
const shutdown = (signal: string) => {
  console.log(`received ${signal}, saving WhatsApp session`)
  const done = () => process.exit(0)
  setTimeout(done, 4000).unref?.()
  manager.flushAuth().then(done, done)
}
process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))

const port = config.port
app.listen(port, () => {
  console.log(`whatsapp service listening on ${port}`)
  // Auto-connect on boot when a paired session already exists, so the
  // connection survives service restarts and keeps working.
  const bootConnect = async () => {
    try {
      if (await manager.hasSession()) {
        manager.start().catch((e) => console.error('auto-start failed:', e?.message ?? e))
        return
      }
    } catch (e: any) {
      // A read error is not a missing session. Retry instead of giving up.
      console.error('auto-start session check failed, retrying:', e?.message ?? e)
      setTimeout(bootConnect, 5000)
    }
  }
  setTimeout(bootConnect, 2000)
})
