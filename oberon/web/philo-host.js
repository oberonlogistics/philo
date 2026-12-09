/*
 * philo-host.js: Philo's host script for the shared Oberon Logistics chrome.
 *
 * Philo loads it after sign-in when PHILO_WEB_HOST_SCRIPT_URL=/oberon/philo-host.js and calls
 * window.PhiloHost.mount(ctx) (the contract is ADR-0013, "An opt-in operator host script in the PWA, with a top-bar
 * slot"). It loads the chrome from OL Auth at ${ctx.issuer}/chrome/v1/, fills the top-bar slot with the bell, the app
 * switcher and the account menu, and replaces Philo's own account menu. Spec: oberon/docs/chrome.md §3.2 and §4.
 * philo-ol.css is loaded from beside this script with this script's query, so one ?v=<tag> versions both files.
 *
 * Chrome contract: common v2.4.0 (oberon/common.json). The account menu draws `me` from Philo's own record of the
 * person, so the only OL Auth token it asks for is `auth:apps` (the app switcher). The theme is the shared `ol-theme`
 * cookie under ctx.config.themeDomain; philo-theme.js applies it before the first paint, from the settings this
 * script leaves in localStorage["philo.ol-host"], and the sync below keeps Philo's own store equal to it.
 *
 * Failure rules. Before mount resolves, any failure rejects, so Philo keeps its own menu: the script does not load,
 * defines no OLChrome, the account menu does not upgrade within READY_MS, or it throws or reports an error while it
 * connects. Philo's own deadline (5 s from injecting this script, ADR-0013) also aborts ctx.signal, which rejects the
 * same way; READY_MS is short enough that the host's own reason is the one Philo logs. After it resolves, a failure the host can see (the account menu reports an error before the person has
 * used it, the menu leaves the slot, or the chrome throws) calls ctx.fallback(), and Philo shows its own menu again.
 * Either way the person can sign out. The script loads in CORS mode (OL Auth answers launch origins with ACAO), so
 * its errors carry its URL; a muted "Script error." names no script and is not counted.
 *
 * A classic script with no build step and no dependencies. Nothing here is copied from the chrome's source.
 */
