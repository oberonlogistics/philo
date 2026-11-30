#!/usr/bin/env node
// inject-theme-boot.mjs: puts philo-theme.js in the built shell's <head> (oberon/docs/chrome.md §4.1).
//
//   node inject-theme-boot.mjs <dist/index.html> <philo-theme.js> <out.html>
//
// oberon/Dockerfile runs it on the stock image's apps/web/dist/index.html, so Philo's own index.html stays upstream's.
// The tag goes last in <head>: after Vite's stylesheet, so the stylesheets the boot script appends come after Philo's
// own; and as a classic script it runs before Vite's module script, which applies Philo's stored theme.
// The query is the script's content hash: /oberon/ files carry no Cache-Control of their own.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const BOOT_PATH = '/oberon/philo-theme.js'

/** The first 12 hex characters of the script's SHA-256. */
export function versionOf(script) {
  return createHash('sha256').update(script).digest('hex').slice(0, 12)
}

/** The shell with the boot script's tag as the last element of <head>. Throws on anything else to edit. */
export function injectThemeBoot(html, version) {
  if (!/^[0-9a-f]{12}$/.test(version)) throw new Error(`not a content hash: ${version}`)
  if (html.includes(BOOT_PATH)) throw new Error(`the shell already loads ${BOOT_PATH}`)
  const ends = html.match(/<\/head>/gi) ?? []
  if (ends.length !== 1) throw new Error(`expected one </head> in the shell, found ${ends.length}`)
  const tag = `<script src="${BOOT_PATH}?v=${version}"></script>`
  return html.replace(/([ \t]*)<\/head>/i, (_, indent) => `${indent}  ${tag}\n${indent}</head>`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [input, script, output] = process.argv.slice(2)
  if (!input || !script || !output) {
    console.error('usage: inject-theme-boot.mjs <index.html> <philo-theme.js> <out.html>')
    process.exit(2)
  }
  const html = injectThemeBoot(readFileSync(input, 'utf8'), versionOf(readFileSync(script)))
  writeFileSync(output, html)
  console.log(`${output}: ${BOOT_PATH} added to <head>`)
}
