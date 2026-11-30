/*
 * philo-theme.js: Philo's first-paint theme boot script for the shared Oberon Logistics theme (common DESIGN.md §2.2,
 * oberon/docs/chrome.md §4). oberon/Dockerfile puts it in the shell's <head> as a classic blocking script, so it runs
 * before the first paint and before Philo's own module (apps/web/src/main.tsx), which applies `philo.theme`.
 *
 * It does nothing until philo-host.js has mounted once on this origin and left its settings in
 * localStorage["philo.ol-host"]: the issuer's stylesheets, Philo's mapping and the cookie's parent domain
 * (PHILO_WEB_HOST_CONFIG `themeDomain`). The shell is a static file, so it cannot carry them itself; the first visit on
 * a device paints with Philo's own theme and look, and the chrome corrects it when it loads.
 *
 * Then, in this order:
 * 1. Adds the remembered stylesheets (tokens, fonts, Philo's mapping), so signed-out screens and the first paint of a
 *    signed-in one already have the shared look. Not render-blocking: a slow OL Auth never delays the page.
 * 2. Picks the theme: a choice made with Philo's own picker since the last sync (signed out, or after the chrome fell
 *    back), else the `ol-theme` cookie, else localStorage["ol-theme"], else Philo's own `philo.theme`, else system.
 *    The cookie is read and written only when this host can write it (the same rule as ol-chrome.js), so a choice
 *    saved here is never overruled by a cookie it cannot change.
 * 3. Rewrites the cookie (Safari keeps a script-written cookie seven days; each load starts that again), and keeps
 *    localStorage["ol-theme"], `philo.theme` and the sync marker equal to the result, so main.tsx paints the same.
 * 4. Sets <html data-theme> (`system` removes it).
 *
 * A classic script with no build step and no dependencies. Nothing here is copied from oberonlogistics-common.
 */
(() => {
  'use strict'

  const COOKIE = 'ol-theme'
  const SHARED_KEY = 'ol-theme'
  const PHILO_KEY = 'philo.theme'
  const HOST_KEY = 'philo.ol-host'
  const SYNCED_KEY = 'philo.ol-theme-synced'
  const MAX_AGE = 34560000
  const THEMES = ['light', 'dark', 'system']

  const valid = (value) => (THEMES.includes(value) ? value : null)

  function get(key) {
    try {
      return window.localStorage.getItem(key)
    } catch {
      return null
    }
  }

  function set(key, value) {
    try {
      window.localStorage.setItem(key, value)
    } catch {
      // Storage refused: this load is still right, the next one starts over.
    }
  }

  /** philo-host.js's settings, or null when the host has never mounted here or they do not parse. */
  function remembered() {
    try {
      const value = JSON.parse(get(HOST_KEY) || 'null')
      if (!value || typeof value !== 'object') return null
      const styles = Array.isArray(value.styles) ? value.styles.filter((s) => typeof s === 'string') : []
      const themeDomain = typeof value.themeDomain === 'string' ? value.themeDomain : ''
      return { styles, themeDomain }
    } catch {
      return null
    }
  }

  /** An http(s) URL, absolute or resolved against this page; anything else is dropped. */
  function styleUrl(value) {
    try {
      const url = new URL(value, window.location.href)
      return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null
    } catch {
      return null
    }
  }

  function addStylesheets(styles) {
    const head = document.head
    if (!head) return
    for (const href of styles.map(styleUrl)) {
      if (href === null) continue
      const link = document.createElement('link')
      link.rel = 'stylesheet'
      link.href = href
      link.dataset.philoOl = ''
      head.append(link)
    }
  }

  const EDGE_DOTS = /^\.+|\.+$/g
  // localhost, a name under it, an IPv4 address, or an IPv6 one (the only hosts with a colon).
  const LOCAL_HOST = /^(?:(?:.+\.)?localhost|[\d.]+|.*:.*)$/
  const bare = (host) =>
    String(host || '')
      .trim()
      .toLowerCase()
      .replace(EDGE_DOTS, '')

  /**
   * The cookie's Domain attribute: the parent, '' for a host-only cookie (a local host), or null when this host cannot
   * write it (no parent on a public host, or a host outside the parent). Never guessed from the host name.
   */
  function cookieDomain(hostname, themeDomain) {
    const host = bare(hostname)
    if (host === '') return null
    const parent = bare(themeDomain)
    const local = LOCAL_HOST.test(host)
    if (parent === '') return local ? '' : null
    if (!/^[a-z0-9.-]+$/.test(parent)) return null
    if (host !== parent && !host.endsWith(`.${parent}`)) return null
    return local ? '' : parent
  }

  function readCookie() {
    let raw = ''
    try {
      raw = document.cookie
    } catch {
      return null
    }
    for (const part of raw.split(';')) {
      const eq = part.indexOf('=')
      if (eq > 0 && part.slice(0, eq).trim() === COOKIE) {
        const value = valid(part.slice(eq + 1).trim())
        if (value !== null) return value
      }
    }
    return null
  }

  function writeCookie(theme, domain) {
    let line = `${COOKIE}=${theme}; Path=/; Max-Age=${MAX_AGE}; SameSite=Lax`
    if (domain !== '') line += `; Domain=${domain}`
    if (window.location.protocol === 'https:') line += '; Secure'
    try {
      document.cookie = line
    } catch {
      // The browser refused it (a public suffix, say): localStorage still holds the choice.
    }
  }

  const host = remembered()
  if (host === null) return
  addStylesheets(host.styles)

  const domain = cookieDomain(window.location.hostname, host.themeDomain)
  const cookie = domain === null ? null : readCookie()
  const shared = valid(get(SHARED_KEY))
  const philo = valid(get(PHILO_KEY))
  const synced = valid(get(SYNCED_KEY))
  // Philo's picker writes only philo.theme. When it no longer matches the last sync, the person chose since then.
  const own = synced !== null && philo !== null && philo !== synced ? philo : null
  const stored = own ?? cookie ?? shared ?? philo
  const theme = stored ?? 'system'

  // Only a stored choice goes in the cookie: an empty browser must not tell every other app "system".
  if (stored !== null && domain !== null) writeCookie(stored, domain)
  if (stored !== null) set(SHARED_KEY, stored)
  set(PHILO_KEY, theme)
  set(SYNCED_KEY, theme)

  const root = document.documentElement
  if (theme === 'system') root.removeAttribute('data-theme')
  else root.setAttribute('data-theme', theme)
})()
