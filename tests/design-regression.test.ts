import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

// Guards the protected reference design. These assertions fail if someone
// changes the brand tokens, introduces a theme override, or edits the hero's
// animation markup. They are intentionally literal.

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

const styles = read('src/styles.css')
const home = read('src/pages/Home.tsx')
const data = read('src/data.ts')

const PROTECTED_TOKENS = [
  '--color-forest: #104a2f;',
  '--color-forest-2: #0b3923;',
  '--color-leaf: #17603c;',
  '--color-leaf-2: #1d7449;',
  '--color-sun: #f7c32e;',
  '--color-sun-2: #ffd659;',
  '--color-sun-soft: #fde68a;',
  '--color-lime: #c4e2a3;',
  '--color-lime-soft: #e9f4dc;',
  '--color-tomato: #ef5a2f;',
  '--color-tomato-ink: #c03d17;',
  '--color-paper: #ffffff;',
  '--color-card: #f4f4f1;',
  '--color-card-2: #ebebe6;',
  '--color-line: #e4e5df;',
  '--color-line-strong: #cfd1c8;',
  '--color-ink: #121813;',
  '--color-muted: #535b55;',
  '--color-faint: #9aa09b;',
  '--color-on-forest-muted: #c9d8cf;',
  '--color-scrim: #08140d;',
  '--radius-xs: 10px;',
  '--radius-sm: 14px;',
  '--radius-md: 20px;',
  '--radius-lg: 28px;',
  '--radius-xl: 40px;',
  '--duration-fast: 150ms;',
  '--duration-base: 260ms;',
  '--duration-slow: 520ms;',
]

describe('protected design tokens', () => {
  it.each(PROTECTED_TOKENS)('keeps %s', (token) => {
    expect(styles).toContain(token)
  })

  it('keeps the brand font', () => {
    expect(styles).toContain("--font-sans: 'Outfit', ui-sans-serif, system-ui, -apple-system, sans-serif;")
  })

  it('keeps every motion primitive used by the burger hero', () => {
    for (const animation of ['float', 'spin-slow', 'pop', 'wiggle', 'ping-soft', 'shimmer']) {
      expect(styles).toContain(`--animate-${animation}:`)
    }
    expect(styles).toContain('@keyframes float {')
  })

  it('introduces no theme override layer', () => {
    // The burger category must stay on the original Deep Green + Golden Yellow
    // palette, so no data-theme switching exists anywhere in the CSS.
    expect(styles).not.toContain('[data-theme')
    expect(styles).not.toContain('data-theme=')
  })
})

describe('protected hero', () => {
  it('keeps the floating burger animation hooks', () => {
    expect(home).toContain('motion-safe:animate-float')
    expect(home).toContain('motion-safe:animate-spin-slow')
  })

  it('keeps the hero composition pieces', () => {
    expect(home).toContain('function BlobFrame')
    expect(home).toContain('function Sparkle')
    expect(home).toContain('Photo name="burgerStack"')
  })

  it('keeps the motion entrance', () => {
    expect(home).toContain("from 'motion/react'")
    expect(home).toContain('initial=')
    expect(home).toContain('animate=')
  })
})

describe('protected demo content', () => {
  it('keeps the fictional San Francisco, USD storefront', () => {
    expect(data).toContain("address: '218 Valencia Street, San Francisco, CA 94103'")
    expect(data).toContain("currency: 'USD'")
    expect(data).toContain("name: 'Forkfast'")
  })
})
