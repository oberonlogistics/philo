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
- **Written here, not copied:** `philo-theme.js` (the theme boot script, DESIGN §2.2) and `philo-ol.css` (Philo's
  components in the shared shapes, below). Common's `components.css` and `outsider.css` are not served by OL Auth, so
  Philo cannot load them; its own classes are reshaped instead.

## 2. What follows the guide

| Guide | In Philo |
|---|---|
| §2.1 colours, light and dark | Every Philo token maps to an `--ol-*` token (`philo-ol.css` part 1; [`chrome.md`](chrome.md) §4.2). Philo's `--accent` is the link colour; fills use the action colour. |
| §2.2 theme | The `ol-theme` cookie under `themeDomain`, applied before the first paint by `philo-theme.js`, written by the chrome's menu ([`chrome.md`](chrome.md) §4). |
| §2.3 type | Plus Jakarta Sans; the root at the browser's 16 px and body text 15 px, as in the other apps (Philo's own stylesheet makes the root 15 px, which would draw every shared rem, and the chrome's 40 px tools, at 15/16); H1 28 px, a settings section's H2 22 px, a card's H2 18 px, H3 15 px, all 700 in the heading colour; hints 13 px; table headers and menu headings 12 px, 700, upper case, 0.08 em. |
| §2.4 spacing and shape | Page 76 rem wide, 32 px above, 24 px at the sides (16 px on a phone); radii and shadows from the tokens; cards with the resting shadow. |
| §3.2 app bar (pattern B) | 56 px, the 3 px green rule along its top, the current tab underlined in the link colour, the chrome at the right. |
| §4 buttons | 40 px, 600, bordered surface; submit and primary (and *New lead*) filled in the action colour. In the app bar the funnel switcher, *New lead* (a 40 px square on a phone) and the chrome's tools are all 40 px, with one padding, radius and type. A button that ends a row of fields (*Add funnel*, *Invite*, *Send test email*, *Save detail*) is as tall as the fields. A destructive action starts as quiet red text (*Delete lead…*, *Delete funnel*, each behind a confirmation) and only the step that confirms it (*Delete for good*) is filled red. |
| §4 fields | 44 px, the 3 px focus ring and the focus colour on the border instead of a second outline. |
| §4 pills, tables | 12 px 600 pills; header cells on surface-2; cells top-aligned. |
| §7.1 notices | "That worked" in the good tone (good ink on the accent tint). |

## 3. Where Philo differs, on purpose

- **Tabs on a phone.** Below 760 px Philo's tabs drop to a second row under the bar (upstream's layout), not to a
  bottom bar below 900 px. Moving them is an upstream layout change; the second row keeps every tab one tap away.
- **No logo chip.** The bar starts with the *Philo* wordmark. The guide's logo chip needs the brand logo, which this
  repository may carry only once it is public on the Oberon website (`oberon/AGENTS.md`).
- **Compact controls inside a board lane** (quick add, a card's stage picker, a lane's tools) stay 28–32 px: a lane
  is 288 px wide and holds many cards.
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
which falls back to Philo's colours with the shared sizes.
