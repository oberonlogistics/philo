#!/usr/bin/env node
// sync-common.mjs: pin the oberonlogistics-common release Philo is styled against, in oberon/common.json.
//
//   node oberon/scripts/sync-common.mjs --ref <tag>
//
// The other first-party apps vendor common's files. Philo cannot: this repository is public and common is private
// (oberon/AGENTS.md). Philo loads the same files at runtime from OL Auth's /chrome/v1/, which serves the release OL
// Auth synced. This records which release that is (its commit and the SHA-256 of each file Philo loads), so a review
// can tell what philo-ol.css and philo-theme.js were written against, and an operator can compare the hashes with
// what OL Auth serves. It copies nothing. Needs the GitHub CLI signed in with read access to common.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

const REPO = 'oberonlogistics/oberonlogistics-common'
const MANIFEST = join(import.meta.dirname, '..', 'common.json')

/** What Philo loads from ${issuer}/chrome/v1/, by its path in common. */
export const RUNTIME = {
  'tokens.css': 'packages/brand/tokens.css',
  'fonts.css': 'packages/brand/fonts.css',
  'ol-chrome.js': 'packages/chrome/ol-chrome.js',
}

/** Read by Philo's own code, never loaded: the guide and the theme contract philo-theme.js implements. */
export const REFERENCES = {
  guide: 'DESIGN.md',
  'theme-boot': 'packages/chrome/ol-theme.js',
}

const gh = (...args) => execFileSync('gh', args, { maxBuffer: 16 * 1024 * 1024 })
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

function main(argv) {
  const at = argv.indexOf('--ref')
  const ref = at >= 0 ? argv[at + 1] : undefined
  if (!ref || !/^v\d+\.\d+\.\d+$/.test(ref)) {
    console.error('usage: sync-common.mjs --ref vX.Y.Z (a release tag)')
    process.exit(2)
  }
  const commit = gh('api', `repos/${REPO}/commits/${ref}`, '--jq', '.sha').toString().trim()
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`no commit for ${ref}`)
  const hash = (path) =>
    sha256(gh('api', '-H', 'Accept: application/vnd.github.raw', `repos/${REPO}/contents/${path}?ref=${commit}`))
  const manifest = {
    repo: REPO,
    ref,
    commit,
    runtime: Object.fromEntries(Object.entries(RUNTIME).map(([name, path]) => [name, { path, sha256: hash(path) }])),
    references: Object.fromEntries(
      Object.entries(REFERENCES).map(([name, path]) => [name, { path, sha256: hash(path) }]),
    ),
  }
  writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`)
  console.log(`oberon/common.json: ${REPO}@${ref} (${commit.slice(0, 12)})`)
}

if (process.argv[1] === import.meta.filename) main(process.argv.slice(2))
