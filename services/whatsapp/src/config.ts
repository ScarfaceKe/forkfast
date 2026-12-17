export interface ServiceConfig {
  port: number
  forkfastBaseUrl: string
  serviceSecret: string
  authDbPath: string
  authEncryptionKey: string
  logLevel: string
}

export function loadConfig(): ServiceConfig {
  const port = Number(process.env.PORT ?? '8787')
  const forkfastBaseUrl = (process.env.FORKFAST_BASE_URL ?? '').trim().replace(/\/+$/, '')
  const serviceSecret = (process.env.WHATSAPP_SERVICE_SECRET ?? '').trim()
  const authDbPath = (process.env.AUTH_DB_PATH ?? './data/auth.db').trim()
  const authEncryptionKey = (process.env.AUTH_ENCRYPTION_KEY ?? '').trim()
  const logLevel = (process.env.LOG_LEVEL ?? 'info').trim()
  if (!forkfastBaseUrl) throw new Error('FORKFAST_BASE_URL is required.')
  if (!serviceSecret) throw new Error('WHATSAPP_SERVICE_SECRET is required.')
  if (!authEncryptionKey || authEncryptionKey.length < 32) throw new Error('AUTH_ENCRYPTION_KEY must be at least 32 characters.')
  return { port, forkfastBaseUrl, serviceSecret, authDbPath, authEncryptionKey, logLevel }
}