(() => {
  'use strict'

  const CHROME_PATH = '/chrome/v1/'
  // Beside this script, with its query: ?v=<tag> on PHILO_WEB_HOST_SCRIPT_URL versions the stylesheet too, since the
  // image sends no Cache-Control for /oberon/ (oberon/DEPLOY.md §3.2).
  const MAPPING_CSS = mappingCssUrl(document.currentScript)
  // The same breakpoint as Philo's own narrow layout (apps/web/src/index.css, `@media (max-width: 760px)`).
  const COMPACT_QUERY = '(max-width: 760px)'
  const THEMES = ['light', 'dark', 'system']
  const AUTH_SCOPE = 'auth:apps'
  const NOTIFY_SCOPE = 'notify:read'
  // Read by philo-theme.js on the next load: what to preload and where the theme cookie lives.
  const HOST_KEY = 'philo.ol-host'
  // The theme this script last handed to Philo's store; philo-theme.js reads a different `philo.theme` as a newer
  // choice made with Philo's own picker.
  const SYNCED_KEY = 'philo.ol-theme-synced'
  /**
   * How long the account menu may take to upgrade when the chrome defines it after its script has loaded. Philo gives
   * the whole mount 5 s from injecting this script (HOST_TIMEOUT_MS in apps/web/src/host.ts), and the downloads come
   * out of that, so this stays well inside it.
   */
  const READY_MS = 2000

  /** One load of ol-chrome.js per page, shared by every mount; cleared on failure so a later mount can try again. */
  let pendingChrome = null
  /**
   * One silent getToken at a time for this page. The bell (notify:read) and the app switcher (auth:apps) both ask
   * at mount; without a queue they open two hidden /oauth2/auth frames for the same client, and an IdP that keeps
   * one login CSRF cookie per client (Hydra) rejects one with request_forbidden. Philo's extra-token helper then
   * caches that as a refusal until the next sign-in (oberonlogistics/philo#53).
   */
  let tokenChain = Promise.resolve()

  function mappingCssUrl(current) {
    const src = current && typeof current.src === 'string' ? current.src : ''
    if (src === '') return '/oberon/philo-ol.css'
    try {
      const url = new URL('philo-ol.css', src)
      url.search = new URL(src).search
      return url.href
    } catch {
      return '/oberon/philo-ol.css'
    }
  }

  function trimSlash(url) {
    return String(url).replace(/\/+$/, '')
  }

  /** An absolute http(s) URL from ctx.config, or undefined. */
  function configUrl(value) {
    if (typeof value !== 'string' || value === '') return undefined
    try {
      const url = new URL(value)
      return url.protocol === 'https:' || url.protocol === 'http:' ? value : undefined
    } catch {
      return undefined
    }
  }

  /** A cookie parent domain from ctx.config (`oberonlogistics.com`), or '' for none: host-only on a local host. */
  function themeDomainOf(value) {
    if (typeof value !== 'string') return ''
    const domain = value.trim().toLowerCase().replace(/^\.+|\.+$/g, '')
    return /^[a-z0-9.-]+$/.test(domain) ? domain : ''
  }

  function remember(key, value) {
    try {
      window.localStorage.setItem(key, value)
    } catch {
      // Storage refused: the next load paints with Philo's own theme until the chrome runs.
    }
  }

  function abortError(signal) {
    return signal.reason instanceof Error ? signal.reason : new Error('PhiloHost: the mount was aborted')
  }

  function loadChrome(src, issuer) {
    if (window.OLChrome) return Promise.resolve(false)
    if (pendingChrome) return pendingChrome
    pendingChrome = new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.addEventListener('load', () => {
        if (window.OLChrome) resolve(true)
        else {
          pendingChrome = null
          script.remove()
          reject(new Error('PhiloHost: ol-chrome.js loaded but defined no OLChrome'))
        }
      }, { once: true })
      script.addEventListener('error', () => {
        pendingChrome = null
        script.remove()
        reject(new Error(`PhiloHost: ol-chrome.js failed to load from ${src}`))
      }, { once: true })
      script.crossOrigin = 'anonymous'
      script.src = src
      script.async = true
      script.dataset.issuer = issuer
      script.dataset.deferConfig = ''
      document.head.append(script)
    })
    return pendingChrome
  }

  /** Resolves with the chrome load, rejects with it or when the signal aborts first. */
  function untilLoadedOrAborted(load, signal) {
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(abortError(signal))
      signal.addEventListener('abort', onAbort, { once: true })
      load.then(
        (value) => {
          signal.removeEventListener('abort', onAbort)
          resolve(value)
        },
        (error) => {
          signal.removeEventListener('abort', onAbort)
          reject(error)
        },
      )
    })
  }

  function el(tag, attrs, children) {
    const node = document.createElement(tag)
    for (const [name, value] of Object.entries(attrs || {})) node.setAttribute(name, value)
    if (children) node.append(...children)
    return node
  }

  function readTheme() {
    const value = document.documentElement.getAttribute('data-theme')
    return value === null ? 'system' : value
  }

  async function mount(ctx) {
    if (!ctx || ctx.version !== 1) throw new Error(`PhiloHost: unsupported context version ${ctx && ctx.version}`)
    const signal = ctx.signal
    if (signal.aborted) throw abortError(signal)

    const issuer = trimSlash(ctx.issuer)
    const base = `${issuer}${CHROME_PATH}`
    const config = ctx.config && typeof ctx.config === 'object' ? ctx.config : {}
    const notifyUrl = configUrl(config.notifyUrl) && trimSlash(config.notifyUrl)
    const notifyResource = configUrl(config.notifyResource)
    const themeDomain = themeDomainOf(config.themeDomain)
    const user = ctx.user && typeof ctx.user === 'object' ? ctx.user : {}
    const me = {
      name: typeof user.name === 'string' ? user.name : '',
      email: typeof user.email === 'string' ? user.email : '',
    }

    // Everything to undo when the signal aborts or the mount fails.
    const undo = []
    const cleanup = () => {
      while (undo.length) {
        try {
          undo.pop()()
        } catch {
          // Keep undoing the rest.
        }
      }
    }
    signal.addEventListener('abort', cleanup, { once: true })

    // 1. Stylesheets, in this order so the mapping sees the tokens; then the chrome. One philo-theme.js already added
    //    on this load is kept, and stays when this mount ends.
    const styles = [`${base}tokens.css`, `${base}fonts.css`, MAPPING_CSS]
    remember(HOST_KEY, JSON.stringify({ styles, themeDomain }))
    const preloaded = new Set(
      [...document.head.querySelectorAll('link[rel="stylesheet"][data-philo-ol]')].map((link) => link.href),
    )
    for (const href of styles) {
      if (preloaded.has(new URL(href, document.baseURI).href)) continue
      const link = el('link', { rel: 'stylesheet', href })
      document.head.append(link)
      undo.push(() => link.remove())
    }
    const themeAtMount = readTheme()

    let freshLoad
    try {
      freshLoad = await untilLoadedOrAborted(loadChrome(`${base}ol-chrome.js`, issuer), signal)
    } catch (error) {
      signal.removeEventListener('abort', cleanup)
      cleanup()
      throw error
    }
    const chrome = window.OLChrome

    // Before mount resolves a failure is recorded and rejects; after, it gives Philo its own menu back.
    let resolved = false
    let failure = null
    let fallBack = null
    const fail = (reason) => {
      if (!resolved) failure = failure || reason
      else if (fallBack) fallBack()
    }
    const failed = () => {
      if (!failure) return false
      signal.removeEventListener('abort', cleanup)
      cleanup()
      return true
    }

    // 2. The elements: bell (only with the shared feed), switcher, account menu. No toast-new: Philo's new leads
    //    already reach the person by push and email. Built now, inserted after the chrome is configured.
    const slot = ctx.slot
    const items = (ctx.accountItems || []).map((item) => {
      const a = el('a', { slot: 'item', href: item.path }, [item.label])
      a.addEventListener('click', (event) => {
        if (event.defaultPrevented || event.button !== 0) return
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        ctx.navigate(item.path)
      })
      return a
    })
    const menu = el('ol-account-menu', {}, items)
    const parts = []
    if (notifyUrl) parts.push(el('ol-notifications'))
    parts.push(el('ol-app-switcher', { current: ctx.clientId }), menu)

    // 3. Configure the chrome before any element connects, so a reused chrome never draws the last session's
    //    cached account. Tokens only for OL Auth's API and Notify's resource, which are the operator's allow-list
    //    (PHILO_WEB_HOST_TOKEN_RESOURCES); Philo refuses anything else anyway. No prompt: OL Auth answers a first
    //    silent request for a new audience only without one. Asks share the page-level tokenChain so auth and
    //    notify never run two silent flows at once.
    let live = true
    undo.push(() => {
      live = false
    })
    const ask = (request) => {
      const result = tokenChain.then(async () => {
        if (!live) return null
        try {
          return (await ctx.getToken(request)) || null
        } catch {
          return null
        }
      })
      // Keep the chain moving after settle (including a throw that somehow escaped ask).
      tokenChain = result.then(
        () => undefined,
        () => undefined,
      )
      return result
    }
    const getToken = async ({ audience } = {}) => {
      if (audience === 'auth') return ask({ resource: `${issuer}/api`, scope: AUTH_SCOPE })
      if (audience === 'notify' && notifyResource) return ask({ resource: notifyResource, scope: NOTIFY_SCOPE })
      return null
    }
    const options = { issuer, themeDomain, me, getToken, onSignOut: () => ctx.signOut() }
    if (notifyUrl) options.notifyUrl = notifyUrl
    chrome.configure(options)
    // A chrome already on the page (an earlier sign-in) holds the last person's account and apps.
    if (!freshLoad && typeof chrome.refresh === 'function') chrome.refresh({ me })

    // Watch for the chrome's failures before inserting: a menu that throws while it renders does so during insert.
    // ol-theme-change fires only from the theme control, so it means the person has used a drawn menu (and with it
    // Sign out). It does not prove every later error is harmless; a theme the browser would not store is one.
    let used = false
    const onThemeChange = () => {
      used = true
    }
    const onMenuError = () => {
      if (!used) fail(new Error('PhiloHost: the account menu reported an error'))
    }
    menu.addEventListener('ol-theme-change', onThemeChange)
    menu.addEventListener('ol-chrome-error', onMenuError)
    undo.push(() => {
      menu.removeEventListener('ol-theme-change', onThemeChange)
      menu.removeEventListener('ol-chrome-error', onMenuError)
    })
    const chromeSrc = `${base}ol-chrome.js`
    const onWindowError = (event) => {
      if (event && event.filename === chromeSrc) fail(new Error('PhiloHost: ol-chrome.js threw'))
    }
    window.addEventListener('error', onWindowError)
    undo.push(() => window.removeEventListener('error', onWindowError))

    slot.replaceChildren(...parts)
    undo.push(() => slot.replaceChildren())
    if (failed()) throw failure

    // The account menu is required: it must upgrade (every chrome element has an open shadow root). A chrome that
    // defines it after its script loads gets READY_MS.
    if (!menu.shadowRoot && !customElements.get('ol-account-menu')) {
      let timer
      try {
        await untilLoadedOrAborted(
          Promise.race([
            customElements.whenDefined('ol-account-menu'),
            new Promise((resolve) => {
              timer = setTimeout(resolve, READY_MS)
            }),
          ]),
          signal,
        )
      } catch (error) {
        failure = failure || error
      } finally {
        clearTimeout(timer)
      }
    }
    if (!menu.shadowRoot) fail(new Error('PhiloHost: the chrome did not upgrade ol-account-menu'))
    if (failed()) throw failure

    // Compact account menu on narrow screens.
    if (typeof window.matchMedia === 'function') {
      const media = window.matchMedia(COMPACT_QUERY)
      const apply = () => menu.toggleAttribute('compact', media.matches)
      apply()
      media.addEventListener('change', apply)
      undo.push(() => media.removeEventListener('change', apply))
    }

    // 4. Theme: the chrome applies the shared theme (the ol-theme cookie, a choice in its menu, another tab) to
    //    data-theme; pass every change to Philo's store and record it as synced. The last value seen is the loop
    //    guard, because setTheme writes the same attribute back.
    let lastTheme = themeAtMount
    const syncTheme = () => {
      const theme = readTheme()
      if (theme === lastTheme || !THEMES.includes(theme)) return
      lastTheme = theme
      ctx.setTheme(theme)
      remember(SYNCED_KEY, theme)
    }
    const themeObserver = new MutationObserver(syncTheme)
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    undo.push(() => themeObserver.disconnect())
    syncTheme() // a theme the chrome applied while it loaded

    // After mount: give Philo its own menu back on a failure we can see.
    let fellBack = false
    fallBack = () => {
      if (fellBack || !live) return
      fellBack = true
      themeObserver.disconnect() // Philo's own picker owns the theme again
      slotObserver.disconnect()
      menu.remove()
      if (typeof ctx.fallback === 'function') ctx.fallback()
    }
    const slotObserver = new MutationObserver(() => {
      if (!slot.contains(menu)) fallBack()
    })
    slotObserver.observe(slot, { childList: true })
    // Disconnect before the slot is emptied on abort, so cleanup is not reported as a failure.
    undo.push(() => slotObserver.disconnect())

    // 5. Philo hides its own menu.
    resolved = true
    return { replaces: ['account-menu'] }
  }

  window.PhiloHost = { mount }
})()
