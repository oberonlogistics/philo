# Philo in the Oberon Logistics design language

Philo follows the design guide of **oberonlogistics-common v2.4.0** (`DESIGN.md` there), like Dashboard, Handbook and
the OL Auth portal. This file records how, and only Philo's own choices; the guide is the reference for everything
else. The chrome's wiring is [`chrome.md`](chrome.md).

## 1. How Philo gets the shared files

The other apps vendor a tagged release of common (`scripts/sync-common.ts --ref vX.Y.Z`, `vendor/common.json`). Philo
cannot: this repository is public and common is private ([`oberon/AGENTS.md`](../AGENTS.md)). So:

- **At runtime**, Philo loads `tokens.css`, `fonts.css` and `ol-chrome.js` from OL Auth's `/chrome/v1/`, which serves
  the release OL Auth vendored (the Plus Jakarta Sans files come with `fonts.css`).
- **The pin**, [`oberon/common.json`](../common.json), records the release this layer is written against: tag, commit,
  and the SHA-256 of the runtime files and of the guide. No content. `node oberon/scripts/sync-common.mjs --ref
  vX.Y.Z` rewrites it (needs `gh` with read access to common). Bump it when OL Auth syncs a new release, and check
  the guide's changes against `philo-ol.css`.
- **Written here, not copied:** `philo-theme.js` (the theme boot script, DESIGN §2.2) and `philo-ol.css` (the shared
  colour roles on Philo's components, below). Common's `components.css` and `outsider.css` are not served by OL Auth,
  so Philo cannot load them.

**Oberon Design v3 (draft on common `main`).** Philo takes the shared colours, theme and chrome. It is a dense
operational CRM on a fixed 15 px root; v3's 36 px control scale is what the app bar's search and actions follow.
`components.css` is still not served by OL Auth, so `philo-ol.css` keeps mapping Philo's own classes onto the guide
rather than loading the shared component sheet.

## 2. What follows the guide

| Guide | In Philo |
|---|---|
| §2.1 colours, light and dark | Every Philo token maps to an `--ol-*` token (`philo-ol.css` part 1; [`chrome.md`](chrome.md) §4.2). Philo's `--accent` is the link colour; submits and primary buttons fill in the action colour. |
| §2.2 theme | The `ol-theme` cookie under `themeDomain`, applied before the first paint by `philo-theme.js`, written by the chrome's menu ([`chrome.md`](chrome.md) §4). |
| §2.3 type | Plus Jakarta Sans from `fonts.css`; headings in the heading colour at 700. Sizes stay Philo's (H1 20.6 px, a card's H2 14.3 px, body 15 px). |
| §1.6 focus | One 3 px ring in the focus colour; a field shows the focus colour on its border instead of a second outline. |
| §3.2 / §5 app bar (pattern B) | The 3 px green rule along its top, the current tab underlined in the link colour, the chrome at the right. The lead search box (ADR-0022) sits with the bar's right-hand tools (ol-design §5 order: search first), ahead of the funnel switcher and *New lead*: one field-shaped control matching `<ol-search-button>` (352×36, sunken surface, search glyph, `/` shortcut hint, quiet `?` for operators). `/` focuses the box unless focus is already in an `INPUT`, `TEXTAREA`, `SELECT` or contenteditable (same rule as the shared chrome). Help and chips drop under the bar. The funnel switcher and *New lead* are the guide's default button at the 36 px control scale: control-edge border, shared radius, 14 px at 600, a bordered surface (*New lead* opens a form, so it is not filled). On a phone *New lead* is a 36 px square and the search spans the full second row. |
| §4 buttons | A destructive action starts as quiet red text (*Delete lead…*, *Delete funnel*, each behind a confirmation) and only the step that confirms it (*Delete for good*) is filled red. Heights stay Philo's. |
| §2.1 selected, §7.1 notices | The current settings section on the selected tint with a link-coloured edge; "That worked" in the good tone. |

## 3. Where Philo differs, on purpose

- **Tabs on a phone.** Below 760 px Philo's tabs drop to a second row under the bar (upstream's layout), not to a
  bottom bar below 900 px. Moving them is an upstream layout change; the second row keeps every tab one tap away.
- **No logo chip.** The bar starts with the *Philo* wordmark. The guide's logo chip needs the brand logo, which this
  repository may carry only once it is public on the Oberon website (`oberon/AGENTS.md`).
- **Control sizes.** Page fields and buttons keep Philo's one height (35.75 px: 15 px text, 1.45 line height), so a
  field and its button always line up. The app bar's search and actions use v3's 36 px control scale; the chrome's
  own tools stay 40 px until chrome v2.
- **The chrome's own tools** (app launcher, account pill) size in rem, so on Philo's 15 px root they draw at 37.5 px,
  not 40. The fix is in the chrome (v2.4.1, sizing that ignores the host's root), not here.
- **Signed-out screens** keep Philo's centred card with the shared tokens and type, not the guide's §8 brand panel.
  With OL Auth in front, the sign-in page a person sees is OL Auth's own; Philo's card is a one-click hop to it.
- **Theme colour meta.** `theme.ts` sets the browser's `theme-color` from Philo's own top-bar colours, a shade off
  the shared surface in dark mode. Changing it is an upstream edit for one colour.
- **The account menu** shows initials, not the uploaded avatar, and no role pills ([`chrome.md`](chrome.md) §7,
  item 7).
- **Body line height** stays Philo's 1.45 (the guide's body is 1.5), so dense lists keep their rhythm.

## 4. Without OL Auth

Standalone Philo (no `PHILO_OIDC_ISSUER`, no host script) never loads any of this and looks as upstream Philo does.
With the host script but OL Auth unreachable, the chrome fails to mount and Philo keeps its own account menu. On a
browser where the host has mounted before, `philo-theme.js` has already added `philo-ol.css` (from Philo's origin),
which falls back to Philo's colours.
