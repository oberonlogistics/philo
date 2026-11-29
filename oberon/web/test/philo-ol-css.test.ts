// philo-ol.css must be harmless when tokens.css fails to load: every shared
// token it reads has a fallback, and Philo's own tokens fall back to Philo's
// value for the same scheme, so the page then keeps Philo's colours.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (...parts: string[]) => readFileSync(join(import.meta.dirname, ...parts), 'utf8')
const MAPPING = read('..', 'philo-ol.css')
const PHILO = read('..', '..', '..', 'apps', 'web', 'src', 'index.css')

const SELECTORS = {
  light: ':root {',
  dark: ":root[data-theme='dark'] {",
  system: ":root:not([data-theme='light']) {",
} as const

const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')

/** The custom properties declared in the first block opened by `selector`. */
function block(css: string, selector: string): Map<string, string> {
  const source = stripComments(css)
  const start = source.indexOf(selector)
  if (start < 0) throw new Error(`no ${selector} block`)
  let depth = 0
  let end = start + selector.length - 1
  for (; end < source.length; end++) {
    if (source[end] === '{') depth++
    else if (source[end] === '}' && --depth === 0) break
  }
  const body = source.slice(start + selector.length, end)
  const props = new Map<string, string>()
  for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) props.set(m[1], m[2].trim().replace(/\s+/g, ' '))
  return props
}

/** `var(--ol-x, fallback)` → fallback, or null when the value is not exactly one such var(). */
function fallbackOf(value: string): string | null {
  const m = /^var\((--ol-[a-z0-9-]+)\s*,\s*([\s\S]+)\)$/.exec(value)
  return m ? m[2].trim() : null
}

describe('philo-ol.css', () => {
  for (const [scheme, selector] of Object.entries(SELECTORS)) {
    it(`falls back to Philo's own ${scheme} values`, () => {
      const mapping = block(MAPPING, selector)
      const philo = block(PHILO, selector)
      expect(mapping.size).toBeGreaterThan(0)
      for (const [name, value] of mapping) {
        expect(philo.has(name), `${name} is not one of Philo's ${scheme} variables`).toBe(true)
        expect(fallbackOf(value), `${name}: ${value}`).toBe(philo.get(name))
      }
    })
  }

  it("maps every one of Philo's dark variables that has a shared token in both dark blocks", () => {
    expect([...block(MAPPING, SELECTORS.dark).keys()]).toEqual([...block(MAPPING, SELECTORS.system).keys()])
  })

  it('reads every --ol-* token with a fallback, everywhere in the file', () => {
    const source = stripComments(MAPPING)
    const uses = [...source.matchAll(/var\(\s*(--ol-[a-z0-9-]+)\s*([,)])/g)]
    expect(uses.length).toBeGreaterThan(0)
    for (const use of uses) expect(use[2], `${use[1]} has no fallback`).toBe(',')
  })

  /** Each rule outside the token blocks: [selector, body]. */
  function componentRules(): [string, string][] {
    const source = stripComments(MAPPING)
    const start = source.indexOf('h1,')
    expect(start).toBeGreaterThan(source.indexOf("@media (prefers-color-scheme: dark)"))
    return [...source.slice(start).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1].trim(), m[2]])
  }

  it('names no colour in its components: they read tokens only (common DESIGN.md, Conventions)', () => {
    for (const [selector, body] of componentRules()) {
      expect(body, selector).not.toMatch(/#[0-9a-f]{3,8}\b|\b(rgb|rgba|hsl|hsla|oklch|color-mix)\(/i)
    }
  })

  it('uses the green accent only for the rule along the top of the app bar', () => {
    const uses = componentRules().filter(([, body]) => /var\(--ol-color-accent[,)]/.test(body))
    expect(uses.map(([selector]) => selector)).toEqual(['.topbar'])
  })

  it('underlines the current tab in the link colour, never the green accent (DESIGN.md §3.2)', () => {
    const rule = componentRules().find(([selector]) => selector === ".topnav a[aria-current='page']")
    expect(rule?.[1]).toMatch(/border-bottom-color:\s*var\(--ol-color-link,/)
  })

  it('maps Philo’s accent, which colours text too, to the link colour, and fills from the action colour', () => {
    for (const selector of Object.values(SELECTORS)) {
      expect(block(MAPPING, selector).get('--accent')).toMatch(/^var\(--ol-color-link,/)
    }
    const fill = componentRules().find(([selector]) => selector.includes("button[type='submit']"))
    expect(fill?.[1]).toMatch(/background:\s*var\(--ol-color-action,/)
  })
})
