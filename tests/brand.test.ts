import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) {
      if (entry === 'node_modules' || entry === '.git' || entry === 'dist' || entry === '.wrangler') continue
      walk(full, out)
    } else if (/\.(ts|tsx|js|jsx|html|json|md)$/i.test(entry)) {
      out.push(full)
    }
  }
  return out
}

describe('brand consistency', () => {
  it('does not use the retired Forkfast brand in active source', () => {
    const files = walk('src')
    const offenders: string[] = []
    for (const f of files) {
      const text = readFileSync(f, 'utf8')
      if (/\bForkfast\b/.test(text)) offenders.push(f)
    }
    expect(offenders).toEqual([])
  })

  it('uses My Restaurant as the platform name in SITE config', async () => {
    const mod = await import('../src/data')
    const brand = await import('../src/shared/brand')
    expect(brand.BRAND.name).toBe('My Restaurant')
    expect(brand.BRAND.domain).toBe('https://myrestaurant.cc.cd')
    expect((mod as any).SITE.name).toBe('My Restaurant')
  })
})
