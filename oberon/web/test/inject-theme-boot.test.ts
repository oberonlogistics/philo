// Tests for oberon/scripts/inject-theme-boot.mjs, which oberon/Dockerfile runs on the built shell.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BOOT_PATH, injectThemeBoot, versionOf } from '../../scripts/inject-theme-boot.mjs'

const ROOT = join(import.meta.dirname, '..', '..', '..')
const SHELL = readFileSync(join(ROOT, 'apps', 'web', 'index.html'), 'utf8')
const BOOT = readFileSync(join(ROOT, 'oberon', 'web', 'philo-theme.js'))
const DOCKERFILE = readFileSync(join(ROOT, 'oberon', 'Dockerfile'), 'utf8')

/** What Vite makes of the shell: its module script and stylesheet moved into <head>. */
const BUILT = SHELL.replace(
  /<\/head>/,
  '  <script type="module" crossorigin src="/assets/index-abc.js"></script>\n' +
    '    <link rel="stylesheet" crossorigin href="/assets/index-def.css">\n  </head>',
)

describe('inject-theme-boot.mjs', () => {
  it('adds the boot script as the last element of <head>, versioned by its content', () => {
    const version = versionOf(BOOT)
    const doc = new DOMParser().parseFromString(injectThemeBoot(BUILT, version), 'text/html')
    const last = doc.head.lastElementChild as HTMLScriptElement
    expect(last.localName).toBe('script')
    expect(last.getAttribute('src')).toBe(`${BOOT_PATH}?v=${version}`)
    // A classic, blocking script: before the first paint and before Philo's module applies its own theme.
    expect(last.hasAttribute('type') || last.hasAttribute('async') || last.hasAttribute('defer')).toBe(false)
    // After Philo's stylesheet, so the stylesheets it appends come later in the cascade.
    const order = [...doc.head.children].map((el) => el.getAttribute('src') ?? el.getAttribute('href'))
    expect(order.indexOf('/assets/index-def.css')).toBeLessThan(order.indexOf(`${BOOT_PATH}?v=${version}`))
  })

  it('changes nothing else in the shell', () => {
    const out = injectThemeBoot(BUILT, versionOf(BOOT))
    expect(out.replace(/\n[ \t]*<script src="\/oberon\/philo-theme\.js\?v=[0-9a-f]{12}"><\/script>/, '')).toBe(BUILT)
  })

  it('versions by a 12-character content hash that follows the script', () => {
    expect(versionOf(BOOT)).toMatch(/^[0-9a-f]{12}$/)
    expect(versionOf(Buffer.concat([BOOT, Buffer.from('\n')]))).not.toBe(versionOf(BOOT))
  })

  it('refuses a shell it cannot edit safely', () => {
    const version = versionOf(BOOT)
    expect(() => injectThemeBoot('<html><body></body></html>', version)).toThrow(/one <\/head>/)
    expect(() => injectThemeBoot('<head></head><template></head></template>', version)).toThrow(/found 2/)
    expect(() => injectThemeBoot(injectThemeBoot(BUILT, version), version)).toThrow(/already/)
    expect(() => injectThemeBoot(BUILT, '"><script>')).toThrow(/content hash/)
  })

  it('is what oberon/Dockerfile runs on the stock shell, whose result replaces it', () => {
    expect(DOCKERFILE).toMatch(
      /RUN node \/tmp\/oberon\/inject-theme-boot\.mjs \/app\/apps\/web\/dist\/index\.html \/tmp\/oberon\/philo-theme\.js \/tmp\/index\.html/,
    )
    expect(DOCKERFILE).toMatch(/COPY --from=oberon-shell \/tmp\/index\.html \/app\/apps\/web\/dist\/index\.html/)
  })
})
