import type { ServiceConfig } from './config.js'

export class ForkfastClient {
  constructor(private config: ServiceConfig) {}

  async push(path: string, body: unknown): Promise<any> {
    return this.request('POST', path, body)
  }

  async get(path: string, body: unknown): Promise<any> {
    return this.request('POST', path, body)
  }

  private async request(method: string, path: string, body: unknown): Promise<any> {
    const url = `${this.config.forkfastBaseUrl}${path}`
    const raw = JSON.stringify(body)
    const signature = await hmac(this.config.serviceSecret, raw)
    const res = await fetch(url, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.config.serviceSecret}`,
        'X-My-Restaurant-Signature': signature,
        'X-My-Restaurant-Timestamp': String(Date.now()),
      },
      body: raw,
      signal: AbortSignal.timeout(15_000),
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new Error(`Forkfast request failed (${res.status}): ${text.slice(0, 300)}`)
    }
    return res.json().catch(() => null)
  }

  async send(toJid: string, text: string, providerMessageId?: string): Promise<any> {
    // placeholder; send handled by connection manager directly
    return null
  }
}

async function hmac(secret: string, body: string): Promise<string> {
  const { createHmac } = await import('node:crypto')
  return createHmac('sha256', secret).update(body).digest('hex')
}