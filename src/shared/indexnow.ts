export const INDEXNOW_KEY = '1234567890abcdef1234567890abcdef'

export async function pingIndexNow(origin: string, urlList: string[]): Promise<void> {
  const cleanOrigin = origin.replace(/\/+$/, '')
  let host = ''
  try {
    host = new URL(cleanOrigin).hostname
  } catch {
    return
  }
  const keyLocation = `${cleanOrigin}/${INDEXNOW_KEY}.txt`
  const list = urlList.length ? urlList : [`${cleanOrigin}/`]
  try {
    await fetch('https://api.indexnow.org/indexnow', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ host, key: INDEXNOW_KEY, keyLocation, urlList: list }),
    })
  } catch {
    // Network errors must not break the calling flow.
  }
}