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

/** The declarations of the first component rule whose selector `match` accepts. */
function declarations(rules: [string, string][], match: (selector: string) => boolean): Map<string, string> {
  const rule = rules.find(([selector]) => match(selector))
  if (rule === undefined) throw new Error('no such rule')
  return new Map([...rule[1].matchAll(/([a-z-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim().replace(/\s+/g, ' ')]))
}

const isButtonGroup = (selector: string) => selector.split(',').map((s) => s.trim()).includes('a.button-link') && selector.includes('button.primary')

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

  /** The rules inside `@media (max-width: 760px)`, Philo's phone layout. */
  function phoneRules(): [string, string][] {
    const source = stripComments(MAPPING)
    const start = source.indexOf('@media (max-width: 760px)')
    expect(start).toBeGreaterThan(0)
    return [...source.slice(source.indexOf('{', start) + 1).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1].trim(), m[2]])
  }

  it("puts the root back at the browser's 16 px, the size the shared rems and the chrome's 40 px tools assume", () => {
    expect(PHILO).toMatch(/:root \{[^}]*font-size: 15px;/)
    const components = stripComments(MAPPING.slice(MAPPING.indexOf('---- 2. components')))
    expect(components).toMatch(/:root \{\s*font-size: 100%;\s*\}/)
    expect(components).toMatch(/body \{\s*font-size: var\(--ol-text-md, 0\.9375rem\);\s*\}/)
  })

  it('gives the funnel switcher the geometry and type of New lead beside it in the app bar', () => {
    const rules = componentRules()
    const button = declarations(rules, isButtonGroup)
    const switcher = declarations(rules, (selector) => selector === '.switcher-trigger')
    for (const property of ['box-sizing', 'min-height', 'padding', 'border-radius', 'font-size', 'font-weight', 'line-height']) {
      expect(switcher.get(property), property).toBeDefined()
      expect(switcher.get(property), property).toBe(button.get(property))
    }
    expect(button.get('min-height')).toBe('2.5rem')
  })

  it('keeps New lead a 40 px square on a phone, with a selector that outranks a.button-link', () => {
    const newLead = declarations(phoneRules(), (selector) => selector === 'a.new-lead')
    expect(newLead.get('min-width')).toBe(declarations(componentRules(), isButtonGroup).get('min-height'))
    expect(newLead.get('padding')).toBe('0')
  })

  it('makes a button that ends a row of fields as tall as the fields', () => {
    const rules = componentRules()
    const field = declarations(rules, (selector) => selector.startsWith('input:not('))
    const rowEnd = declarations(rules, (selector) => selector.includes('.inline-form > button'))
    expect(field.get('min-height')).toBe('2.75rem')
    expect(rowEnd.get('min-height')).toBe(field.get('min-height'))
  })

  it('maps Philo’s accent, which colours text too, to the link colour, and fills from the action colour', () => {
    for (const selector of Object.values(SELECTORS)) {
      expect(block(MAPPING, selector).get('--accent')).toMatch(/^var\(--ol-color-link,/)
    }
    const fill = componentRules().find(([selector]) => selector.includes("button[type='submit']"))
    expect(fill?.[1]).toMatch(/background:\s*var\(--ol-color-action,/)
  })
})
