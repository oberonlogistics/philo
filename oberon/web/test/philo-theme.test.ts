// @vitest-environment-options {"url": "https://philo.example.test/leads"}
// Tests for oberon/web/philo-theme.js, the first-paint boot script, run as the browser runs it: a classic script
// evaluated against the page's document, cookies and storage.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const SOURCE = readFileSync(join(import.meta.dirname, '..', 'philo-theme.js'), 'utf8')
const ISSUER = 'https://auth.example.test'
const STYLES = [`${ISSUER}/chrome/v1/tokens.css`, `${ISSUER}/chrome/v1/fonts.css`, '/oberon/philo-ol.css?v=ol-v1']

declare const jsdom: { reconfigure(options: { url: string }): void }

const run = () => (0, eval)(SOURCE)
const theme = () => document.documentElement.getAttribute('data-theme')
const stored = (key: string) => localStorage.getItem(key)

function host(themeDomain: unknown = 'example.test', styles: unknown = STYLES) {
  localStorage.setItem('philo.ol-host', JSON.stringify({ styles, themeDomain }))
}

function cookies(): Record<string, string> {
  return Object.fromEntries(
    document.cookie
      .split(';')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => [part.slice(0, part.indexOf('=')), part.slice(part.indexOf('=') + 1)]),
  )
}

function clearCookies() {
  for (const name of Object.keys(cookies())) {
    for (const domain of ['', '; Domain=example.test']) document.cookie = `${name}=; Path=/; Max-Age=0${domain}`
  }
}

/** Every cookie line the script writes, in order, with the attributes a read of document.cookie cannot show. */
function recordCookieWrites(): string[] {
  const lines: string[] = []
  const native = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie')!
  Object.defineProperty(document, 'cookie', {
    configurable: true,
    get: () => native.get!.call(document),
    set: (line: string) => {
      lines.push(line)
      native.set!.call(document, line)
    },
  })
  return lines
}

beforeEach(() => {
  jsdom.reconfigure({ url: 'https://philo.example.test/leads' })
  localStorage.clear()
  clearCookies()
  document.head.replaceChildren()
  document.documentElement.removeAttribute('data-theme')
})

afterEach(() => {
  delete (document as unknown as Record<string, unknown>).cookie
})

