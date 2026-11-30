# Philo identity through OL Auth

Status: **decided in part, 2026-11-26.** Decided by the maintainer: several users with a user and an admin role
(§4.5, upstream ADR-0012, philo-crm/philo#66), and the OL Auth scopes `philo:user` and `philo:admin` (§5). As of the
2026-11-26 upstream sync (fork #12), rows 1–9 and 14–16 have merged upstream and reached the fork; the rest are in
progress or planned, as the §2 table says. The maintainer decided on 2026-11-26 to cut over first with **release 1**
([`oberon/CUTOVER.md`](../CUTOVER.md), fork PR #14): today's image, without rows 10 and 11, one OL Auth account,
and agents on API keys. The full wiring (§3) and the role analysis (§4) wait for an image that contains rows 10 and 11.

**Goal.** Everyone signs in to this fork through OL Auth, and nobody uses Philo's built-in IdP. The MCP
endpoint accepts agents (Claude Code, Claude connectors, Cursor) that register themselves at OL Auth with
dynamic client registration (DCR). The account that production uses today keeps its history, and every OL person
who holds a Philo role gets an account of their own.

**Sources.** OL Auth `docs/integration.md` (cited as *OLA §n*); Handbook `docs/deployment.md`, "Register
Handbook in OL Auth", and `packages/pwa/src/session.ts`; Philo at `origin/main` `ae2f9c5` (sync #12). Every
`file:line` below refers to that commit, except the §1 table's "Philo at `9e111df`" column, which keeps the record of
what each gap was before the upstream PRs, and the §2 sections for merged rows, which keep each PR's spec as
proposed; both cite that older commit.

## 1. Where Philo stands against OL Auth's contract

Philo already has an external-IdP mode (`PHILO_OIDC_ISSUER`, ADR-0006). In that mode the built-in
`/oauth` routes and discovery documents are not mounted. The API verifies the provider's JWTs against its JWKS
(`packages/server/src/auth/external-idp.ts:94-129`), and the PWA signs in by discovery (`packages/sdk/src/oidc.ts`).
The gaps, with the state of each on `ae2f9c5` in the last column. **Open at `ae2f9c5`: G2, G3, G5 and G6**, all
closed by rows 10 and 11 of §2.1:

| # | OL Auth requires or does | Philo at `9e111df` | Gap | At `ae2f9c5` |
|---|---|---|---|---|
| G1 | **No email in access tokens.** An access token carries `sub`, `client_id`, `scp`/`scope`, `aud` and `ext`. Email is in the ID token and `/userinfo` only (OLA §5.2, §5.4). | The first bind and first-account provisioning read `email` and `email_verified` from the **access token** (`external-idp.ts:108-112`, `:138-139`). Without them, `findOrProvisionUser` returns `undefined` and every token is refused. `docs/DEPLOYMENT.md:134-136` states the requirement. | **Was the blocker** (closed, last column). With OL Auth, no token could bind or provision an account. | **Closed** by #62 (ID-U2): on the unbound path, a token without a verified email gets it from userinfo (`external-idp.ts:138-175`, `:253`). |
| G2 | DCR clients have **random ids**, and an unused one is deleted and registers again (OLA §2.2). | Admits `PHILO_OIDC_CLIENT_ID` plus the static list `PHILO_OIDC_AGENT_CLIENT_IDS` only (`external-idp.ts:95-97`, `config.ts:95-98`). ADR-0006 (`docs/adr/0006-headless-server-sdk-clients.md:98-101`) records the allow-list. | **Blocker for agents.** A DCR client can never be listed ahead of time. | **Open**, row 11 (ID-U5). Still the static list (`external-idp.ts:120-122`, `config.ts:165-168`); `*` is read as a literal client id. |
| G3 | Authorize every operation on `scp` (OLA §6 step 5, §12.2). A token for an API with no scope is refused at OL Auth. | No scope check on external tokens. The built-in scopes `operator` and `mcp` "grant or withhold nothing" (ADR-0007). | Admitting any client (G2) is safe only with a scope check. Without one, a person who holds no Philo role could still get a token for Philo's audience through a first-party client that may ask for it. ADR-0012 makes the scopes the roles (`up/oidc-multi-user`). | **Closed** by #77 (row 10, v0.7.0) when `PHILO_OIDC_USER_SCOPE` and `PHILO_OIDC_ADMIN_SCOPE` are set. Release 1 leaves them unset, so it still has no scope check. |
| G4 | **Audiences.** A resource can carry several identifiers. A token holds the identifier that was asked for (OLA §3, §13 item 3). Handbook registers `/api` and `/mcp`. Its API accepts either; its MCP endpoint accepts only `/mcp`. | One optional `PHILO_OIDC_AUDIENCE` (`config.ts:94`, `external-idp.ts:79`). The MCP app forwards the caller's token to the API (`apps/mcp/src/app.ts:57-58`, `:102`, `:117`), so the API must accept the MCP token too. | One audience value cannot accept both the PWA's `/api` token and an agent's `/mcp` token. | **Closed** by #65 (ID-U1): `PHILO_OIDC_AUDIENCE` is a comma list (`config.ts:157-164`). |
| G5 | **MCP protected-resource metadata** at `/.well-known/oauth-protected-resource/mcp` with `resource` = the server's address, `authorization_servers` = the issuer, and the resource's scopes. A `401` carries `resource_metadata` (OLA §13 items 1-2). | The path and the 401 are already right (`apps/mcp/src/app.ts:19`, `:61-66`, `:96-107`). `authorization_servers` already comes from the API's sign-in config, so it names OL Auth in external mode (`app.ts:72-76`). `scopes_supported` is hard-coded `['mcp']` (`apps/mcp/src/app.ts:77`). | Claude Code asks for the scopes in the metadata. `mcp` is unknown at OL Auth and is dropped, which leaves nothing useful, so OL Auth refuses with `access_denied` (OLA §3). | **Open**, row 10 (MU-b). `scopes_supported` is still `['mcp']` (`apps/mcp/src/app.ts:89`). |
| G6 | `403` with `WWW-Authenticate: Bearer error="insufficient_scope", scope="…"` for a token that lacks a scope (OLA §12 step 4). | Any refusal is `401 invalid_token` (`auth/middleware.ts:105-109`). If the API answered 403, the MCP app would treat it as an unexpected error and fail with a 500 (`apps/mcp/src/app.ts:103-104`). | Once G3 exists, a client would get 401 for a missing scope, re-authorize, receive the same scopes, and loop. | **Open in part**, row 10 (MU-b). Since #68 the MCP app passes an API 403 through (`apps/mcp/src/app.ts:121-125`), without `WWW-Authenticate` or `resource_metadata`, and the API never answers `insufficient_scope`. |
| G7 | **The sign-in request.** OL Auth issues a refresh token only when `offline_access` is asked for (OLA §4 step 3). It needs `resource=` to pick an audience whenever the scopes are not unique to one resource (OLA §3). The redirect carries `iss`, which the client must check (OLA §1, RFC 9207). | Scope is hard-coded `openid email profile` (`packages/server/src/app.ts:101-103`). No `resource` is sent (`packages/sdk/src/oidc.ts:94-110`, `:191-200`). `iss` is not checked (`oidc.ts:181-189`). | No refresh token: the session dies after 15 minutes and has to make a full redirect round trip. No Philo scope in the token. No control over `aud`. | **Closed** by #61 (ID-U3): `PHILO_OIDC_SCOPE`, `PHILO_OIDC_RESOURCE`, and the `iss` check. |
| G8 | **Refresh rotation with reuse detection.** A refresh token used twice revokes the **whole grant**. "Never refresh from two places at the same time" (OLA §7). | `TokenSession` serialises refreshes within one page (`oidc.ts:314-319`). The refresh token lives in `localStorage` (`apps/web/src/auth.ts:43-59`), shared by every tab. Two tabs that wake together both present it. The built-in IdP forgives that and keeps the winner (ADR-0005, "Rotating refresh tokens"). | With OL Auth, two open tabs that refresh together sign the person out everywhere. | **Closed** by #69 (ID-U6): one refresh across tabs under a Web Lock. |
| G9 | **Sign-out** is RP-initiated logout at `end_session_endpoint` with `id_token_hint`, `post_logout_redirect_uri` and `state`. It ends single sign-on. The app revokes its own refresh token too (OLA §8). | The PWA revokes the refresh token and forgets it locally (`oidc.ts:297-307`, `apps/web/src/auth.ts:135-137`). It never visits `end_session_endpoint`. The ID token is kept in memory (`oidc.ts:24-31`) but nothing uses it. | "Sign out" leaves the OL Auth session alive. The next "Sign in" is silent because the client is first-party (OLA §4), so signing out appears to do nothing. | **Closed** by #72 (ID-U7): RP-initiated logout when discovery names `end_session_endpoint`. |
| G10 | **The chrome's second token**: `scope=auth:apps auth:account`, `resource={issuer}/api`, first request without `prompt=none`, in a hidden frame (OLA §9; Handbook `session.ts:84-98`, `:237-241`). | Nothing. `createAuthorizationRequest` cannot carry `resource` or `prompt` (`oidc.ts:75-110`). | The chrome spec (`oberon/docs/chrome.md`, written in parallel) owns the plumbing. This spec supplies its prerequisite: `resource` (and `prompt`) on the SDK's authorization request, in ID-U3 (#61). | **Closed upstream** by #61 (`resource`, `prompt`) and #70 (the extra token in a hidden frame). The chrome itself waits on rows 17 and 18. |
| G11 | ID-token checks (OLA §4): RS256 signature, `iss`, `aud`, `exp`, `nonce`. | Only `nonce` is checked. The signature is skipped on purpose (`oidc.ts:9-12`, `:203-205`). OIDC Core §3.1.3.7 allows that for a token received straight from the token endpoint over TLS. The API never accepts an ID token: OL Auth's ID-token `aud` is the client id and it has no `client_id` claim, so it fails both `external-idp.ts:79` (with an audience set) and `:95-96`. | None that blocks, but it is a **departure from OLA §4**, which lists signature, `iss`, `aud` and `exp` as required. Philo never trusts an ID-token claim, and the `iss` check of G7 covers the mix-up case. Recorded here on purpose. | Unchanged; the departure stands. |
| G12 | **Protected-resource metadata for the API** itself (OLA §12 step 3). | Mounted only for the built-in IdP (`app.ts:203`). The API's 401 has no `resource_metadata` (`middleware.ts:107`). | Not needed: no client discovers Philo's API. The PWA reads `/api/v1/auth/config`, and agents use `/mcp`. Leave it alone. | Unchanged; not needed. |
| G13 | **Who acted.** The timeline names the credential: `oauth:<client_id>` (`middleware.ts:76-79`). | A DCR client's id is a UUID, and a new one is issued after every clean-up. The web shows every `oauth:` actor as "Connected app" (`apps/web/src/format.ts:78`). | Cosmetic. The UUID stays in the event for forensics. No change proposed. | Unchanged; cosmetic. |
| G14 | **Built-in credentials after the switch.** | API keys are resolved first and keep working (`middleware.ts:63-64`). Built-in OAuth access tokens are still resolved in external mode (`middleware.ts:66-71`) until they expire, for up to 1 h (`oauth/tokens.ts:42`). They cannot be refreshed, because `/oauth` is not mounted. | Expected and harmless. The runbook in §4 deletes them anyway. | Unchanged. |

Single account, still true at `ae2f9c5`: when no account is bound to the subject and none is left unbound, the code
refuses every person after the first (`external-idp.ts:244-249`, the "second person" in the doc comment at `:227-229`).
Other parts assume one account too, for example the VAPID contact, which falls back to the earliest account
(`push/service.ts:104`). ADR-0012 replaces this with several users (§4.5); row 10 brings it to external mode.

## 2. Generic upstream changes (`up/` PRs)

Each change is written in vendor-neutral terms and needs no Oberon name. Every one is off by default, so existing
deployments do not change. Numbers are `philo-crm/philo` PRs.

### 2.1 Landing order for all three fork specs

This is the one landing order for this spec, `oberon/docs/chrome.md` and `oberon/docs/notifications.md`; the other two
link here. Each row names its prefix: **ID** (this spec), **CH** (chrome), **NT** (notifications), **MU** (several
users, ADR-0012).

| # | Branch | PR | State | For | Needs | ADR |
|---|---|---|---|---|---|---|
| 1 | `up/fork-safe-ci` | #60 → #73 | merged (as #73) | CI on fork PRs, Bugbot skipped without its secrets | — | No |
| 2 | `up/oidc-sign-in-request` (ID-U3) | #61 | merged | G7; owns the SDK's `resource` and `prompt` (G10, CH-UP-2) | — | No |
| 3 | `up/oidc-userinfo-email` (ID-U2) | #62 | merged | G1 | — | No |
| 4 | `up/change-event-actor` (NT-U1) | #63 | merged | the agent rows of notifications §5 | — | No (`DESIGN.md`) |
| 5 | `up/boot-change-feed` (NT-U2) | #64 | merged | the notifications module | — | No |
| 6 | `up/oidc-audiences` (ID-U1) | #65 | merged | G4 | — | No |
| 7 | `up/multi-user-adr` | #66 | merged | ADR-0012, several users with roles | — | **ADR-0012** |
| 8 | `up/roles-authz` (MU-a) | #68 | merged | a role on every account and a guard on every route | 7 | Implements 0012 |
| 9 | `up/pwa-csp` (CH-UP-1) | #67, #76 | merged | a CSP for the PWA shell, with `PHILO_WEB_CONNECT_ORIGINS` | — | No |
| 10 | `up/oidc-multi-user` (MU-b) | #77 | merged (v0.7.0) | G3, G5, G6: roles from scopes, one account per subject | 2, 3, 8 | Implements 0012 |
| 11 | `up/oidc-any-agent-client` (ID-U5) | #79 | open; landed early in the fork (fork PR #17) | G2 | 6, 10 | Implements 0012 |
| 12 | `up/people-management` (MU-c) | #80 | open; landed early in the fork (fork PR #19) | people on the built-in IdP, API and SDK | 8 | Implements 0012 |
| 13 | `up/pwa-people` (MU-d) | — | planned | People and account screens in the PWA | 12 | Implements 0012 |
| 14 | `up/pwa-refresh-lock` (ID-U6) | #69 | merged | G8 | — | No |
| 15 | `up/pwa-rp-logout` (ID-U7) | #72 | merged | G9 | — | No |
| 16 | CH-UP-2, extra token in a hidden frame | #70 | merged | the chrome's tokens | 2, 9 | No |
| 17 | CH-UP-3, host script and top-bar slot (`up/web-host-script`) | #78 | merged (v0.7.0) | the chrome | 16 | Implements **ADR-0013** (#71, merged) |
| 18 | CH-UP-4, `PHILO_WEB_ASSET_ORIGINS` (with row 17) | #78 | merged (v0.7.0) | the chrome's assets (origin plus optional path prefix) | 9, 17 | No |
| (19) | `up/oidc-bind-subject` (ID-U8) | — | only if upstream asks | §4 fallback | — | No |

Rows 1–7, 9, 14 and 15 do not depend on each other. ADR-0012 is the several-users decision, and it already covers
admission by audience and scope and the wildcard for self-registered agent clients, so no later PR edits it. ADR-0013 is
the chrome's host script. No PR edits an accepted ADR's decision text: wording that changes goes in `DESIGN.md` or
`DEPLOYMENT.md` (upstream's `docs/adr/README.md`).

Rows 8, 10, 12 and 13 implement ADR-0012. Their scope is in the ADR; this spec describes only what the fork depends on
(MU-b below).

### ID-U1 `up/oidc-audiences` (#65): accept a list of audiences

- **Env:** `PHILO_OIDC_AUDIENCE` becomes a comma-separated list. One value works as it does today.
- **Behaviour:** a token is accepted when its `aud` names **at least one** listed value. This is what
  `jose`'s `jwtVerify({ audience: string[] })` does. Empty items are dropped, and any non-empty trimmed
  item is accepted (`config.ts:157-164`); a value that lists no item is a startup error.
- **Why it is generic:** an IdP that gives the API and the MCP endpoint separate identifiers (RFC 8707 and
  the MCP authorization spec) mints a token for whichever one was asked for. The MCP app forwards its
  token to the API (ADR-0006), so the API must accept both.
- **Not done, and why:** OLA §13 item 3 says a server checks that `aud` contains its own address and nothing
  else, and Handbook's MCP endpoint accepts only a token for `/mcp`. Philo departs from both on purpose. Its
  MCP app does not see the claims, because it forwards the token and the API decides (ADR-0006), so the API
  has to accept both identifiers. OLA §3 allows this ("a token asked for either is accepted by both" for
  one resource with two addresses), and both identifiers lead to the same user, with the same role, on the
  same server.
- **Tests** (`external-idp.test.ts`, `config.test.ts`): parsing a list; a token for the first value,
  another for the second, both accepted; a token for neither refused; one value behaves as before.
- **Docs:** the `PHILO_OIDC_AUDIENCE` row in `DEPLOYMENT.md`.

### ID-U2 `up/oidc-userinfo-email` (#62): bind and provision from userinfo

- **Env:** none. It switches on by itself when a token lacks a verified email and discovery names a
  `userinfo_endpoint`.
- **Behaviour:** in `findOrProvisionUser`, and only on the **unbound** path (the subject is not yet bound
  to an account), when the access token has no `email_verified: true` email:
  1. Call `GET {userinfo_endpoint}` with the access token. The endpoint comes from the discovery document
     that is already fetched for the JWKS (`external-idp.ts:27-33`); cache it with the key set.
  2. Require a 200 response whose `sub` equals the token's `sub` (OIDC Core §5.3.2). Any other answer is
     a refusal.
  3. Use that response's `email`, `email_verified` and `name` in place of the token's.

  A bound subject never triggers the call, so it costs one request per account, once. If userinfo cannot
  be reached, the error propagates as JWKS failures already do (`external-idp.ts:66-67`, `:82-83`), not as
  a 401. The token's own email still wins when it is present and verified, so providers that put the
  email in the access token behave as before.
- **Why it is generic:** RFC 9068 access tokens usually carry no profile claims. Several common providers
  keep the email in the ID token and userinfo only.
- **Scope:** the PWA's sign-in scope must include `email`. That is the default today, and ID-U3 keeps it.
- **Tests:** a token without email plus userinfo with a verified email binds the old account, or
  provisions on an empty instance. An unverified email from userinfo is refused. A userinfo `sub` that
  differs from the token's is refused. A 401 from userinfo is refused. A network error propagates (as a
  5xx, not a 401). A bound subject makes no userinfo call (assert on a fetch spy). A token that carries its
  own verified email makes no call.
- **ADR:** none is contested, and ADR-0006's text is left as accepted. The PR changes `DEPLOYMENT.md`,
  step 2 of "External identity provider", which demanded the email in the access token. ADR-0012 already
  names userinfo as a source of the verified email.

### ID-U3 `up/oidc-sign-in-request` (#61): scope, resource and `iss` on the PWA's request

- **Env:**
  - `PHILO_OIDC_SCOPE`: the PWA's requested scope. Default `openid email profile`, today's value. Must
    contain `openid`, or it is a startup error.
  - `PHILO_OIDC_RESOURCE`: zero or more comma-separated resource indicators (RFC 8707). Default empty.
- **API shape:** `GET /api/v1/auth/config` gains an optional `resource: string[]`
  (`packages/server/src/app.ts:101-106`, `packages/sdk/src/types.ts:215-221`). The SDK change ships in the
  same PR, as the repo rule requires.
- **SDK:**
  - `createAuthorizationRequest` takes optional `resource?: readonly string[]` and `prompt?: string`, and
    sends one `resource` parameter per value. `prompt` is not used by the PWA's own sign-in; it exists for
    the chrome's second token (G10). **This PR owns both options.** CH-UP-2 builds on them and does not
    redefine them.
  - `PendingAuthorization` keeps `resource` and `issuer`.
  - `exchangeCode` sends the same `resource` values to the token endpoint. The redirect's `iss` must equal
    `metadata.issuer` (RFC 9207), or the exchange fails with `issuer_mismatch`. An absent `iss` is refused
    when discovery advertises `authorization_response_iss_parameter_supported`, as OL Auth does (OLA §1,
    RFC 9207 §2.4), and accepted otherwise.
- **PWA:** `beginSignIn` passes `auth.config.resource` (`apps/web/src/auth.ts:90-96`).
- **Tests:** SDK unit tests for the URL (repeated `resource`, `prompt`), for the token request body, and
  for `iss` (match, mismatch, absent with and without the metadata flag). A server test that config carries the env values. A `config.ts`
  test that a scope without `openid` is refused.

### MU-b `up/oidc-multi-user`: roles from scopes, one account per subject

This replaces the earlier `up/oidc-required-scope` plan. ADR-0012 decides the behaviour; this is what the fork relies on.

- **Env:** `PHILO_OIDC_USER_SCOPE` and `PHILO_OIDC_ADMIN_SCOPE`, both or neither (a startup error otherwise).
  `PHILO_OIDC_AGENT_SCOPE`, what the MCP metadata advertises; default the user scope plus `offline_access`.
- **Admission:** a token that verifies but holds neither scope is refused with **403** `insufficient_scope` and
  `WWW-Authenticate: Bearer realm="philo", error="insufficient_scope", scope="<user scope>"`, before any bind or
  provision. The admin scope makes the token an admin; the user scope alone, a user. Read from `scp` or `scope`.
- **Accounts:** one per `iss`+`sub`. An unbound subject first binds an unbound account with the same verified email
  (ID-U2), otherwise it gets a new account. A refused token never changes account state.
- **The stored role is a cache** (ADR-0012, "Roles"). §4, §4.4 and the rehearsal check "binds `id=1`, which stays an
  admin" rely on all four rules:
  - (a) **any admitted token confirms** the account (refreshes `role_confirmed_at`), and a token with the admin scope
    sets `admin`;
  - (b) **only a token issued to `PHILO_OIDC_CLIENT_ID` demotes** (user scope without admin); an agent's token never
    does;
  - (c) no token sets the role to null;
  - (d) the 30-day has-access check applies only to consumers **without** a fresh token (API keys, push, the admin
    fallback for new-lead email). An admitted token on a lapsed account confirms it; it is not refused. Today the bind
    path ends in `access(unbound ?? boundTo(db))` (`external-idp.ts:268`); if MU-b only switched that to
    `rolesFromIdp`, a lapsed `id=1` would be bound by the UPDATE and then refused, so the operator's first sign-in would
    401 after changing state, against the rule above.
- **Tests** the fork relies on: a lapsed bound account plus an admitted PWA token → 200 and `role_confirmed_at`
  refreshed; the same on the unbound path (bind by email, then 200); an agent token with only the user scope on an
  admin → the role stays admin; a PWA token with only the user scope on an admin → user.
- **MCP:** a 403 from the API is passed through with its header plus `resource_metadata`, not a 500 (G6).
  `scopes_supported` comes from `agentScope` in `GET /api/v1/auth/config` (G5).
- **PWA:** maps a 403 `insufficient_scope` to a "you have no access to Philo" screen instead of *Connection problem*
  (`apps/web/src/auth.ts:145`, `App.tsx:52-53`).
- **Without the two scopes set,** an external IdP behaves as today: one account, every other subject refused.
- **Boot fails** on `PHILO_OIDC_USER_SCOPE` without `PHILO_OIDC_ADMIN_SCOPE`, and the other way round. That failure is
  also how to tell an image that contains MU-b from one that does not (§3).

### ID-U5 `up/oidc-any-agent-client`: admit self-registered agent clients

- **Env:** `PHILO_OIDC_AGENT_CLIENT_IDS=*`.
- **Behaviour:** any `client_id`/`azp` is admitted as an agent (actor `oauth:<client_id>`). The PWA's
  client id is still the person (`user:<id>`).
- **Startup guard:** `*` is allowed only when `PHILO_OIDC_AUDIENCE` **and** both role scopes (MU-b) are
  set; otherwise it is a startup error. The audience proves the IdP minted the token for this
  CRM. The scope proves the IdP's policy let this person in. Together they replace the allow-list's job
  from ADR-0006: "a valid signature alone grants nothing". A token that names no client is still refused.
- **Why it is generic:** any IdP with RFC 7591 registration, which is how every MCP client connects,
  issues unpredictable client ids. Dynamic registration is how Claude connectors, Claude Code and Cursor
  connect.
- **Tests:** `*` with both settings admits an unknown client as `oauth:<id>`. `*` without the audience,
  or without the scope, fails at startup. `*` mixed with ids is a startup error, which keeps one meaning.
  The listed-ids behaviour is unchanged.
- **ADR:** ADR-0012 already decides the rule. This PR only implements it and does not edit the ADR.

### ID-U6 `up/pwa-refresh-lock`: one refresh across tabs

- **Env:** none.
- **Behaviour:** `TokenSession` takes an optional `lock(name, fn)`. The PWA supplies one built on the Web
  Locks API (`navigator.locks.request`) and falls back to no lock where the API is missing. Inside the
  lock, the session reloads the refresh token from the store first. If another tab already rotated it, the
  session uses the new token, or skips the refresh when it already holds a fresh access token.
- **Why it is generic:** OAuth 2.1 recommends revoking the whole token family on reuse, and providers that
  do so sign every tab out when two tabs refresh at the same moment.
- **Tests:** two `TokenSession`s sharing one store and a fake lock make exactly one token-endpoint call.
  The second session picks up the rotated token. Without `lock`, behaviour is unchanged.

### ID-U7 `up/pwa-rp-logout`: end the provider's session on sign-out

- **Env:** none. The change applies only when discovery names an `end_session_endpoint`, so the built-in
  IdP, which names none, behaves as before.
- **Behaviour:** `signOut` revokes the refresh token as it does today, then sends the browser to
  `end_session_endpoint`. The request carries `id_token_hint` (the last ID token, which a refresh renews),
  `post_logout_redirect_uri={origin}/` and a `state` that the landing page checks and drops. With no ID
  token in hand, it sends `client_id` and no hint; the provider then asks the person to confirm.
- **Decided for the fork:** Philo's sign-out ends the OL Auth session too. The chrome's *Sign out* calls Philo's
  `signOut`, so both menus do the same thing (this closes `chrome.md` §7 question 3).
- **SDK:** `TokenSession` exposes the current `idToken`. A new `endSessionUrl({ metadata, idToken,
  postLogoutRedirectUri, state, clientId })` builds the URL. `signOut` must read `idToken` **before**
  `TokenSession.signOut()` calls `clear()` (`oidc.ts:298-300`).
- **Tests:** the URL is right with and without a hint. There is no navigation when the endpoint is absent.
  Revocation still happens first.
- **Docs:** `DEPLOYMENT.md`, step 1 of "External identity provider": register `<PHILO_APP_URL>/` as the
  post-logout address.

### (ID-U8) `up/oidc-bind-subject`: an explicit bind for the migration

Optional, and not needed by the fork (§4.2 uses a reviewed SQL statement). Propose it upstream only if an
upstream reviewer prefers an env to SQL:

- `PHILO_OIDC_BIND_SUBJECT=<sub>`. At boot, if exactly one account exists and it is unbound, it is bound to
  `iss`+`sub` and the binding is logged. If that account is already bound to this subject, nothing
  happens. If it is bound to another subject, or more than one account exists, it is a startup error. It
  is safe to leave set.

## 3. Oberon-only wiring (`ol/`)

None of this is code. The external-IdP mode is configured entirely by env, so the fork's identity layer
is configuration plus this runbook. **This block is the single source** for the identity env. `oberon/DEPLOY.md` §3.3
copies it and must match it; `oberon/CUTOVER.md` §5 carries the release-1 subset below.

It is written as a `docker --env-file` file, which takes values literally: no quotes, and no comment after a value (only whole-line `#` comments).

```sh
PHILO_PUBLIC_BASE_URL=https://philo.oberonlogistics.com
PHILO_TRUSTED_PROXY=true
PHILO_OIDC_ISSUER=https://auth.oberonlogistics.com
PHILO_OIDC_CLIENT_ID=philo
# ID-U1
PHILO_OIDC_AUDIENCE=https://philo.oberonlogistics.com/api,https://philo.oberonlogistics.com/mcp
# ID-U3
PHILO_OIDC_SCOPE=openid email profile offline_access philo:user philo:admin
# ID-U3
PHILO_OIDC_RESOURCE=https://philo.oberonlogistics.com/api
# MU-b
PHILO_OIDC_USER_SCOPE=philo:user
# MU-b
PHILO_OIDC_ADMIN_SCOPE=philo:admin
# MU-b
PHILO_OIDC_AGENT_SCOPE=philo:user philo:admin offline_access
# ID-U5
PHILO_OIDC_AGENT_CLIENT_IDS=*
```

**Which image reads which line.** The full block needs an image that contains rows 10 (MU-b) and 11 (ID-U5). Cut
over with the full block only on such an image, and check first that it boots and that boot **fails** when
`PHILO_OIDC_USER_SCOPE` is set without `PHILO_OIDC_ADMIN_SCOPE`. On an older image these variables are silently
ignored: unknown env names are not read, and `PHILO_OIDC_AGENT_CLIENT_IDS=*` is taken as the literal client id `*`,
which admits no agent (`config.ts:165-168`, `external-idp.ts:122`). Startup succeeds, there is no scope check, and the
role analysis of §4 does not hold.

**Release 1** ([`oberon/CUTOVER.md`](../CUTOVER.md), decided 2026-11-26) runs on `ol-v0.7.0-1`. That
image contains row 10 (philo-crm/philo#77) but not row 11, and release 1 leaves row 10's variables unset, so it
behaves as an image without row 10 does. It sets the issuer, client id, audience, scope and resource lines above and **none** of
`PHILO_OIDC_USER_SCOPE`, `PHILO_OIDC_ADMIN_SCOPE`, `PHILO_OIDC_AGENT_SCOPE` or `PHILO_OIDC_AGENT_CLIENT_IDS`. So:

- only the one operator account (`id=1`) binds, by verified email (§4.1); every other OL person is refused;
- only tokens from the `philo` client are admitted, so agents use **API keys** until the release with row 11;
- `scopes_supported` stays `['mcp']`, so an agent that tries OAuth against `/mcp` fails at OL Auth.

The rest of the block arrives as an env-and-image upgrade (`oberon/DEPLOY.md` §7) once row 11 has merged too
(row 10 is in v0.7.0), and with the role-confirmation step of §4.

- The PWA asks for both role scopes. OL Auth leaves out a scope the person's roles do not grant and refuses only
  when nothing useful is left (OLA §3), so a user's token carries `philo:user` alone, which ADR-0012 reads as a
  user. The same holds for agents: `PHILO_OIDC_AGENT_SCOPE` lists `philo:admin` (not the default) so that an
  admin's agent can act as an admin, while a user's agent gets `philo:user`.
- `PHILO_APP_URL` and `PHILO_MCP_URL` stay unset. They default to the base URL and `<base>/mcp`, which
  are the production addresses.
- The PWA's redirect URI is built in the browser as `window.location.origin + /auth/callback`
  (`apps/web/src/auth.ts:28`, `:105`), not from `PHILO_APP_URL`. In external mode, `PHILO_APP_URL` only
  places links in email and notifications. The registered redirect is therefore
  `https://philo.oberonlogistics.com/auth/callback`, which matches `FIRST_PARTY_CALLBACK_PATH`
  (`oauth/first-party.ts:13`).
- The chrome's second token (`openid auth:apps`, `resource=https://auth.oberonlogistics.com/api`; the
  extra-token helper adds `openid` itself, `apps/web/src/extra-token.ts:180-183`) and the bell's Notify token are wired
  by the chrome and notifications specs. This spec only registers their scopes and audiences on the client (§5).
  ADR-0013's `PHILO_WEB_HOST_TOKEN_RESOURCES` (row 17) must list `https://auth.oberonlogistics.com/api` and Notify's
  resource, and **must not** list either Philo identifier: Philo's own audience there is a startup error.
- `oberon/DEPLOY.md` §3.3 copies the block above (see the top of this section), and `oberon/CUTOVER.md` is the
  release-1 runbook built from §4.

## 4. Moving production's identity

Today production runs the stock image with the built-in IdP. All data belongs to user `id=1` (the
account created at first-boot setup). API keys, push subscriptions and timeline actors `user:1` point at
that id. Nothing else references the built-in IdP. The move keeps the same row, adds
`users.external_subject = "https://auth.oberonlogistics.com <sub>"`, and loses nothing. MU-a's migration makes
`id=1` an admin.

**Which release this holds for.** On release 1 (§3, with row 10's variables unset), roles are not read from scopes: boot's
`accessPolicyOf` gives `rolesFromIdp: false` (the boot line ends `, one account`), so `id=1` stays the admin the migration made it whatever its token says, and the 30-day
rule does not apply (`access.ts:13-25`). The role analysis below, and in §4.4, needs an image that contains rows 10
and 11. From that release on, `id=1`'s role is whatever the operator's next PWA token says, so **the operator must
hold the Philo admins role (§5) before the first sign-in on that release**, or `id=1` becomes a user. `CUTOVER.md`
asks for the role at release 1 already, so nothing changes at the upgrade.

### 4.1 Primary path: bind by verified email (needs ID-U2)

With ID-U2, the PWA's first OL Auth sign-in finds no bound subject and gets the person's verified email from
OL Auth's userinfo. It binds `id=1` when that email equals `users.email` after normalisation
(`credentials.ts`). The bind happens once and is keyed by `sub` afterwards (`external-idp.ts:239-242`, `:258-268`).
This works only when:

- the OL Auth account's email is **verified** (`email_verified: true`), not merely typed in by an
  administrator (OLA §5.1); and
- it equals the address of Philo's account. Check before the cutover: Philo **Settings → Account** against
  the OL Auth portal's profile.

If either condition fails, the subject does not bind `id=1`. On release 1 the sign-in is then refused, and
`CUTOVER.md` §7 step 8 rolls back. With the role scopes set (row 10), Philo instead **provisions a new, empty
account** for the operator (ADR-0012), and `id=1` stays unbound. Settle the emails, or bind by SQL
(4.2), **before** the first sign-in. If an empty account was created by mistake, stop the container and fix it by
hand before anyone uses it.

**The first sign-in must come from the PWA,** not from an agent. An agent's DCR token asks only for the agent
scope, with no `openid`, so userinfo gives it no email and it cannot bind `id=1`. Sign in to the PWA once after
cutover, then reconnect agents. (On release 1 agents cannot sign in through OL Auth at all; they keep using API keys.)

### 4.2 Fallback when the emails differ: an explicit bind

Pick one of these, before the first sign-in:

- **Change one email to match.** Either change Philo's account email in Settings while still on the
  built-in IdP, or verify the matching address at OL Auth. This needs no tooling. **Recommended.**
- **Bind by SQL**, with the container stopped and a backup taken. `<sub>` is the person's OL Auth id (the
  console's user page, or `sub` from any of their tokens):

  ```sql
  UPDATE users SET external_subject = 'https://auth.oberonlogistics.com <sub>',
                   role_confirmed_at = CAST(unixepoch('subsec') * 1000 AS integer)
   WHERE id = 1 AND external_subject IS NULL;
  -- expect: 1 row changed
  ```

  The value is the issuer and the subject separated by one space, exactly as `external-idp.ts:128`
  builds it. The same statement confirms the role (§4.4), in milliseconds: a value in seconds reads as January 1970
  and leaves the account lapsed with no error.
- `PHILO_OIDC_BIND_SUBJECT` (ID-U8) does the same as the SQL, if upstream takes it.

### 4.3 Rehearsal

**Release 1 rehearses per [`oberon/CUTOVER.md`](../CUTOVER.md) §6 instead of this section.** There is no `philo-dev` and
no OL Auth sign-in: the bind is checked live in the window (CUTOVER §7 step 8), with R1 as the fallback. Under the
maintainer's dated waiver in CUTOVER §1, the agent named there runs that rehearsal on a real copy, under its data
rules. This section applies to the later release that adds rows 10, 11 and the chrome.

**Otherwise, agents never read production or its data.** Agents rehearse on a synthetic instance only. The check
against a real copy is run by the human.

1. **Synthetic (agents).** Seed a scratch data dir with a built-in-IdP account `id=1`, a few fake leads, an API key
   and a push subscription, with an email that matches a test OL Auth person. Run the fork image with the §3 env
   bound with `-p 127.0.0.1:24910:3000` (leave `PHILO_PORT` at the image's 3000), and with these overrides:
   - `PHILO_PUBLIC_BASE_URL=http://localhost:24910`, the address the browser reaches. The redirect is built from the
     browser's origin, so it must be `localhost:24910`, the one `philo-dev` registers, whatever the host port is.
     `oberon/DEPLOY.md` §4.3 uses the same address.
   - `PHILO_TRUSTED_PROXY` unset when nothing sits in front: otherwise rate limits key on a spoofable
     `X-Forwarded-For`. (`DEPLOY.md` §4.3 keeps it on the loopback-only copy, to check the production boot line.)
   - Use a **separate rehearsal client** at OL Auth, `philo-dev` (§5):
   public, redirect `http://localhost:24910/auth/callback`, so production's client never lists a loopback address.
   Set `PHILO_OIDC_CLIENT_ID=philo-dev` and point `PHILO_OIDC_AUDIENCE` at the production resource identifiers, which
   works because the audience is only a name. Set `PHILO_OIDC_AGENT_CLIENT_IDS` to the rehearsal's listed ids,
   **never `*`**. On this headless host the browser reaches it with `ssh -L 24910:localhost:24910`.
   `philo-dev` is not first-party, so it shows the consent screen and cannot get the chrome's silent token: the
   rehearsal does not cover the chrome.
2. **Real copy (the human).** The human makes an online backup of production (`DEPLOYMENT.md` § Backup), restores it
   on their own machine, runs the same image bound to `127.0.0.1`, and checks that the lead count and timeline match
   the original. They throw the copy away afterwards. It holds customer data.
3. Check each of these:
   - The first PWA sign-in binds `id=1`, which stays an admin with the Philo admins role. With rows 10 and 11, also
     with `role_confirmed_at` set more than 30 days back first (MU-b rule (d)).
   - An existing API key still works against `/api/v1` and `/mcp`.
   - From rows 10 and 11 on: a second person with the Philo users role gets their own account as a user, and is refused settings with
     403 `admin_required`. A person with neither scope is refused with 403 `insufficient_scope`.
   - `claude mcp add --transport http philo-rehearsal http://localhost:24910/mcp` registers at OL Auth
     and lists tools. A loopback MCP URL would need its own identifier, so the rehearsal checks agents
     against a staging host, or skips this step and runs it right after cutover.
   - Sign-out lands on `/` and the next sign-in shows OL Auth's page.
   - Two tabs left open past the 15-minute access-token lifetime stay signed in (ID-U6).
4. **Delete `philo-dev` at OL Auth before production gets `PHILO_OIDC_AGENT_CLIENT_IDS=*`.** Deleting the client
   revokes its grants (OLA §7). Otherwise every refresh token it issued keeps minting tokens that production admits as
   an agent. This is a cutover checklist step.

### 4.4 What happens to the built-in IdP's credentials

| Credential | After cutover | Action |
|---|---|---|
| API keys (`philo_…`) | They belong to `id=1` (ADR-0007), which keeps its id. **Release 1:** they keep working; roles are on the account and the 30-day rule is off. **From rows 10 and 11:** they work while `id=1` has access, that is, its role was confirmed in the last 30 days (ADR-0012). The clock starts at MU-a's migration (at the latest, release 1's cutover), **not** at the upgrade, and release 1's tokens do not refresh it, so an upgrade more than 30 days later starts with `id=1` already lapsed: keys 401, no push, no admin fallback for new-lead email. After that, any admitted token keeps the clock fresh; an operator who works **only** through API keys (scripts, integrations) and never signs in or runs an agent loses them silently 30 days after the last token | **Checklist for the release with rows 10 and 11, inside the window, before agents reconnect:** the operator signs in to the PWA through OL Auth (confirms `id=1`, MU-b rule (d)) and checks that an existing key works. Fallback in the stopped window (human): `UPDATE users SET role_confirmed_at = CAST(unixepoch('subsec') * 1000 AS integer) WHERE id = 1;` (milliseconds; see §4.2). Afterwards, review the keys in Settings and revoke the ones nobody uses. |
| Push subscriptions | Keep working; they are keyed by `user_id`, which is unchanged | None |
| The PWA's built-in refresh token in a browser | The next refresh goes to OL Auth's token endpoint and gets `invalid_grant`; the session clears (`oidc.ts:535`) and the person signs in | None |
| Built-in OAuth access tokens (connectors) | Still resolve for at most 1 h (G14), then 401 | Optional: in the same stopped window, `DELETE FROM access_tokens; DELETE FROM refresh_tokens; DELETE FROM authorization_codes;` |
| Built-in OAuth clients (claude.ai connector, Claude Code) | Their next 401 carries metadata naming OL Auth; the client re-discovers, registers at OL Auth and asks the person to sign in | Tell users to expect one re-authentication per agent. Optionally `DELETE FROM oauth_clients WHERE client_id <> 'philo-web';` |
| Built-in password | Unused; `/oauth` is not mounted | None. The hash stays. If external mode is ever turned off, it works again. |

**Rollback:** unset `PHILO_OIDC_*` and restart. The built-in IdP returns with the same account and
password. `external_subject` stays and does no harm.

### 4.5 Decided: several users, with a user and an admin role

The maintainer chose several users (ADR-0012, option C, philo-crm/philo#66), over one operator or a shared account.
Every OL person who holds a Philo role gets an account of their own, with their own keys, push subscriptions and
`user:<id>` on the timeline. Leads stay unowned. A **user** works leads, deleting them included. An **admin** also
configures funnels and stages, email settings and templates, webhooks, and people.

With OL Auth, the role comes from the token's scopes on every request: `philo:admin` makes an admin, `philo:user`
alone a user, and neither is refused (MU-b). Who may use Philo is managed at OL Auth (§5, roles). Philo's only
override is deactivating an account.

## 5. Register Philo in OL Auth

An OL Auth administrator does this once, in the console or through the API, before the cutover. Register
the resource, the scopes, the roles, the public client and the tile. For Notify (a service account for the
bridge), see the notifications spec.

### Resource

Register a resource named Philo with both of these identifiers, and **`dynamic_clients: true`**, so that
agents (Claude Code, a Claude connector, Cursor) can connect to the MCP server. Those clients register
themselves with OL Auth and can reach only resources and scopes marked `dynamic_clients`. Without the
flag, they are refused when they ask for a token with `resource=https://philo.oberonlogistics.com/mcp`.
Setting it needs a fresh passkey sign-in, so do it in the console (**Administration**, **Resources**,
Philo) or, through the API, `PATCH /api/v1/resources/{id}` with `{"dynamic_clients": true}`.

- `https://philo.oberonlogistics.com/api`: what the PWA's token is asked for.
- `https://philo.oberonlogistics.com/mcp`: what agents ask for. It must equal `PHILO_MCP_URL`, which the
  MCP metadata names as `resource`.

Philo accepts a token whose `aud` names either identifier, at both the API and `/mcp` (ID-U1, and §2 for
why this differs from Handbook).

### Scopes

Register these scopes on that resource:

| Scope | What a person sees |
|---|---|
| `philo:user` | Use Philo, the CRM: read and work leads |
| `philo:admin` | Administer Philo: funnels, email settings, webhooks and people |

Mark both **`dynamic_clients: true`** as well (console: the scope's settings; API:
`PATCH /api/v1/scopes/{id}` with `{"dynamic_clients": true}`, also with a fresh passkey sign-in), so agents can
ask for them. Do not mark either *granted to all users*.

### Roles

| Role (suggested slug) | Holds | Give it to |
|---|---|---|
| Philo users (`philo-users`) | `philo:user` | Everyone who uses Philo, admins included |
| Philo admins (`philo-admins`) | `philo:user`, `philo:admin` | Also whoever configures Philo; at least the operator who owns `id=1` (§4) |

An admin holds both roles. The admins role carries `philo:user` too, so an admin's token is complete even from
that role alone, but the Philo users role is the list of everyone who can use Philo: Notify posts to it
(`notifications.md` §8).

### Public client

Register the public client with client id `philo`. It is a public client: authorization code with PKCE,
and first-party.

| Setting | Value |
|---|---|
| Redirect | `https://philo.oberonlogistics.com/auth/callback` |
| Post-logout | `https://philo.oberonlogistics.com/` |
| Scopes | `openid`, `profile`, `email`, `offline_access`, `philo:user`, `philo:admin`, `notify:read`, `auth:apps`, `auth:account` |
| Audiences | `https://philo.oberonlogistics.com/api`, `https://philo.oberonlogistics.com/mcp`, Notify's resource identifier, and `https://auth.oberonlogistics.com/api` (the issuer's `/api`, OL Auth's API) |
| First-party | Yes. The shared chrome's token is asked for in a hidden frame; OL Auth answers without a page only for a first-party client. A first-party client also skips the consent screen at sign-in. |

`email` is what lets the first sign-in bind the existing account (§4.1, ID-U2). `offline_access` gives the
PWA a refresh token (OLA §4 step 3). Without it, the PWA has to redirect every 15 minutes.

`auth:apps` and `auth:account`, with the audience `https://auth.oberonlogistics.com/api`, are for the
shared chrome. Since common v2.4.0 Philo asks for `auth:apps` only (the account menu is drawn from Philo's own record
of the person); `auth:account` stays on the client until the chrome's `GET /me` fallback is removed, so a rolled-back
host script still works. Philo asks for them in a token of their own, never in the sign-in token, and the first time
without `prompt=none` (OLA §9; see the chrome spec). `notify:read`, with Notify's audience, is for the
bell (see the notifications spec). If any of these is missing, Philo still works, but the chrome degrades
as Handbook's does.

The `/mcp` audience is listed so that an operator can test `/mcp` with the PWA's client. Agents do not
use this client; they register their own.

For the rehearsal (§4.3), register a second public client `philo-dev` with redirect
`http://localhost:24910/auth/callback`, post-logout `http://localhost:24910/`, and the same scopes and
audiences, not first-party. **Delete it before production sets `PHILO_OIDC_AGENT_CLIENT_IDS=*`** (§4.3 step 4).

### Tile

Show a tile in the selector for this client. Set the tile's required scope `philo:user`, which both roles
hold. Its launch URL is `https://philo.oberonlogistics.com/`. The chrome's assets are served cross-origin only to the launch
origin (OLA §9), so it must be the origin the PWA runs on. A tile without an icon is allowed.

### Notify service account

See the notifications spec.

### What Philo then needs

The env block in §3. `PHILO_OIDC_CLIENT_ID=philo`. There is no client secret, because the client is
public.

## Open questions

1. **The operator's emails**: do Philo's account email and the operator's verified OL Auth email match?
   If not, which fallback in §4.2: change an email (recommended) or SQL? It must be settled before the first
   sign-in, because with row 10, a mismatch provisions a new empty account (§4.1); on release 1 it is refused.
2. **The agent scope** (§3): `philo:user philo:admin offline_access` lets an admin's agent act as an admin.
   The default, `philo:user offline_access`, would keep every agent a user. This spec proposes the first.
3. **Upstream appetite for the wildcard** (ID-U5). ADR-0012 decides it, but if upstream declines the PR, the
   fork would carry it as an `ol/` patch to `external-idp.ts` and `config.ts`, recorded in `oberon/AGENTS.md`'s
   table of edited files.
4. **Agents at cutover**: OL Auth's guide says a real Claude Code, Claude connector and Cursor have not
   been run against it (OLA, "What was not run"). The first real agent connection should be checked right
   after cutover.

## Verified, not assumed

Checked against `ae2f9c5` (sync #12), 2026-11-26. Since then, v0.7.0 (fork sync #16) merged rows 10, 17 and 18
(#77, #78): the bullets below that say "row 10 changes that" describe release 1, which leaves row 10's variables unset.
Line numbers in `external-idp.ts`, `config.ts` and `access.ts` moved with #77; cite by function name when you update them.

- OL Auth access tokens carry no email (OLA §5.2, table, "There are no roles, no profile and no email"). Philo now
  gets the email from userinfo on the unbound path only, and only when the token has no verified email; `sub` must
  match (`external-idp.ts:138-175`, `:253`).
- Admission is still limited to the PWA's client plus a static list, and `*` is a literal id
  (`external-idp.ts:120-122`, `config.ts:165-168`). Row 11 changes that.
- No scope check exists in external mode; roles stay on the account (`access.ts:13-25`, `external-idp.ts:201-203`).
  Row 10 changes that.
- The account is still single in external mode: a second person is refused once nothing is left unbound
  (`external-idp.ts:244-249`). ADR-0012 and row 10 change that.
- `role_confirmed_at` is stored in milliseconds, and migration 0013 sets it for every existing row
  (`schema.ts`, `drizzle/0013_user_roles.sql:7`).
- `PHILO_OIDC_AUDIENCE` is a comma list (`config.ts:157-164`); the issuer is used as written in the bound subject
  (`external-idp.ts:128`).
- The PWA's callback path is `/auth/callback` at the browser's origin (`apps/web/src/auth.ts`).
- The MCP metadata still advertises `scopes_supported: ['mcp']` (`apps/mcp/src/app.ts:89`).
- Upstream PRs #60–#76 in §2.1 are this fork's own (checked 2026-11-26). Before them, nothing overlapped; the
  nearest was the merged #36 (the headless server and SDK clients).
