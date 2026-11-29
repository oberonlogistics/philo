// oberon/common.json pins the oberonlogistics-common release Philo's Oberon layer is written against. Nothing of
// common's is in this repository (it is private, Philo public): the pin names a commit and hashes, never content.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { REFERENCES, RUNTIME } from '../../scripts/sync-common.mjs'

const OBERON = join(import.meta.dirname, '..', '..')
const PIN = JSON.parse(readFileSync(join(OBERON, 'common.json'), 'utf8'))
const HOST = readFileSync(join(OBERON, 'web', 'philo-host.js'), 'utf8')

describe('oberon/common.json', () => {
  it('pins a release tag of common by its full commit', () => {
    expect(PIN.repo).toBe('oberonlogistics/oberonlogistics-common')
    expect(PIN.ref).toMatch(/^v\d+\.\d+\.\d+$/)
    expect(PIN.commit).toMatch(/^[0-9a-f]{40}$/)
  })

  it('hashes exactly the files sync-common.mjs names', () => {
    for (const [section, names] of [
      ['runtime', RUNTIME],
      ['references', REFERENCES],
    ] as const) {
      expect(Object.keys(PIN[section]).toSorted()).toEqual(Object.keys(names).toSorted())
      for (const [name, path] of Object.entries(names)) {
        expect(PIN[section][name]).toEqual({ path, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) })
      }
    }
  })

  it('lists as runtime files what philo-host.js loads from the issuer’s /chrome/v1/', () => {
    const loaded = new Set([...HOST.matchAll(/\$\{base\}([a-z-]+\.(?:css|js))/g)].map((m) => m[1]))
    expect([...loaded].toSorted()).toEqual(Object.keys(RUNTIME).toSorted())
  })

  it('names the guide version the Oberon docs say Philo follows', () => {
    const design = readFileSync(join(OBERON, 'docs', 'design.md'), 'utf8')
    expect(design).toContain(`oberonlogistics-common ${PIN.ref}`)
  })

  it('has no file of common’s beside it', () => {
    const ours = readdirSync(join(OBERON, 'web')).filter((name) => /\.(js|css)$/.test(name))
    expect(ours.toSorted()).toEqual(['philo-host.js', 'philo-ol.css', 'philo-theme.js'])
  })
})