describe('philo-theme.js', () => {
  describe('before the host has mounted on this origin', () => {
    it('does nothing: no stylesheet, no theme, no cookie, no storage', () => {
      localStorage.setItem('philo.theme', 'dark')
      document.cookie = 'ol-theme=light; Path=/'
      const writes = recordCookieWrites()
      run()
      expect(document.head.children.length).toBe(0)
      expect(theme()).toBeNull()
      expect(writes).toEqual([])
      expect(stored('philo.theme')).toBe('dark')
      expect(stored('ol-theme')).toBeNull()
    })

    it('does nothing when the remembered settings do not parse', () => {
      localStorage.setItem('philo.ol-host', '{nope')
      run()
      expect(document.head.children.length).toBe(0)
      expect(stored('philo.theme')).toBeNull()
    })
  })

  describe('stylesheets', () => {
    it('adds the remembered stylesheets in order, marked as its own', () => {
      host()
      run()
      const links = [...document.head.querySelectorAll<HTMLLinkElement>('link')]
      expect(links.map((l) => [l.rel, l.href, 'philoOl' in l.dataset])).toEqual([
        ['stylesheet', `${ISSUER}/chrome/v1/tokens.css`, true],
        ['stylesheet', `${ISSUER}/chrome/v1/fonts.css`, true],
        ['stylesheet', 'https://philo.example.test/oberon/philo-ol.css?v=ol-v1', true],
      ])
    })

    it('drops anything that is not an http(s) URL or not a string', () => {
      host('example.test', ['javascript:alert(1)', 'data:text/css,body{}', 42, `${ISSUER}/chrome/v1/tokens.css`])
      run()
      expect([...document.head.querySelectorAll<HTMLLinkElement>('link')].map((l) => l.href)).toEqual([
        `${ISSUER}/chrome/v1/tokens.css`,
      ])
    })
  })

  describe('which theme wins', () => {
    it('the cookie, over localStorage and Philo’s own store; everything is left equal to it', () => {
      host()
      document.cookie = 'ol-theme=dark; Path=/; Domain=example.test'
      localStorage.setItem('ol-theme', 'light')
      localStorage.setItem('philo.theme', 'light')
      run()
      expect(theme()).toBe('dark')
      expect(stored('ol-theme')).toBe('dark')
      expect(stored('philo.theme')).toBe('dark')
      expect(stored('philo.ol-theme-synced')).toBe('dark')
    })

    it('localStorage["ol-theme"] when the cookie is missing or not a theme, and writes it to the cookie', () => {
      host()
      document.cookie = 'ol-theme=sepia; Path=/; Domain=example.test'
      localStorage.setItem('ol-theme', 'light')
      run()
      expect(theme()).toBe('light')
      expect(cookies()['ol-theme']).toBe('light')
    })

    it("Philo's own `philo.theme` when nothing shared is stored, and shares it", () => {
      host()
      localStorage.setItem('philo.theme', 'dark')
      run()
      expect(theme()).toBe('dark')
      expect(stored('ol-theme')).toBe('dark')
      expect(cookies()['ol-theme']).toBe('dark')
    })

    it("a choice made with Philo's own picker since the last sync, over the cookie", () => {
      host()
      document.cookie = 'ol-theme=light; Path=/; Domain=example.test'
      localStorage.setItem('philo.ol-theme-synced', 'light')
      localStorage.setItem('philo.theme', 'dark') // picked while signed out, or after the chrome fell back
      run()
      expect(theme()).toBe('dark')
      expect(cookies()['ol-theme']).toBe('dark')
      expect(stored('philo.ol-theme-synced')).toBe('dark')
    })

    it("not Philo's store when it equals the last sync: the cookie changed elsewhere since", () => {
      host()
      document.cookie = 'ol-theme=dark; Path=/; Domain=example.test'
      localStorage.setItem('philo.ol-theme-synced', 'light')
      localStorage.setItem('philo.theme', 'light')
      run()
      expect(theme()).toBe('dark')
      expect(stored('philo.theme')).toBe('dark')
    })

    it('system when nothing is stored, writing no cookie and no shared value', () => {
      host()
      const writes = recordCookieWrites()
      document.documentElement.setAttribute('data-theme', 'dark')
      run()
      expect(theme()).toBeNull()
      expect(writes).toEqual([])
      expect(stored('ol-theme')).toBeNull()
      expect(stored('philo.theme')).toBe('system')
    })

    it('a stored system removes data-theme and is kept in the cookie', () => {
      host()
      document.documentElement.setAttribute('data-theme', 'light')
      document.cookie = 'ol-theme=system; Path=/; Domain=example.test'
      run()
      expect(theme()).toBeNull()
      expect(stored('philo.theme')).toBe('system')
      expect(cookies()['ol-theme']).toBe('system')
    })
  })

  describe('the cookie', () => {
    it('is rewritten on every load with the contract attributes, under the configured parent', () => {
      host()
      document.cookie = 'ol-theme=dark; Path=/; Domain=example.test'
      const writes = recordCookieWrites()
      run()
      expect(writes).toEqual(['ol-theme=dark; Path=/; Max-Age=34560000; SameSite=Lax; Domain=example.test; Secure'])
    })

    it('is neither read nor written when this host is outside the configured parent', () => {
      host('other.test')
      document.cookie = 'ol-theme=dark; Path=/'
      localStorage.setItem('ol-theme', 'light')
      const writes = recordCookieWrites()
      run()
      expect(theme()).toBe('light')
      expect(writes).toEqual([])
    })

    it('is neither read nor written on a public host with no configured parent', () => {
      host('')
      document.cookie = 'ol-theme=dark; Path=/'
      const writes = recordCookieWrites()
      run()
      expect(theme()).toBeNull()
      expect(writes).toEqual([])
    })

    it('ignores a configured parent that is not a domain', () => {
      host('example.test; Domain=evil.test')
      localStorage.setItem('ol-theme', 'dark')
      const writes = recordCookieWrites()
      run()
      expect(theme()).toBe('dark')
      expect(writes).toEqual([])
    })

    it('is host-only, with no Domain and no Secure, on a local http host', () => {
      jsdom.reconfigure({ url: 'http://localhost:3000/' })
      host('')
      localStorage.setItem('ol-theme', 'dark')
      const writes = recordCookieWrites()
      run()
      expect(writes).toEqual(['ol-theme=dark; Path=/; Max-Age=34560000; SameSite=Lax'])
      expect(cookies()['ol-theme']).toBe('dark')
    })
  })

  it('still applies the theme when storage throws', () => {
    host()
    document.cookie = 'ol-theme=dark; Path=/; Domain=example.test'
    const proto = Object.getPrototypeOf(localStorage) as Storage
    const original = proto.setItem
    proto.setItem = () => {
      throw new DOMException('quota', 'QuotaExceededError')
    }
    try {
      run()
    } finally {
      proto.setItem = original
    }
    expect(theme()).toBe('dark')
  })
})
