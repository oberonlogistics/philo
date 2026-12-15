# Cutover runbook: production onto the fork, release 1

The steps for switching `https://philo.oberonlogistics.com` from the stock upstream image to the fork's
`ol-v0.7.0-1`. It is written for an agent running production on the maintainer's behalf, under the waiver in §1.
Read all of it before the first command. The reasons behind the steps are in [`DEPLOY.md`](DEPLOY.md); this page is
the steps.

## 0. What this release changes

| | Before | After release 1 |
|---|---|---|
| Image | `ghcr.io/philo-crm/philo:0.5.1` (stock) | `ghcr.io/oberonlogistics/philo:ol-v0.7.0-1@sha256:<digest>` |
| Sign-in | Philo's built-in IdP (password) | OL Auth, for the one existing account (`id=1`), which binds by verified email |
| Notifications | Email and web push | The same, **plus** each new lead, added lead and stage move in the OL Notify feed for the Philo users role |
| Data | The production volume | **The same volume**, migrated in place by `0013_user_roles` (adds `role`, `role_confirmed_at`, `disabled_at` to `users`) |

**Not in release 1.** These come later as ordinary upgrades (`ol-v0.7.0-2` or a later version: DEPLOY.md §7), with no
new window:

- the shared chrome (app switcher, account menu, bell in Philo's top bar). The host-script code is in this image
  (philo-crm/philo#78), but it needs the Oberon wiring and the `PHILO_WEB_HOST_*` env, a later change;
- several people signing in, with roles from OL Auth scopes. The code is in this image (#77), but release 1 leaves
  its env unset. Until then, only the account that binds can sign in, and a second OL Auth person is refused;
- MCP agents signing in through OL Auth with self-registered clients (`PHILO_OIDC_AGENT_CLIENT_IDS=*`, identity spec
  U5). Until then, agents use **API keys**. Connectors holding built-in OAuth tokens keep working **for up to an
  hour** after the cutover, because built-in access tokens still resolve in external mode
  (`packages/server/src/auth/middleware.ts:65-71`), and then get 401. Their refresh tokens stay in the database and
  work again only under R1. Release 1 doesn't run identity spec §4.4's optional token `DELETE`.

This splits DEPLOY.md's single window (D6) into this release and a later env-and-image upgrade. The maintainer asked
for it on 2026-11-26, so production moves now instead of waiting for the remaining upstream PRs.

## 1. Rules

**Maintainer waiver, 2026-11-26.** For release 1 only, the maintainer waives the rule that agents never touch
production or a copy of its data (DEPLOY.md §1 and §4.3, identity spec §4.3). The agent running this page does all of
it: the real-copy rehearsal (§6), the window (§7) and both rollbacks (§8), and it stops at every gate. The waiver also
covers three more things DEPLOY.md §1 marks HUMAN or forbids: reading Caddy's site block for Philo (§3), pushing the
one release tag after GATE 2 (§4), and handing the host's env files to Docker, including writing `today.env` and
`philo-ol.env`, without printing their values (§3, §5). The maintainer still decides each gate and does the one OL Auth
sign-in. OL Auth and Notify registration stay with the maintainer.
The waiver ends when release 1's window closes or is rolled back. Later releases go back to DEPLOY.md's HUMAN marks
unless the maintainer waives them again, with a date.

- **Gates.** Stop and ask the maintainer at each **GATE**. Don't go past one without an explicit yes.
- **Stop on any surprise.** That means an unexpected output, a check that doesn't match, a name you didn't expect, or
  a step this page doesn't cover. Stop, write down what you saw, and ask. Don't improvise on production.
- **Data rules**, for production's database and any copy of it:
  - Run only counts (`count(*)`), `max()` of timestamp columns, PRAGMAs, and schema queries (`sqlite_master`,
    `pragma_table_info`), plus the writes this page spells out.
  - Never `SELECT` lead, event, attachment or user rows, nor rows of `api_keys`, `sessions` or the token tables. No
    `SELECT *`, no `.dump`, no `.schema` piped through anything that prints rows.
  - Never paste a database error that quotes row content. Write "an error quoting row content, at step N" in the log,
    and stop.
  - Read production's container logs only through a `grep` for the lines this page names.
  - Delete the copy straight after the rehearsal (§6, last step).
- **Secrets.** Never print, paste or commit `OL_NOTIFY_CLIENT_SECRET`, the host's env files or their values. That
  covers chat, PRs, issues, the log and hosted tools.
  - Read the secret only inside a subshell, as `"$(cat "$SECRET_FILE")"`, into a file or a pipe. Never `cat` it on
    its own, never put it in a command's arguments, and never `echo` it.
  - Once a container has `philo-ol.env`, its config holds the secret. Run `docker inspect` on it only with
    `--format` on a field other than `.Config.Env`, or redirected to a mode-600 file. Never run `docker compose
    config`, or `env` / `printenv` inside it. The one exception is `docker compose -p philo-scratch -f <copy> config
    --volumes` in §6 step 8: that flag prints only the names of the file's top-level volumes, one per line.
- **One writer.** Never let two Philo processes open the production volume at once, and never run `sqlite3` writes
  while Philo runs on it.
- **Type every name.** Container and volume names come from §3's record. Before any `stop`, `rm`, `rename` or
  restore, check the name against that record.
- **Keep a log** on the host, at `~/philo-cutover-<date>/log.md`: each command, its time and its outcome, with no
  secrets and no row content. It becomes the record in §9. Everything in that directory is created under
  `umask 077`, so the directory and its subdirectories are mode 700. That is what protects the backups in it: the root
  helper containers write their files 0644.

## 2. Prerequisites (GATE 1: the maintainer confirms each)

- [ ] **OL Auth registration** is done, per [`docs/identity.md`](docs/identity.md) §5:
  - the Philo resource with `https://philo.oberonlogistics.com/api` and `/mcp`;
  - the scopes `philo:user` and `philo:admin`;
  - the roles `philo-users` and `philo-admins`, with the maintainer in both;
  - the public first-party client `philo`, with redirect `https://philo.oberonlogistics.com/auth/callback` and
    post-logout redirect `https://philo.oberonlogistics.com/`;
  - the tile.

  The rehearsal client `philo-dev` isn't needed for this release, so don't create it.
- [ ] **The maintainer's Philo account email equals their verified OL Auth email.** That match is what binds `id=1`.
  If it differs, the first sign-in is refused, and §7 step 8 rolls back to R1.
- [ ] **The Notify service account** exists, per [`docs/notifications.md`](docs/notifications.md) §12: a confidential
  client with `client_credentials`, the `notify:post` scope and audience `https://notify.oberonlogistics.com`, plus
  the post-as entry that lets it post as `philo`. The maintainer gives its client id (not a secret) and names a
  mode-600 file on the production host that holds **only the secret**, on one line. The secret never passes through
  chat. The maintainer also confirms that Notify's `NOTIFY_RESOURCE` holds exactly
  `https://notify.oberonlogistics.com` (D8; notifications spec §12).
- [ ] **Backups (DEPLOY.md D3).** Either decided, or the maintainer names where the pre-cutover backup in §7 is copied
  off the host, and with what tool.
- [ ] **Access.** A shell on the production host with Docker, and a checkout of `oberonlogistics-web` for
  `scripts/health-check.sh`.
- [ ] **The window.** A low-traffic hour, and the maintainer is available to sign in once during it (OL Auth uses
  passkeys, so an agent can't sign in).
- [ ] **The maintainer accepts that the first OL Auth sign-in is untested before the window.** The rehearsal copy has
  no registered redirect, so the bind of `id=1` (the email match, the first real OL Auth token, its audience and
  resource, userinfo) runs for the first time at §7 step 8. DEPLOY.md §6 R1 asks the rehearsal to confirm a password
  sign-in for the bound account; release 1 replaces that with a simulated bind (§6 step 5) and this code reading:
  - `external_subject` is declared at `packages/server/src/db/schema.ts:213` and read only in
    `packages/server/src/auth/external-idp.ts` (the single-account path release 1 uses is `:410-453`);
  - built-in sign-in (`auth/credentials.ts`, `oauth/routes.ts`) never reads it;
  - the bind sets only `externalSubject` and leaves `password_hash` alone (`external-idp.ts:431-432`).

  So under R1 the bound account signs in with its password as before. If the bind fails in the window, the fix is R1.

## 3. Record what runs today (read-only)

On the production host, without changing anything:

```sh
umask 077
mkdir -p ~/philo-cutover-<date>
docker ps --format '{{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}'
docker inspect <philo container> > ~/philo-cutover-<date>/inspect-before.json   # stays on the host: it holds env values
docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' <philo container> | cut -d= -f1   # env names only
docker image inspect --format '{{index .RepoDigests 0}}' "$(docker inspect --format '{{.Image}}' <philo container>)"
docker run --rm -v <data volume>:/data:ro alpine ls -la /data
docker logs <philo container> 2>&1 | grep -E '^  (identity|rate limits|note: rate limits)'   # the baseline boot lines
```

Write these to the log, with env **names** only and no values:

- the container name, the image, and its digest (the stock rollback image is `ghcr.io/philo-crm/philo:0.5.1@sha256:<that
  digest>`);
- the full launch: env names (the list includes the image's own, such as `PATH`, `NODE_ENV` and `PHILO_DATA_DIR`),
  whether they come from `-e` or an env file (and which), mounts, ports, restart policy
  (`--format '{{.HostConfig.RestartPolicy.Name}}'`), network, and whether it is a Compose project (the
  `com.docker.compose.*` labels; if so, the compose file's path and project name);
- the data volume name and the files on it: `philo.db`, `vapid-keys.json`, `oidc-signing-key.json`;
- Caddy's site block for `philo.oberonlogistics.com` and the upstream address it proxies to;
- the baseline boot lines (if the log has rotated past them, write "not in the log");
- any existing backup job.

Stop if:

- the image is anything other than stock `0.5.1`;
- there is more than one Philo container;
- the port is published on anything but loopback or a private network;
- Caddy proxies to a **container IP** rather than a loopback port or a container name: the new container gets a new
  IP, and Caddy would return 502.

Then take the baseline: run `scripts/health-check.sh` from `oberonlogistics-web` and save its output. It must pass.

### Helpers (in the working directory only)

Each command block may run in a fresh shell, so nothing set in one block survives to the next. Two files in the
working directory carry what later blocks need. Write them once, now:

```sh
umask 077
cd ~/philo-cutover-<date>
printf "D='%s'\n" "$PWD" > vars.sh    # paths and names only, never a secret
printf "STOCK_IMG='%s'\n" 'ghcr.io/philo-crm/philo:0.5.1@sha256:<the digest recorded above>' >> vars.sh
cat > wait.sh <<'EOF'
# sh wait.sh <container> [seconds, default 180]
# Waits for the container to turn healthy. Gives up early if it exits, restarts or turns unhealthy.
c=$1; t=${2:-180}
r0=$(docker inspect --format '{{.RestartCount}}' "$c" 2>/dev/null) || r0=0
end=$(( $(date +%s) + t ))
while :; do
  s=$(docker inspect --format '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}} {{.RestartCount}}' "$c" 2>/dev/null) || s='missing - 0'
  set -- $s
  case "$1 $2" in "running healthy"|exited*|dead*|restarting*|"running unhealthy"|*none) break ;; esac
  [ "$3" -gt "$r0" ] && break
  [ "$(date +%s)" -ge "$end" ] && break
  sleep 2
done
echo "$c: $s (restarts before: $r0)"
[ "$1 $2" = "running healthy" ] && [ "$3" -le "$r0" ]
EOF
```

- **`vars.sh`.** Start every later block that uses `$D`, `$STOCK_IMG`, `$IMG` or `$SECRET_FILE` with
  `. ~/philo-cutover-<date>/vars.sh`. §4 adds `IMG`, and §5 adds `SECRET_FILE`, the **path** of the secret file. No
  value from an env file and no secret ever goes into `vars.sh`.
- **The bounded wait** is `sh "$D/wait.sh" <container>`. It prints the final state and succeeds only on
  `running healthy` with no new restart. The image's `HEALTHCHECK` runs every 30 s, so `healthy` takes about 30 s;
  that is normal. Every "wait for `healthy`" on this page means this command. When it fails:
  - on `philo-imgcheck` or `philo-envcheck` (no real data): read `docker logs <container> 2>&1 | tail -40`, run
    `docker rm -f <container>`, and stop;
  - on `philo-scratch` (a copy of real data): read only `docker logs philo-scratch 2>&1 | grep -iE 'error|config'`,
    under the data rules, and stop;
  - on production: follow the step's own rule.

## 4. Cut and check the release

**GATE 2: the maintainer approves pushing the tag.**

Release 1 is **pinned to fork commit `1041266`**, the `main` this runbook was reviewed against. Later work on `main`
(people management lands with migration `0014`) belongs to release 2, so don't tag a newer commit for release 1.
From a checkout of the fork:

```sh
git fetch origin
git fetch https://github.com/philo-crm/philo.git refs/tags/v0.5.1:refs/tags/v0.5.1 --no-tags   # the fork has no v* tags
git rev-parse 'v0.5.1^{commit}'                                              # must resolve
REL1_COMMIT=10412667e8d89a611f7b5bd02d9fd4cabe05c18a
git merge-base --is-ancestor $REL1_COMMIT origin/main && echo on-main                  # on-main
git diff --name-only v0.5.1 $REL1_COMMIT -- 'packages/server/drizzle/*.sql'           # expect exactly 0013_user_roles.sql
git ls-tree --name-only $REL1_COMMIT packages/server/drizzle/ | grep -c '\.sql$'           # expect 14
git show $REL1_COMMIT:package.json | grep '"version"'                                # expect 0.7.0
git tag -a ol-v0.7.0-1 -m "ol-v0.7.0-1" $REL1_COMMIT
git push origin ol-v0.7.0-1        # this one tag only; never --tags
```

If the diff lists anything but `0013_user_roles.sql`, stop: §8's R2 covers only that migration. Never push the
fetched `v0.5.1` tag.

The **Oberon release image** workflow (`ol-release.yml`) runs on the tag. When it passes, copy the
`ghcr.io/oberonlogistics/philo:ol-v0.7.0-1@sha256:…` line from its job summary into the log. That reference, with its
digest, is the only image production may run. Never use `:latest`, `:edge` or a semver tag from this package.

On the production host, check the image without the data volume:

```sh
printf "IMG='%s'\n" 'ghcr.io/oberonlogistics/philo:ol-v0.7.0-1@sha256:<digest>' >> ~/philo-cutover-<date>/vars.sh
. ~/philo-cutover-<date>/vars.sh
docker pull "$IMG"
docker run -d --name philo-imgcheck -p 127.0.0.1:<free port>:3000 "$IMG"
sh "$D/wait.sh" philo-imgcheck                                                        # running healthy
curl -s http://127.0.0.1:<free port>/version                                          # name philo, version 0.7.0
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:<free port>/oberon/philo-host.js   # 200
curl -sI http://127.0.0.1:<free port>/ | grep -i content-security-policy              # present
docker stop philo-imgcheck && docker rm philo-imgcheck
```

## 5. Prepare and test the environment

`philo-ol.env` is **added** to today's environment: keep every variable today's launch has, especially
`PHILO_PUBLIC_BASE_URL` and `PHILO_TRUSTED_PROXY`. Write its non-secret part as `/<deploy dir>/philo-ol.env.public`:

```sh
# Identity: OL Auth, identity spec §3's release-1 subset
PHILO_OIDC_ISSUER=https://auth.oberonlogistics.com
PHILO_OIDC_CLIENT_ID=philo
PHILO_OIDC_AUDIENCE=https://philo.oberonlogistics.com/api,https://philo.oberonlogistics.com/mcp
PHILO_OIDC_SCOPE=openid email profile offline_access philo:user philo:admin
PHILO_OIDC_RESOURCE=https://philo.oberonlogistics.com/api

# Notify (notifications spec §12.3)
OL_NOTIFY_URL=https://notify.oberonlogistics.com
OL_NOTIFY_RESOURCE=https://notify.oberonlogistics.com
OL_NOTIFY_CLIENT_ID=<the service account's client id>
OL_NOTIFY_AS=philo
OL_NOTIFY_ROLE=philo-users
```

`docker --env-file` takes values literally, so don't quote them, and put no comment after a value (only whole-line
`#` comments). `OL_NOTIFY_RESOURCE` must equal the value Notify's `NOTIFY_RESOURCE` holds (§2). Then add the secret without printing it:

```sh
printf "SECRET_FILE='%s'\n" '<the path the maintainer named>' >> ~/philo-cutover-<date>/vars.sh   # the path, not the secret
. ~/philo-cutover-<date>/vars.sh
( umask 077
  { cat /<deploy dir>/philo-ol.env.public; printf 'OL_NOTIFY_CLIENT_SECRET=%s\n' "$(cat "$SECRET_FILE")"; } \
    > /<deploy dir>/philo-ol.env )
stat -c '%a %U' /<deploy dir>/philo-ol.env                       # 600 <deploy user>
grep -c '^OL_NOTIFY_CLIENT_SECRET=.' /<deploy dir>/philo-ol.env   # 1
```

**Leave unset in release 1:**

- `PHILO_OIDC_USER_SCOPE`, `PHILO_OIDC_ADMIN_SCOPE` and `PHILO_OIDC_AGENT_SCOPE`: this image reads them
  (philo-crm/philo#77), but with them unset it keeps the single-account behaviour release 1 relies on (identity spec
  §3, release 1). Setting them is the later release's change, with its own role-confirmation step.
- `PHILO_WEB_HOST_*` and `PHILO_WEB_ASSET_ORIGINS`: this image reads them too (#78), but the chrome isn't in release 1.
- `PHILO_OIDC_AGENT_CLIENT_IDS`: this release would take `*` as a literal client id, not as "any client".
- `PHILO_WEB_CONNECT_ORIGINS`: OL Auth's token endpoint is on its issuer's origin, which the CSP already allows.
- `PHILO_APP_URL` and `PHILO_MCP_URL`: their defaults come from `PHILO_PUBLIC_BASE_URL`.
- `OL_NOTIFY_ISSUER`: it defaults to `PHILO_OIDC_ISSUER`.

**Check the Notify credentials** with the same token request Philo makes (`apps/standalone/src/oberon/notify.ts`,
`TokenSource`): Basic auth, `grant_type=client_credentials`, `scope=notify:post`, `audience=` the Notify resource. The
token endpoint comes from OL Auth's discovery document:

```sh
. ~/philo-cutover-<date>/vars.sh
TOKEN_URL=$(curl -s https://auth.oberonlogistics.com/.well-known/openid-configuration |
  grep -o '"token_endpoint" *: *"[^"]*"' | cut -d'"' -f4)
echo "$TOKEN_URL"      # must be https://auth.oberonlogistics.com/…: Philo sends the secret nowhere else
( printf 'user = "%s:%s"\n' '<the service account client id>' "$(cat "$SECRET_FILE")" |
  curl -s -o /dev/null -w '%{http_code}\n' -K - \
    -d grant_type=client_credentials -d scope=notify:post \
    -d audience=https://notify.oberonlogistics.com "$TOKEN_URL" )
```

Expect `200`. `printf` is a shell builtin, so the secret never reaches a process's arguments, and `-o /dev/null`
discards the token. A `400` or `401` means the client, its secret or its grant is wrong: stop and tell the
maintainer. If the secret holds a `"` or a `\`, curl's config syntax needs them escaped: stop and ask rather than
work around it. Philo form-encodes the id and secret inside Basic auth (`notify.ts`, `formEncode`) and curl doesn't,
so the two requests are the same only when both are made of letters, digits and `-_.!~*'()`. If not, a `200` here
doesn't prove Philo's request. This proves the token only. A missing post-as entry (403 `post_as_forbidden`) or a
missing tile or role (`unknown_app`, `unknown_role`) shows up only on a real post, at §7 step 10.

**Test the file on a throwaway container** with its own empty data directory. It has no route from Caddy, and no
leads exist for it to post. It needs today's env, names and values, from §3's record:

- if today's launch uses an env file, pass that file;
- if it passes env with `-e`, rebuild it into a mode-600 file first:
  `( umask 077; docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' <philo container> > ~/philo-cutover-<date>/today.env )`.

Without `PHILO_PUBLIC_BASE_URL`, the app URL defaults to `http://localhost:3000`, and under `NODE_ENV=production` the
Notify config refuses it ("invalid PHILO_APP_URL", `notify-config.ts:97`), so the check would fail for the wrong
reason.

```sh
. ~/philo-cutover-<date>/vars.sh
docker run -d --name philo-envcheck -p 127.0.0.1:<free port>:3000 \
  --env-file <today's env file> --env-file /<deploy dir>/philo-ol.env \
  -e PHILO_DATA_DIR=/tmp/envcheck "$IMG"
sh "$D/wait.sh" philo-envcheck                   # running healthy
docker logs philo-envcheck 2>&1 | head -40
docker stop philo-envcheck && docker rm philo-envcheck
```

There is no `--rm`, so a container that exits stays readable. If the wait fails, read the error in
`docker logs philo-envcheck` (a config error names the variable, not its value), `docker rm -f philo-envcheck`, and
stop. The log must show these lines:

- `identity:        external IdP https://auth.oberonlogistics.com (operator client philo), one account`;
- the `oberon notify: posting lead events as philo to https://notify.oberonlogistics.com, for role philo-users,
  linking to https://philo.oberonlogistics.com` line, with no "half configured" error.

## 6. Rehearse on a copy

The agent does this under the §1 waiver, with the data rules in force throughout. It follows DEPLOY.md §4.3, except
for sign-in, and spells its commands out here:

- a scratch volume `philo-scratch` and a container of the same name, on loopback only, with no Caddy route;
- an online backup of production copied in (DEPLOYMENT.md § Backup, online form);
- before the first start, `email.%` settings, `push_subscriptions` and `webhooks` deleted;
- `vapid-keys.json` not copied;
- every `OL_NOTIFY_*` variable unset: the copy gets today's env plus only the identity block of
  `philo-ol.env.public`, never `philo-ol.env`;
- `PHILO_PUBLIC_BASE_URL=http://localhost:<port>`;
- no OL Auth sign-in, and no password sign-in (§2, last item).

**Set up the copy.** Create `rehearsal/` yourself first. If Docker creates a missing bind-mount directory, it is
root-owned, and you can't delete what the helper writes into it.

```sh
. ~/philo-cutover-<date>/vars.sh
umask 077
mkdir -p "$D/rehearsal"                                         # 700, owned by you
grep '^PHILO_OIDC_' /<deploy dir>/philo-ol.env.public > "$D/identity.env"
grep -c '^OL_' "$D/identity.env"                                # 0
date +%s                                                        # backup start, for step 4
docker run --rm -v <data volume>:/data -v "$D/rehearsal":/backup alpine sh -c \
  'apk add --no-cache sqlite >/dev/null && sqlite3 /data/philo.db ".backup /backup/philo-rehearsal.db"'
date +%s                                                        # backup end
docker volume create philo-scratch
test philo-scratch != '<data volume>' || exit 1                 # the guard before anything writes to a volume
docker run --rm -v philo-scratch:/data -v "$D/rehearsal":/backup alpine sh -c \
  'cp /backup/philo-rehearsal.db /data/philo.db && chown -R 1000:1000 /data'
docker run --rm -v philo-scratch:/data alpine sh -c 'apk add --no-cache sqlite >/dev/null && sqlite3 -bail /data/philo.db "
  DELETE FROM settings WHERE key LIKE '\''email.%'\'';
  DELETE FROM push_subscriptions;
  DELETE FROM webhooks;" && chown -R 1000:1000 /data'
```

**The scratch run.** Every boot below is this command, with the image and the identity file as each step says. Before
each new run, `docker stop philo-scratch && docker rm philo-scratch` if it exists. `-e` overrides the env files, so
the copy uses its own address, data path and port whatever today's env says:

```sh
. ~/philo-cutover-<date>/vars.sh
docker run -d --name philo-scratch -p 127.0.0.1:<port>:3000 -v philo-scratch:/data \
  --env-file <today's env file> [--env-file "$D/identity.env"] \
  -e PHILO_PUBLIC_BASE_URL=http://localhost:<port> -e PHILO_DATA_DIR=/data -e PHILO_PORT=3000 <image>
sh "$D/wait.sh" philo-scratch
```

Run every `sqlite3` below with the container stopped, in the alpine helper on the scratch volume. Check:

1. **Before the first boot:** `PRAGMA integrity_check` is `ok`; `SELECT count(*) FROM users` is 1;
   `SELECT count(*), max(created_at) FROM __drizzle_migrations` is `13|1792992174385`; record
   `SELECT count(*), max(created_at) FROM leads` as **L0**.
2. **Boot `"$IMG"` with `identity.env`.** The wait reports `running healthy`. The boot log
   (`docker logs philo-scratch 2>&1 | grep -E '^  (identity|rate limits|note: rate limits)'`) shows
   `identity:        external IdP https://auth.oberonlogistics.com (operator client philo), one account`, and the rate-limit line
   matches §3's baseline. Drizzle logs nothing when it migrates, so check the migration by query, after stopping:
   - `SELECT count(*), max(created_at) FROM __drizzle_migrations` is `14|1795723669355` (0013's `when` in
     `packages/server/drizzle/meta/_journal.json`);
   - `SELECT count(*) FROM pragma_table_info('users') WHERE name IN ('role','role_confirmed_at','disabled_at')` is 3;
   - `SELECT count(*) FROM users WHERE role = 'admin'` is 1;
   - `PRAGMA integrity_check` is `ok`.
3. `curl -s http://127.0.0.1:<port>/api/v1/auth/config` names issuer `https://auth.oberonlogistics.com` and client
   `philo`.
4. **Time the backup.** Write down how long the online backup in the setup above took on this real-size file.
5. **R1 works for a bound account.** Simulate the bind, with the container stopped:
   ```sh
   docker run --rm -v philo-scratch:/data alpine sh -c 'apk add --no-cache sqlite >/dev/null && sqlite3 -bail /data/philo.db "
     UPDATE users SET external_subject = '\''https://auth.oberonlogistics.com rehearsal'\'' WHERE id = 1;
     SELECT changes();" && chown -R 1000:1000 /data'     # expect 1
   ```
   Boot `"$IMG"` again **without** `identity.env`. The wait reports `running healthy`, the boot log shows
   `identity:        built-in IdP at http://localhost:<port>/oauth`, and `/api/v1/auth/config` names that issuer and
   the client `philo-web`.
6. **R2's reversal works**, on the copy, with the container stopped. First check that the last applied migration is
   0013: `SELECT count(*), max(created_at) FROM __drizzle_migrations` is `14|1795723669355`. Then:
   ```sh
   docker run --rm -v philo-scratch:/data alpine sh -c 'apk add --no-cache sqlite >/dev/null && sqlite3 -bail /data/philo.db "
     BEGIN;
     ALTER TABLE users DROP COLUMN disabled_at;
     ALTER TABLE users DROP COLUMN role_confirmed_at;
     ALTER TABLE users DROP COLUMN role;
     DELETE FROM __drizzle_migrations WHERE created_at = 1795723669355;
     COMMIT;" && chown -R 1000:1000 /data'
   ```
   `-bail` stops at the first error, before `COMMIT`, so a failure leaves nothing half applied. Afterwards
   `__drizzle_migrations` is `13|1792992174385` and the three columns are gone (the `pragma_table_info` count is 0).
   A leftover root-owned `-wal` or `-shm` would make the database read-only for `node`, hence the `chown`.
7. **Stock boots on it.** Boot `"$STOCK_IMG"` without `identity.env`. The wait reports `running healthy`, and:
   - `curl -s http://127.0.0.1:<port>/version` answers `0.5.1`;
   - a POST to the copy's intake URL (from its boot log's `intake form:` line, with `localhost:<port>`) returns `201`:
     `curl -s -o /dev/null -w '%{http_code}\n' -H 'content-type: application/json' -d '{"name":"Rehearsal","email":"rehearsal@example.com"}' <intake URL>`;
   - after stopping it, `PRAGMA integrity_check` is `ok` and `SELECT count(*) FROM leads` is L0's count plus one.
8. **If production runs under Compose**, rehearse §8 R2's Compose path too. `docker rm philo-scratch` first. Write two
   copies of production's compose file (§3's path), `$D/compose.scratch-fork.yaml` and `$D/compose.scratch-stock.yaml`.
   Keep only the Philo service, and change it like this:
   - `image:` the `IMG` value from `vars.sh` in the fork copy, the `STOCK_IMG` value in the stock copy, typed out;
   - `container_name: philo-scratch` (add it, or replace the existing one);
   - `ports:` only `127.0.0.1:<port>:3000`;
   - `volumes:` only `philo-scratch:/data`, and the top-level `volumes:` holds only `philo-scratch:` with
     `external: true` and **no `name:`**;
   - `env_file:` today's env file and, in the fork copy only, `$D/identity.env`, as absolute paths. Never
     `philo-ol.env`;
   - `environment:` keep today's entries, and set `PHILO_PUBLIC_BASE_URL: http://localhost:<port>`,
     `PHILO_DATA_DIR: /data` and `PHILO_PORT: "3000"` (`environment:` overrides `env_file:`);
   - `restart: "no"`, no `networks:`, and no `${…}` anywhere.

   Check each copy before any `up`. Any other result is a stop:
   ```sh
   . ~/philo-cutover-<date>/vars.sh
   for f in "$D/compose.scratch-fork.yaml" "$D/compose.scratch-stock.yaml"; do
     grep -cF -e '<data volume>' -e 'philo-ol.env' -e '${' "$f"         # 0
     grep -E '^ +(container_name|name):' "$f"                           # only: container_name: philo-scratch
     docker compose -p philo-scratch -f "$f" config --volumes            # only: philo-scratch
   done
   ```
   `config --volumes` prints the top-level volume keys, not a `name:` override, which is why the `name:` grep is
   there too. Then run the R2 path:
   ```sh
   . ~/philo-cutover-<date>/vars.sh
   docker compose -p philo-scratch -f "$D/compose.scratch-fork.yaml" up -d
   sh "$D/wait.sh" philo-scratch && curl -s http://127.0.0.1:<port>/version     # 0.7.0
   docker compose -p philo-scratch -f "$D/compose.scratch-fork.yaml" stop
   ```
   Apply step 6's check and reversal again, then:
   ```sh
   . ~/philo-cutover-<date>/vars.sh
   docker compose -p philo-scratch -f "$D/compose.scratch-stock.yaml" up -d     # recreates philo-scratch on stock
   sh "$D/wait.sh" philo-scratch && curl -s http://127.0.0.1:<port>/version     # 0.5.1
   docker compose -p philo-scratch -f "$D/compose.scratch-stock.yaml" down      # keeps the external volume
   ```
9. Write down how long each step took.
10. **Delete the copy straight away**, before anything else. It holds applicants' personal data:
    ```sh
    . ~/philo-cutover-<date>/vars.sh
    docker rm -f philo-scratch 2>/dev/null
    docker volume rm philo-scratch
    docker run --rm -v "$D":/w alpine rm -rf /w/rehearsal     # the helper deletes whatever root wrote there
    test ! -e "$D/rehearsal" && echo gone                    # gone
    docker volume ls -q | grep -cx philo-scratch              # 0
    ```

## 7. The window

**About 30 minutes before, after GATE 1 and the rehearsal:**

- Take an online backup of production with step 2's command, but into `"$D/prewindow"` (production keeps running;
  the online form is safe on a live database), and copy it off the host with the §2 tool, timing both. If the tool
  sends only changes (`rsync`), step 2 then copies only what changed since. Keep this copy until §9.
- Add the backup time from §6 step 4 to this copy time. **If the two exceed 8 minutes**, tell the maintainer at
  GATE 3: the window is 15 minutes (D5), and steps 3 to 5 need the rest.

**GATE 3: the maintainer says "go".**

Intake is down from step 1 until step 5, and the window has a **15-minute budget** (DEPLOY.md D5). The website's form
shows its fallback message, and nothing is queued.

There is **no intake hold in Caddy** this time (DEPLOY.md §5 step 3). The hold kept intake closed while the operator
confirmed their role: with roles from IdP scopes, an account needs a role confirmed in the last 30 days. Release 1
leaves the role scopes unset, so boot's `accessPolicyOf` gives `rolesFromIdp: false`
(`packages/server/src/boot.ts:54`), and `hasAccess` ignores `role_confirmed_at` (`packages/server/src/auth/access.ts:65-72`), and nothing has to happen before leads flow again. Intake reopens as soon
as the new container is healthy, and Caddy isn't touched.

1. `docker stop <philo container>`. Then `date +%s%3N`: write this down as **T0** (after the stop, so no lead lands
   between T0 and the backup).
2. Make the **pre-cutover backup** with the online form from DEPLOYMENT.md § Backup, into a 700 directory of its own
   (the Philo image has no `sqlite3`, so the helper does it all):
   ```sh
   . ~/philo-cutover-<date>/vars.sh
   ( umask 077; mkdir -p "$D/precutover" )
   docker run --rm -v <data volume>:/data -v "$D/precutover":/backup alpine sh -c \
     'apk add --no-cache sqlite >/dev/null &&
      sqlite3 /data/philo.db ".backup /backup/philo-precutover-ol-v0.7.0-1.db" &&
      cp /data/oidc-signing-key.json /data/vapid-keys.json /backup/ &&
      sqlite3 -readonly /backup/philo-precutover-ol-v0.7.0-1.db "PRAGMA integrity_check; SELECT count(*), max(created_at) FROM leads;"'
   ```
   - `PRAGMA integrity_check` prints `ok`.
   - Write the lead count and `max(created_at)` to the log.
   - Copy the three files (`philo-precutover-ol-v0.7.0-1.db`, `oidc-signing-key.json`, `vapid-keys.json`) to the
     off-host destination from §2 and check the copy's checksum. **Don't go on until the copy is verified.**

   **Abort:** production is untouched until step 3. If anything in steps 1–2 fails, or step 2 isn't done by
   **T0 + 10 minutes**, run `docker start <philo container>`, then `. ~/philo-cutover-<date>/vars.sh` and the bounded
   wait (`sh "$D/wait.sh" <philo container>`), then `scripts/health-check.sh`, and stop. Tell the maintainer.
3. Set the stock container aside for R2:
   - **`docker run` launch:** `docker rename <philo container> <philo container>-stock`, then
     `docker update --restart=no <philo container>-stock`, so a daemon restart or a reboot can't bring it back as a
     second writer.
   - **Compose launch:** don't rename (Compose finds its container by label, and `up -d` would recreate the renamed
     one and remove it). Copy the compose file to `compose.yaml.stock` next to it, and check that the stock image
     from §3 is still present (`docker image inspect <stock image@digest>`). Run no `docker image prune` until §9.
4. Start the new container under the **original name** with today's launch exactly as recorded in §3
   (`. ~/philo-cutover-<date>/vars.sh` first, for `$IMG` and `$D`). Change only two things:
   - the image is `$IMG`;
   - `--env-file /<deploy dir>/philo-ol.env` is added.

   Same volume, same ports, same restart policy, same network. Under Compose, edit only the image and add
   `philo-ol.env` to `env_file` in the compose file, then `docker compose up -d` with the project and file recorded
   in §3. Then the bounded wait: `sh "$D/wait.sh" <philo container>`.

   **If the wait fails, or the container isn't healthy by T0 + 12 minutes,** don't wait longer. It may be
   crash-looping under production's restart policy. Read only
   `docker logs <philo container> 2>&1 | grep -iE 'error|config'`, under the data rules:
   - a config error that names an `OL_` or `PHILO_OIDC_` variable means **R1**;
   - anything else, including no matching line, means **R2**.
5. Check the boot log (`docker logs <philo container> 2>&1 | grep -E '^  (identity|rate limits|note: rate limits)|oberon notify'`):
   - `identity:        external IdP https://auth.oberonlogistics.com (operator client philo), one account`;
   - the rate-limit line is the same as §3's baseline (the `PHILO_TRUSTED_PROXY=true` line if today's launch sets it:
     D9 is still open);
   - the `oberon notify: posting lead events…` line, with no Notify error.

   A wrong or missing identity or Notify line means R1.

   Drizzle logs nothing when it migrates, and a failed migration stops the boot, so `healthy` is the migration's
   check here; §6 step 2 checked its result by query.

   Intake is open again. Record the time: it should be under T0 + 15 minutes. If it isn't, tell the maintainer now.
6. `scripts/health-check.sh` passes, including `OK   Philo intake preflight from https://oberonlogistics.com`.
7. Check the leads: `SELECT count(*), max(created_at) FROM leads WHERE created_at <= <T0>` (read-only) matches step 2.
8. **The maintainer signs in** at `https://philo.oberonlogistics.com` through OL Auth, and confirms they see their
   leads and that a lead's attachment opens. This is the bind, untested until now (§2). If sign-in is refused (an
   email mismatch, a client or redirect error), go to R1 straight away.
9. The maintainer checks that an existing API key works against `/api/v1`, for example
   `curl -H "Authorization: Bearer <key>" https://philo.oberonlogistics.com/api/v1/funnels`.
10. **One test lead**, with the maintainer's OK: submit it through the real website form. It must:
    - show the success message;
    - appear in Philo;
    - send the new-lead email;
    - show in the OL Notify bell of another OL app (the maintainer checks), and be logged as
      `oberon notify: accepted post type=lead.created …` in `docker logs`. A `setup error` line here (403
      `post_as_forbidden`, `unknown_app`, `unknown_role`) means the Notify registration is incomplete: R1, or fix
      the registration while Philo retries (10 s, 60 s, 300 s, then dropped).

    Then delete it in Philo.

The window closes when all ten pass. Record the time.

## 8. Rollback

Leads arrive again from step 5 on, so a rollback must keep them.

**R1: environment only (identity or Notify trouble; the image itself works).** Remove the whole `philo-ol.env`, not
single variables: `PHILO_OIDC_SCOPE` or `PHILO_OIDC_RESOURCE` without the issuer is a boot error
(`EXTERNAL_ONLY`, `packages/server/src/config.ts:229-247`), and Notify without its issuer is "half configured". So R1 also turns the
Notify feed off.

- **`docker run` launch:** stop the new container, check that it is the new one, and remove it:
  ```sh
  . ~/philo-cutover-<date>/vars.sh
  docker stop <philo container>
  [ "$(docker inspect --format '{{.Config.Image}}' <philo container>)" = "$IMG" ] && docker rm <philo container>
  ```
  If the check fails, stop: that is not the container you started. Otherwise start it again with today's launch,
  `"$IMG"` and no `--env-file /<deploy dir>/philo-ol.env`.
- **Compose launch:** remove the `philo-ol.env` entry from `env_file` and `docker compose up -d`.

Then the bounded wait, `sh "$D/wait.sh" <philo container>`. If it fails, the image itself fails: go to R2.

The built-in IdP comes back with the same account, password and signing key. The migration stays applied, and this
image understands it. Nothing is restored, so nothing is lost. Check with §7 step 6, the boot line
`identity:        built-in IdP at https://philo.oberonlogistics.com/oauth`, and a password sign-in by the maintainer.

**R2: back to stock (only if the fork image itself fails).** D5's 15-minute budget covers the window only. R2 has its
own target: intake back within **15 minutes of R2 step 1**. It is about §6's backup time plus one reversal and one
boot. Tell the maintainer when R2 starts, and again if it passes that target.

1. `docker stop <philo container>` (this also stops a crash-looping container).
2. Make an online backup of the **new** database, with §7 step 2's command but into `"$D/postcutover"` and the file
   `philo-postcutover-ol-v0.7.0-1.db`. Keep it.
3. Read what the migration left, on the production volume, with Philo stopped:
   ```sh
   docker run --rm -v <data volume>:/data alpine sh -c 'apk add --no-cache sqlite >/dev/null && sqlite3 -bail /data/philo.db "
     SELECT count(*) FROM users;
     SELECT count(*), max(created_at) FROM __drizzle_migrations;" && chown -R 1000:1000 /data'
   ```
   Drizzle's migrator runs the whole batch in one transaction (`drizzle-orm`, `SQLiteSyncDialect.migrate`: one
   `BEGIN` … `COMMIT`, `ROLLBACK` on error), so a failed boot leaves either all of 0013 or none of it:
   - **`13|1792992174385`:** 0013 never committed. Skip the reversal.
   - **`14|1795723669355` and 1 user:** apply §6 step 6's reversal (rehearsed), `chown` included, with
     `-v <data volume>:/data` in place of `-v philo-scratch:/data`. Then check that `__drizzle_migrations` is
     `13|1792992174385` and the `pragma_table_info` count is 0.
   - **`14|1795723669355` and more than 1 user:** stop and ask. The maintainer decides between revoking the other
     accounts' credentials and restoring with carry-over (DEPLOY.md §6).
   - **Anything else:** stop.
4. Bring the stock container back:
   - **`docker run` launch:** check both names, then swap them back:
     ```sh
     . ~/philo-cutover-<date>/vars.sh
     [ "$(docker inspect --format '{{.Config.Image}}' <philo container>)" = "$IMG" ] && docker rm <philo container>
     docker inspect --format '{{.Config.Image}}' <philo container>-stock     # the image recorded in §3
     docker rename <philo container>-stock <philo container>
     docker update --restart=<the policy recorded in §3> <philo container>
     docker start <philo container>
     ```
     If either check fails, stop.
   - **Compose launch:** put `compose.yaml.stock` back in place of the compose file and `docker compose up -d`.

   Then the bounded wait, `sh "$D/wait.sh" <philo container>`, and check that the image's digest is the one from §3:
   `docker image inspect --format '{{index .RepoDigests 0}}' "$(docker inspect --format '{{.Image}}' <philo container>)"`.
   If the wait fails, stop and tell the maintainer: what is left is DEPLOY.md §6's restore with carry-over, and the
   maintainer decides it.
5. Run §7 step 6 and, with the maintainer's OK, one test lead again.

## 9. Afterwards

- Keep both named backups and the pre-window copy (`precutover/`, `postcutover/` if R2 ran, and `prewindow/` in
  `~/philo-cutover-<date>/`, plus their off-host copies) until the next release has run cleanly. Delete them under the
  D3 retention.
- Delete the `-stock` container (or `compose.yaml.stock`) once the maintainer agrees release 1 is staying.
- Delete `~/philo-cutover-<date>/inspect-before.json` and `today.env` once the window is closed and R2 is no longer
  wanted. Keep `log.md`.
- Open a fork PR (branch `ol/after-cutover-1`, from `origin/main`) that updates:
  - DEPLOY.md §0's "Today" column: the image reference with its digest, OL Auth for one account, and the Notify feed
    on;
  - DEPLOY.md D3 and D10, with what was used;
  - the integration tracker (fork issue #3).

  Include no secrets, no env values beyond those on this page, and no lead data.
- The next release adds the chrome, several people and MCP agents through OL Auth. It goes through DEPLOY.md §7, plus
  that release's own env additions and its own rehearsal. The §1 waiver doesn't carry over to it.

## Release 2 (chrome and several users)

**Draft.** An env-and-image upgrade on top of release 1, through DEPLOY.md §7, with eight data migrations,
`0014`–`0021` (see "Release 2: the migrations it applies"). Since the syncs of upstream `074be2a` (fork PRs #38 and #41) they
include a backfill and a rebuild of the lead search index, so the way back is a restore of the named pre-upgrade backup
(see "Release 2: rollback"), not a reversal of one migration. It needs no window: intake is down only while the
container is swapped (upgrade step 2, about a minute, while the new container migrates and turns healthy), and only
signed-in pages change. Leads that arrive after the backup are lost if the restore runs, which is why the backup is
taken right before the swap. The §1 waiver doesn't cover
it; the maintainer runs it or gives a new one. Re-check this section against the release's own commit before using
it.

| | After release 1 | After release 2 |
|---|---|---|
| Image | `ol-v0.7.0-1` | The release-2 tag (`ol-v0.7.0-2`, or `ol-v<next>-1` if a sync lands first), which contains `oberon/web/philo-host.js` from `ol/chrome-wiring`, self-registered agents (philo-crm/philo#79, landed early as fork PR #17) and people management (philo-crm/philo#80, fork PR #19) |
| Data | Release 1's volume, 14 migrations | **The same volume**, migrated in place by `0014`–`0021` to 22 migrations (`22\|1796575130008`): see "Release 2: the migrations it applies" |
| Top bar | Philo's own account menu | The shared bell, app switcher and account menu (chrome spec §3); Philo's menu returns on any chrome failure, and `/sign-out` always works |
| Sign-in | Only `id=1`, by its bound subject | Every OL Auth person with a Philo role, with the role their token's scopes give (identity spec §4.5) |
| Agents | API keys | Also MCP agents that register themselves with OL Auth (`PHILO_OIDC_AGENT_CLIENT_IDS=*`, ID-U5), each acting as the person who connected it, with that person's role. API keys keep working |
| Removing someone | Nothing to remove: one account | An admin deactivates them through the people API (`PATCH /api/v1/users/:id`, ADR-0012), at once. There is no People screen in this build |

### Release 2: prerequisites (the maintainer confirms each)

- [ ] **The maintainer holds the Philo admins role** (`philo-admins`) at OL Auth **before the first sign-in on
  release 2** (identity spec §4). Roles come from scopes from then on: without the admins role, `id=1` signs in as a
  user and nobody can reach Server settings.
- [ ] **Everyone who should use Philo** is in `philo-users`; admins, the maintainer included, are in both (as release 1's
  §2 puts it). Notify posts to `philo-users` (`OL_NOTIFY_ROLE`), so an admin only in `philo-admins` signs in but gets no
  new-lead notifications in the bell. Anyone outside both roles is refused.
- [ ] **The `philo` client** holds `auth:apps`, `auth:account` and `notify:read`, with the audiences
  `https://auth.oberonlogistics.com/api` and `https://notify.oberonlogistics.com`, and is first-party (identity spec
  §5, "Public client"). Without them Philo works, but the chrome falls back to Philo's own menu. Philo asks for
  `auth:apps` only since common v2.4.0; `auth:account` stays on the list for a rollback (chrome spec §3.4).
- [ ] **The tile** has `launch_url` `https://philo.oberonlogistics.com/`, required scope `philo:user`, and a tint and
  glyph no other app uses (chrome spec §3.4).
- [ ] **For agents** (identity spec §5): the Philo resource and both scopes are `dynamic_clients: true`, and the
  rehearsal client `philo-dev` is **deleted** (identity spec §4.3 step 4), because `*` admits every client OL Auth
  issued a Philo token to.
- [ ] **If nobody has used the PWA for 30 days**, `id=1`'s role confirmation has lapsed (identity spec §4.4). On
  release 1 every admitted token refreshes it (`keepConfirmed` in `external-idp.ts`, at most hourly), so what counts is
  the last sign-in or agent request, not the cutover date. The rehearsal below reads it. Once the role scopes are on, a
  lapsed `id=1` fails `hasAccess` until the maintainer signs in on release 2 (the upgrade, step 3): its API keys answer
  401, and the admin fallback for new-lead email and the VAPID contact skip it. Do step 3 right after step 2.
- [ ] **An admin's API key for the people API** (below), which offboarding uses: the maintainer has one for `id=1`,
  or creates one after signing in on release 2. It stays with the maintainer. The rollbacks don't need it. The production host has `jq` and a `curl` of 7.55 or later
  (`curl -H @file`).

### Release 2: cut and check the release

**The maintainer approves pushing the tag.** The release-2 commit is a fork `main` at or after fork PR #19, the
merge that landed people management. From a checkout of the fork:

```sh
git fetch origin
git fetch https://github.com/philo-crm/philo.git refs/tags/v0.5.1:refs/tags/v0.5.1 --no-tags   # the fork has no v* tags
REL2_COMMIT=<the full SHA of the main commit to release>
git merge-base --is-ancestor $REL2_COMMIT origin/main && echo on-main                          # on-main
git merge-base --is-ancestor 076e66672b377b752497adf90dabc8413344518a $REL2_COMMIT && echo people  # people (fork PR #19)
git merge-base --is-ancestor cfb9bd99599096529ba756d01840372ad016593c $REL2_COMMIT && echo agents  # agents (fork PR #17)
git ls-tree --name-only $REL2_COMMIT oberon/web/philo-host.js                                  # oberon/web/philo-host.js
git diff --name-only v0.5.1 $REL2_COMMIT -- 'packages/server/drizzle/*.sql'    # exactly 0013_user_roles.sql … 0021_next_step.sql (9 files)
git ls-tree --name-only $REL2_COMMIT packages/server/drizzle/ | grep -c '\.sql$'                # 22
git show $REL2_COMMIT:packages/server/drizzle/meta/_journal.json | grep -c '"when": 1795751123839'   # 1 (0014's)
git show $REL2_COMMIT:packages/server/drizzle/meta/_journal.json | grep -c '"when": 1796566153599'   # 1 (0018's)
git show $REL2_COMMIT:packages/server/drizzle/meta/_journal.json | grep -c '"when": 1796575130008'   # 1 (0021's, the newest)
git show $REL2_COMMIT:package.json | grep '"version"'                                         # names <version>
git tag -a <tag> -m "<tag>" $REL2_COMMIT
git push origin <tag>        # this one tag only; never --tags
```

`<tag>` is `ol-v<version>-<n>` (§0's table): `ol-v0.7.0-2` while the version is `0.7.0`. If the diff lists anything
but `0013_user_roles.sql`, `0014_account_links.sql`, `0015_stage_timers.sql`, `0016_typed_fields.sql`,
`0017_screening_checklists.sql`, `0018_stage_rules.sql`, `0019_rule_answers.sql`, `0020_conversion_connections.sql`
and `0021_next_step.sql`, or the newest journal entry is not 0021's, stop: this
section, its rehearsal and its rollback were written for exactly those, and a later sync must update them first. Never push the fetched
`v0.5.1` tag. Then take the image reference with its digest from the workflow's job summary and check it on the host
without the data volume, as §4 does, before it goes into `vars.sh`.

### Release 2: as run on 2026-12-06

`ol-v0.7.0-2` (`d15b68f`, `sha256:bd0d32ed…`) ran on production on 2026-12-06 at 12:19 PM ET, with the 0021 values
below. The host already had release 2's identity, agent and chrome lines from 2026-11-27, so the env change was only the
`?v=` bump of `PHILO_WEB_HOST_SCRIPT_URL`. The rehearsal on a copy passed: 22 migrations, every table and column check,
a restore and a release-1 boot. Upgrade step 1's backup was copied off the host and verified. The swap took 45 s, and
`conversion_connections` was 0 afterwards. Upgrade step 1's `-readonly` check on a writable mount leaves an empty
`philo-prerelease2.db-wal` and a `-shm` beside the backup. They are harmless, are included in the checksums, and the
restore copies only the `.db`.

### Release 2: the migrations it applies

Release 2's first boot applies these in one transaction (drizzle runs a boot's pending migrations together, §8 R2),
so a failed boot leaves all of them or none. The `when` values are from `packages/server/drizzle/meta/_journal.json`.

| Migration | `when` | What it does |
|---|---|---|
| `0014_account_links` | `1795751123839` | Adds the empty `account_links` table (people management, philo-crm/philo#80, fork PR #19). It stays empty under OL Auth: invite and reset links are the built-in IdP's |
| `0015_stage_timers` | `1796559109292` | Adds `leads.stage_entered_at` (`NOT NULL DEFAULT 0`) and `leads.last_contact_at`, with an index on each, then **backfills** `stage_entered_at` for every existing lead with one `UPDATE` (ADR-0014) |
| `0016_typed_fields` | `1796561486708` | Adds the `funnel_fields` table and the lead columns `field_values` (`'{}'`) and `field_issues` (`'[]'`); **drops the `leads_fts_insert`, `leads_fts_delete` and `leads_fts_update` triggers**, rebuilds the lead search index with the new column, recreates the three triggers and repopulates the index from every lead |
| `0017_screening_checklists` | `1796564113843` | Adds the `funnel_checklist_items` table and `leads.checklist` (`'{}'`): screening checklists per funnel |
| `0018_stage_rules` | `1796566153599` | Adds the `stage_rules` table: stage-timer rules per funnel |
| `0019_rule_answers` | `1796569295684` | **Rebuilds `stage_rules`**, the table 0018 creates in the same upgrade: a new table with the time condition optional and an `answers` column (`'[]'`), a copy of the rows, then drop and rename, and its two indexes again (ADR-0016). On production it copies nothing, since the table is new and empty |
| `0020_conversion_connections` | `1796573138918` | Adds the empty `conversion_connections` table: per-funnel ad-platform connections, Meta first (ADR-0015). Nothing is sent anywhere until an admin creates and enables a connection (see the note below the table) |
| `0021_next_step` | `1796575130008` | Adds `leads.next_step_at` and `leads.next_step_note` (both nullable) and an index on `next_step_at` (ADR-0017) |

None of them writes anything a person entered, but 0015 and 0016 rewrite every lead row and the search index, so the
time they take grows with the lead count (seconds at today's size), and release 1's image was never tested on the
result. Hence the restore-based rollback. All of it is additive for the website: the intake route and its CORS are
unchanged; answers that match a funnel's typed fields are also copied there, and one that doesn't fit is flagged,
never refused (nothing happens until someone defines typed fields). The MCP server only gains tools: 23 new, from 28 to
51, with none removed or renamed (fields, checklists, stage rules, a lead timeline and conversion connections).

**Conversion tracking is off until an admin turns it on for a funnel.** It sends only when a funnel has a
`conversion_connections` row that is enabled (`enabled` defaults to false), holds a secret and maps at least one stage
to an event. Only an admin can create one, through the API or MCP. The migration creates no row, and no environment
variable turns it on. Check after the upgrade that `SELECT count(*) FROM conversion_connections` is 0. Turning it on
for any funnel sends hashed applicant contact details to the ad platform, so that is the maintainer's decision, not
part of this upgrade.

### Release 2: settings it adds or changes (check before the upgrade)

- **Attachment quotas**, optional, from upstream's attachment cap (philo-crm/philo#103):
  `PHILO_ATTACHMENT_LEAD_LIMIT_MB` (default `20`: megabytes of files one lead may hold; each file is still capped at
  10 MB) and `PHILO_ATTACHMENT_TOTAL_LIMIT_MB` (default `30`: megabytes of files the whole instance may hold).
  Uploads past either limit get `413 attachment_quota_exceeded`. A value must be a whole number from 1 up, or boot
  fails. Files live inside `philo.db`, so keep the total well under the data disk's free space. Read today's use
  (storage only, no row content) and set the total above it with room to grow before the upgrade:
  ```sh
  docker run --rm -v <data volume>:/data:ro <sqlite helper image> sqlite3 "file:/data/philo.db?mode=ro" \
    "SELECT count(*) FROM lead_attachments; SELECT round(coalesce(sum(pgsize),0)/1048576.0,1) FROM dbstat WHERE name='lead_attachment_blobs';"
  df -h <data dir>
  ```
  If you set either, add it to `philo-ol.env.public` with the other release-2 lines below.
- **SMTP now requires STARTTLS** when implicit TLS is off (upstream `f925020`): with `email.smtp_secure` false, the
  sender sets `requireTLS`, so a server that doesn't offer STARTTLS fails every send (new-lead and applicant emails)
  instead of falling back to plain text. Check the stored settings and the server **before** the upgrade, printing
  only the port, the mode and the result, never the host's credentials:
  ```sh
  Q() { docker run --rm -v <data volume>:/data:ro <sqlite helper image> sqlite3 "file:/data/philo.db?mode=ro" "$1"; }
  H=$(Q "SELECT value FROM settings WHERE key='email.smtp_host'" | tr -d '"')   # into a variable, not the screen
  P=$(Q "SELECT value FROM settings WHERE key='email.smtp_port'" | tr -d '"')
  echo "port $P, implicit TLS $(Q "SELECT value FROM settings WHERE key='email.smtp_secure'")"
  printf 'EHLO philo.oberonlogistics.com\r\nQUIT\r\n' | timeout 15 openssl s_client -quiet -starttls smtp \
    -connect "$H:$P" 2>&1 | grep -c '^verify return:1'                         # 1 or more: STARTTLS works
  ```
  Implicit TLS `true` (port 465) is unaffected. With it `false`, a count of 0 is a stop: fix the mail settings
  (Server settings → Email) first, or the upgrade stops all email.

### Release 2: working directory

Release 2 has its own, set up like §3's helpers, with `vars.sh` naming the release-2 image. Everything below that
borrows a §5–§7 command runs it with this `vars.sh`, not release 1's.

```sh
umask 077
mkdir -p ~/philo-release2-<date> && cd ~/philo-release2-<date>
printf "D='%s'\n" "$PWD" > vars.sh    # paths and names only, never a secret
printf "IMG='%s'\n" 'ghcr.io/oberonlogistics/philo:<tag>@sha256:<digest>' >> vars.sh
grep '^SECRET_FILE=' ~/philo-cutover-<release 1 date>/vars.sh >> vars.sh   # the path, for §5's rebuild
grep '^IMG=' ~/philo-cutover-<release 1 date>/vars.sh | sed 's/^IMG=/R1_IMG=/' >> vars.sh   # release 1's image
cp ~/philo-cutover-<release 1 date>/wait.sh .
. ./vars.sh
[ "$(docker inspect --format '{{.Config.Image}}' <philo container>)" = "$R1_IMG" ] && echo r1   # r1
docker ps -a --format '{{.Names}}' | grep -cx '<philo container>-r1'                          # 0
```

If the first check doesn't print `r1`, production isn't running release 1's image: stop. `<philo container>`, the
data volume, the launch type and the full launch are §3's record, updated by §7 step 4 (the image is release 1's,
and `--env-file /<deploy dir>/philo-ol.env` is part of the launch). Release 1's `<philo container>-stock` (or
`compose.yaml.stock`) may still exist if §9 hasn't deleted it: leave it alone, it has `--restart=no`.

Keep a `log.md` here, as §1 says.

### Release 2: the people API

Deactivation (ADR-0012) is `PATCH /api/v1/users/:id` with `{"disabled": true}`, and only an admin may call it
(`packages/server/src/users/routes.ts`; `app.ts`'s role guard). In one transaction it sets `disabled_at` and deletes
everything the account holds: its API keys, its Philo-issued access and refresh tokens, authorization codes and
sessions, its push subscriptions, and its pending links (`deactivate` in `users/service.ts`). An OL Auth token for it
is refused with `403 account_disabled` from its next request, whatever scopes it carries (`verifyExternalToken` in
`auth/external-idp.ts`); API keys and push already go through `hasAccess`, which refuses a disabled account. So it
takes effect at once. Only an open live stream (`/api/v1/events`, `/api/v1/push/live`) runs on, to its 15-minute
limit. `{"disabled": false}` restores sign-in, **not** the deleted keys and tokens: each person makes new keys. It
refuses `cannot_change_self` (`409`, so `id=1` never deactivates itself) and `last_admin` (`409`). Because the
deletion is permanent, the API is for offboarding only, behind that section's OK and backup. The rollbacks use the
reversible `disabled_at` data step instead.

§1's data rules hold for the API too. `GET /api/v1/users` returns names and emails, and a `PATCH` returns the
person, so **never print a response**: print only the status code, or a count with `jq length`, and pass ids
through a variable or a file, never the screen. The maintainer holds the key, so the maintainer writes the header
file and nobody prints it:

```sh
. ~/philo-release2-<date>/vars.sh
( umask 077; : > "$D/admin-key.hdr" )   # the maintainer puts one line in it: Authorization: Bearer <key>
P=https://philo.oberonlogistics.com/api/v1/users
curl -s -o /dev/null -w '%{http_code}\n' -H @"$D/admin-key.hdr" "$P"      # 200
curl -s -o /dev/null -w '%{http_code}\n' -X PATCH -H @"$D/admin-key.hdr" \
  -H 'content-type: application/json' -d '{}' "$P/1"                       # 409: the key is id=1's, and an admin's
```

The empty `PATCH` changes nothing: it answers `409` (`cannot_change_self`) only when the key acts as `id=1` with the
admin role. **Anything but `409` is a stop**; don't go on with the API. `200` means the key is another admin's, not
`id=1`'s (on `/1` the empty `PATCH` is then a harmless no-op), so it isn't the maintainer's key. `401` means the key
doesn't resolve (`id=1` lapsed or wrong key); `403` means `id=1` isn't an admin (the roles rollback's A is 0). For
`401` and `403`, the API can't be used until the maintainer signs in with `philo-admins`. Delete
the header file (`rm "$D/admin-key.hdr"`) as soon as the step that needed it is done.

### Release 2: checks before the upgrade (read-only)

```sh
O=https://philo.oberonlogistics.com
A=https://auth.oberonlogistics.com/chrome/v1
for f in ol-chrome.js tokens.css fonts.css; do
  curl -s -o /dev/null -w "$f %{http_code} %{redirect_url}\n" -H "Origin: $O" "$A/$f"
done
curl -sI -H "Origin: $O" "$A/ol-chrome.js" | grep -i '^access-control-allow-origin'
curl -s -o /dev/null -w '%{http_code}\n' "$A/..%2Fmedia/x"
curl -s -o /dev/null -w '%{http_code}\n' -X OPTIONS -H "Origin: $O" \
  -H 'Access-Control-Request-Method: GET' -H 'Access-Control-Request-Headers: authorization' \
  https://notify.oberonlogistics.com/v1/me/notifications
curl -sI -X OPTIONS -H "Origin: $O" -H 'Access-Control-Request-Method: GET' \
  -H 'Access-Control-Request-Headers: authorization' \
  https://notify.oberonlogistics.com/v1/me/notifications | grep -i '^access-control-allow-origin'
```

Expect each file `200` with no redirect URL; `access-control-allow-origin: https://philo.oberonlogistics.com` from
OL Auth (the tile's launch origin, so the chrome loads in CORS mode); `404` for the `%2F` path, which is what keeps
`PHILO_WEB_ASSET_ORIGINS`'s prefix meaningful (chrome spec §3.3); and a 2xx preflight naming Philo's origin from
Notify, or the bell can't read the feed. Any other answer: stop and tell the maintainer.

### Release 2: the environment it adds

First keep release 1's two files, in the deploy dir, for the rollbacks. Production's container read
`philo-ol.env` when it was created, so editing the files doesn't change it until upgrade step 2:

```sh
install -m 600 -p /<deploy dir>/philo-ol.env.public /<deploy dir>/philo-ol.env.public.r1
install -m 600 -p /<deploy dir>/philo-ol.env /<deploy dir>/philo-ol.env.r1        # holds the secret: never print it
stat -c '%a %U %n' /<deploy dir>/philo-ol.env*.r1                                  # 600 <deploy user>, both
```

Then add these to `philo-ol.env.public` (§5), and rebuild `philo-ol.env` with the secret as §5 does. Keep
everything release 1 set. `<tag>` is the release-2 tag.

```sh
# Several users: identity spec §3 (philo-crm/philo#77, in v0.7.0)
PHILO_OIDC_USER_SCOPE=philo:user
PHILO_OIDC_ADMIN_SCOPE=philo:admin
PHILO_OIDC_AGENT_SCOPE=philo:user philo:admin offline_access
# Self-registered agents: identity spec §3 (philo-crm/philo#79, fork PR #17)
PHILO_OIDC_AGENT_CLIENT_IDS=*

# Chrome: chrome spec §3.3 (philo-crm/philo#78, in v0.7.0; ol/chrome-wiring)
PHILO_WEB_HOST_SCRIPT_URL=/oberon/philo-host.js?v=<tag>
PHILO_WEB_HOST_CONFIG={"notifyUrl":"https://notify.oberonlogistics.com","notifyResource":"https://notify.oberonlogistics.com","themeDomain":"oberonlogistics.com"}
PHILO_WEB_HOST_TOKEN_RESOURCES=https://auth.oberonlogistics.com/api,https://notify.oberonlogistics.com
PHILO_WEB_ASSET_ORIGINS=https://auth.oberonlogistics.com/chrome/v1/
PHILO_WEB_CONNECT_ORIGINS=https://notify.oberonlogistics.com
```

The same rules as §5: no quotes, no comment after a value. Check that no placeholder is left (Philo's checks accept a
literal `<tag>` in the script URL):

```sh
grep -n '<' /<deploy dir>/philo-ol.env.public      # nothing
```

`*` means "any client", but only on an image that contains philo-crm/philo#79; on an older one it is a literal client
id that admits no agent. The throwaway container below proves which one the image is.

**Test the file on a throwaway container** exactly as §5 does, with the release-2 image. Then run it twice more, each
time with one `-e` added. Here the failed wait is the expected result, not a stop: read
`docker logs philo-envcheck 2>&1 | tail -5`, then `docker rm -f philo-envcheck`.

- `-e PHILO_OIDC_ADMIN_SCOPE=`: boot **fails** with `PHILO_OIDC_USER_SCOPE and PHILO_OIDC_ADMIN_SCOPE must be set
  together, or neither` (empty counts as unset; identity spec §3).
- `-e PHILO_OIDC_AUDIENCE=`: boot **fails** with `PHILO_OIDC_AGENT_CLIENT_IDS=* needs PHILO_OIDC_AUDIENCE`. That line
  is the proof the image contains #79. An older image reads `*` as a client id and fails later, on
  `PHILO_WEB_HOST_TOKEN_RESOURCES needs PHILO_OIDC_AUDIENCE`: that is the wrong image, so stop.

On the good run, the log must show
`identity:        external IdP https://auth.oberonlogistics.com (operator client philo), roles from scopes philo:user / philo:admin`,
and the Notify line as in §5. Then, before removing it:

```sh
curl -s http://127.0.0.1:<free port>/api/v1/web/config
curl -sI http://127.0.0.1:<free port>/ | grep -i '^content-security-policy'
curl -s http://127.0.0.1:<free port>/oberon/philo-host.js | grep -c 'An opt-in operator host script'
```

The web config names `/oberon/philo-host.js?v=<tag>`, the config above and both token resources. The policy has
`https://auth.oberonlogistics.com/chrome/v1/` in `script-src`, `style-src` and `font-src`, the bare
`https://auth.oberonlogistics.com` in `img-src`, `connect-src` and `frame-src`, Notify in `connect-src`, and no
`'unsafe-inline'`. The script check prints `1`.

### Release 2: rehearse role mode on a copy

Role mode has never run on production's data, so it runs once on a copy first. This is §6 again, with §1's data
rules throughout, under a new waiver in §1's terms (the maintainer gives one, with a date, or runs it). Only what
differs from §6 is written here. As in §6, there is no sign-in on the copy.

1. **Today's env**, rebuilt from the running release-1 container without its OL parts. The secret passes through
   `grep` into nothing and is never printed:
   ```sh
   . ~/philo-release2-<date>/vars.sh
   ( umask 077; docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' <philo container> \
       | grep -vE '^(OL_|PHILO_OIDC_|PHILO_WEB_)' > "$D/today.env" )
   grep -cE '^(OL_|PHILO_OIDC_|PHILO_WEB_)' "$D/today.env"          # 0
   ```
   `"$D/today.env"` is "today's env file" in §6's commands.
2. **Set up the copy** with §6's block as written. Its `grep '^PHILO_OIDC_'` now picks up release 2's identity
   lines: `grep -cE '^PHILO_OIDC_(USER|ADMIN|AGENT)_SCOPE=' "$D/identity.env"` is 3, and `grep -cx 'PHILO_OIDC_AGENT_CLIENT_IDS=\*' "$D/identity.env"`
   is 1.
3. **Before the first boot**, with §6's helper and the container stopped:
   - `PRAGMA integrity_check` is `ok`;
   - `SELECT count(*), max(created_at) FROM __drizzle_migrations` is `14|1795723669355` (release 1's last, 0013; any
     other answer is a stop);
   - `SELECT count(*) FROM users` is **U0**, and `SELECT count(*) FROM users WHERE id = 1 AND role = 'admin' AND
     disabled_at IS NULL` is 1;
   - `SELECT max(role_confirmed_at) FROM users WHERE id = 1`, against `date +%s%3N`. More than 2592000000 ms (30 days)
     apart means `id=1` has lapsed (the prerequisite above): write it down and tell the maintainer.
4. **Boot `"$IMG"` with `identity.env`**, with §6's scratch-run command. The wait reports `running healthy`, and the
   boot log (`docker logs philo-scratch 2>&1 | grep -E '^  identity'`) shows
   `identity:        external IdP https://auth.oberonlogistics.com (operator client philo), roles from scopes philo:user / philo:admin`.
   With `*` set, a healthy boot on this image (#79, proven above) also confirms the audience and both scopes are in
   place.
5. **API keys answer.** With the copy running, the maintainer runs this on the host (the key stays with them):
   `curl -s -o /dev/null -w '%{http_code}\n' -H 'Authorization: Bearer <key>' http://127.0.0.1:<port>/api/v1/funnels`.
   Expect `200`, or `401` exactly when step 3 found `id=1` lapsed. Anything else is a stop. Unless it was `401`, the
   maintainer then runs the people API's probe against the copy, which offboarding relies on, with the same key:
   ```sh
   curl -s -o /dev/null -w '%{http_code}\n' -H 'Authorization: Bearer <key>' http://127.0.0.1:<port>/api/v1/users   # 200
   curl -s -o /dev/null -w '%{http_code}\n' -X PATCH -H 'Authorization: Bearer <key>' \
     -H 'content-type: application/json' -d '{}' http://127.0.0.1:<port>/api/v1/users/1                         # 409
   ```
   The empty `PATCH` writes nothing. Anything but `200` then `409` is a stop: the people API's probe would fail the
   same way on production.
6. **After stopping it:** 0014–0021 have applied, and nothing else changed:
   - `SELECT count(*), max(created_at) FROM __drizzle_migrations` is `22|1796575130008` (0021's `when` in
     `packages/server/drizzle/meta/_journal.json`);
   - `SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name IN ('account_links', 'funnel_fields',
     'funnel_checklist_items', 'stage_rules', 'conversion_connections')` is 5, and `SELECT count(*) FROM account_links`
     and `SELECT count(*) FROM conversion_connections` are both 0;
   - `SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = '__new_stage_rules'` is 0 (0019's rebuild
     finished), and `SELECT count(*) FROM pragma_table_info('stage_rules') WHERE name = 'answers'` is 1;
   - `SELECT count(*) FROM pragma_table_info('leads') WHERE name IN ('stage_entered_at', 'last_contact_at',
     'field_values', 'field_issues', 'checklist', 'next_step_at', 'next_step_note')` is 7;
   - `SELECT count(*) FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'leads_fts_%'` is 3, and
     `SELECT count(*) FROM leads` equals `SELECT count(*) FROM leads_fts_docsize` (the rebuilt index covers every
     lead);
   - U0 and the `id=1` admin count are unchanged, and `PRAGMA integrity_check` is `ok`. Booting in role mode
     rewrites no role.
7. **The restore works**, which is what every rollback below relies on, on the copy and with it stopped. Restore
   the copy from the backup §6 step 2 made of it (the same commands as the image rollback's step 2 in "Release 2: rollback", with
   `philo-scratch` for the data volume and that backup file), then boot `"$R1_IMG"` with release 1's identity lines in
   their own file (`grep '^PHILO_OIDC_' /<deploy dir>/philo-ol.env.public.r1 > "$D/identity-r1.env"`, in place of
   `identity.env`). The wait reports `running healthy`, the boot log's identity line ends `, one account`, and after
   stopping it the migration line is `14|1795723669355` and `PRAGMA integrity_check` is `ok`.
8. *(Removed: 0014's in-place reversal. Since 0015 and 0016 rewrite every lead and the search index, the way back is
   the restore in step 7.)*
9. **`id=1` stays admin on sign-in**, by the code path, since no OL Auth token reaches the copy: `id=1` is already
   bound, so its token finds it by subject (`findOrProvisionAccount` in `external-idp.ts`), and with `philo:admin`
   `confirmRole` keeps `admin` and refreshes the confirmation. Only a PWA token without `philo:admin` demotes it, which
   is why the maintainer must hold `philo-admins` first. The live check is the upgrade's steps 3 and 5.
10. **Delete the copy straight away** with §6 step 10, then `rm "$D/today.env" "$D/identity-r1.env"`.

### Release 2: the upgrade

1. **Back up to a named file and verify it, right before the swap.** Philo keeps everything, uploaded files
   included, in one SQLite database (`philo.db`; attachments are rows of `lead_attachment_blobs`) plus two key files
   in the data directory, so this one backup is the rollback. It is CUTOVER §7 step 2's online backup, with release
   2's directory and file name (production keeps running, and SQLite's `.backup` is safe on a live database). Take it
   as late as possible: leads that arrive between it and a restore are not in it.
   ```sh
   . ~/philo-release2-<date>/vars.sh
   ( umask 077; mkdir -p "$D/prerelease2" )
   docker run --rm -v <data volume>:/data -v "$D/prerelease2":/backup alpine sh -c \
     'apk add --no-cache sqlite >/dev/null &&
      sqlite3 /data/philo.db ".backup /backup/philo-prerelease2.db" &&
      cp /data/oidc-signing-key.json /data/vapid-keys.json /backup/ &&
      sqlite3 -readonly /backup/philo-prerelease2.db "PRAGMA integrity_check;
        SELECT count(*), max(created_at) FROM __drizzle_migrations;
        SELECT count(*) FROM leads; SELECT count(*) FROM lead_attachments;"'
   cp -p /<deploy dir>/compose.yaml /<deploy dir>/philo-ol.env.public /<deploy dir>/philo-ol.env "$D/prerelease2/"   # env holds the secret: never print it
   ( cd "$D/prerelease2" && sha256sum * > ../prerelease2.sha256 && ls -l )   # sizes only into the log
   ```
   Expect `ok`, then `14|1795723669355` (release 1's last migration; anything else is a stop), then the lead and
   attachment counts: write them to the log as **L0** and **F0**. Copy the directory and `prerelease2.sha256` off the
   host as §7 step 2 does, and check the copy with `sha256sum -c` there. **No backup, or any check failing, is a
   stop**: release 2 has no other way back.
2. **Swap the container**, as §7 steps 3–4 do, so there is never a second writer. Intake is down from the stop until
   the wait passes.
   - **`docker run` launch:** stop release 1's container, check it, and set it aside for the image rollback:
     ```sh
     . ~/philo-release2-<date>/vars.sh
     docker stop <philo container>
     [ "$(docker inspect --format '{{.Config.Image}}' <philo container>)" = "$R1_IMG" ] &&
       docker rename <philo container> <philo container>-r1 &&
       docker update --restart=no <philo container>-r1
     ```
     If the check fails, stop: run `docker start <philo container>` and the bounded wait, and tell the maintainer.
     Otherwise start the new container under the **original name** with release 1's launch exactly as recorded
     (§3, with §7 step 4's `--env-file /<deploy dir>/philo-ol.env`), changing only the image to `"$IMG"`. Same
     volume, ports, restart policy and network. The env file now holds release 2's lines.
   - **Compose launch:** don't rename. Copy the compose file to `compose.yaml.r1` next to it, check that release 1's
     image is still present (`docker image inspect "$R1_IMG" >/dev/null && echo ok`), and run no
     `docker image prune` until release 2 is staying. Edit only `image:` in the compose file, to the `IMG` value
     from `vars.sh` typed out, then `docker compose up -d` with the project and file recorded in §3. Compose stops
     the old container before it creates the new one.

   The first boot applies 0014–0021 before it listens. It logs nothing for that, and a failure there fails the
   boot, with none of them left behind (one transaction, as §8 R2 explains). After it turns healthy, the migration
   line (read-only, with the helper) is `22|1796575130008`, and `SELECT count(*) FROM conversion_connections` is 0. Then the bounded wait:
   `sh "$D/wait.sh" <philo container>`. If it fails, read only
   `docker logs <philo container> 2>&1 | grep -iE 'error|config'`, under the data rules, and go to the image
   rollback below.
3. The maintainer signs in to the PWA through OL Auth. Check: the top bar shows the bell, the app switcher (with the
   Philo tile current) and the shared account menu, and not Philo's own; Server settings is reachable from the
   account menu (so `id=1` is an admin); the theme picked in the shared menu sticks after a reload; an existing API
   key answers 200 (`curl -s -o /dev/null -w '%{http_code}\n' -H 'Authorization: Bearer <key>'
   https://philo.oberonlogistics.com/api/v1/funnels`, or any read the key may make); `/sign-out` signs out.
4. The browser console on a signed-in page shows no `Content-Security-Policy` violation and no "Philo: the host
   script failed" line.
5. A second person from `philo-users` signs in and gets a user's view (no Server settings).
6. An agent connects: the maintainer adds Philo's `/mcp` (`https://philo.oberonlogistics.com/mcp`) to an MCP client
   that registers itself (Claude Code, for example), signs in through OL Auth, and lists leads. The `/mcp` metadata
   (`/.well-known/oauth-protected-resource/mcp`) advertises `philo:user philo:admin offline_access`.
7. `scripts/health-check.sh` and one test lead, with the maintainer's OK.

### Release 2: rollback

The image is compatible with release 1's env, so most rollbacks are an env change on the same image. Removing the
role scopes once release 2 has created accounts is the exception: it needs the account check and may need a data
step (below). Prefer the narrowest rollback that fixes the trouble.

**An env change means recreating the container.** Docker reads `--env-file` only when it creates a container, so
`docker restart` keeps the old env. Each env rollback below edits `/<deploy dir>/philo-ol.env.public`, rebuilds
`philo-ol.env` with §5's secret command, and then recreates on the same image:

- **`docker run` launch:**
  ```sh
  . ~/philo-release2-<date>/vars.sh
  docker stop <philo container>
  [ "$(docker inspect --format '{{.Config.Image}}' <philo container>)" = "$IMG" ] && docker rm <philo container>
  ```
  If the check fails, stop: that is not the container upgrade step 2 started. Otherwise start it again under the
  original name with upgrade step 2's launch (image `"$IMG"`). Leave `<philo container>-r1` alone.
- **Compose launch:** `docker compose up -d --force-recreate` with the project and file recorded in §3.

Then the bounded wait, `sh "$D/wait.sh" <philo container>`. If it fails, go to the image rollback.

- **Chrome trouble only:** remove the five chrome lines, all together (`PHILO_WEB_HOST_CONFIG`,
  `PHILO_WEB_HOST_TOKEN_RESOURCES` and `PHILO_WEB_ASSET_ORIGINS` without `PHILO_WEB_HOST_SCRIPT_URL` are a startup
  error; `PHILO_WEB_CONNECT_ORIGINS` alone is harmless but no longer needed), and recreate. Philo's own menu is back
  and the policy is release 1's.
- **Agent trouble only:** remove `PHILO_OIDC_AGENT_CLIENT_IDS` and recreate. Self-registered agents are refused from
  the next request; API keys keep working.
- **Roles trouble: fix it at OL Auth first, with the scopes still on.** Someone removed from both roles is refused
  (`insufficient_scope`) from their first token without a Philo scope, in the PWA and through agents, and their stored
  role lapses after 30 days, which is when their API keys stop. To cut someone off at once, deactivate them as
  offboarding (below) does. A wrong role is corrected by changing the OL Auth role and signing in again.
- **Roles trouble that OL Auth can't fix:** the env change removes the three `PHILO_OIDC_*_SCOPE` lines, together
  (one without the other is a startup error), and `PHILO_OIDC_AGENT_CLIENT_IDS` (`*` needs both scopes). The boot
  line then ends `, one account` again. **That alone does not shut out accounts created on release 2.** In
  one-account mode a subject that is already bound still signs in with the role stored on its account, its API keys
  keep working, scopes are ignored and the 30-day rule is off (`findOrProvisionOnlyAccount` in `external-idp.ts`,
  `hasAccess` in `access.ts`). Another `philo-admins` member would stay admin indefinitely. And one-account mode never
  promotes, so an `id=1` demoted on release 2 would leave nobody able to reach Server settings.

  So the accounts release 2 created are deactivated as well, by the **`disabled_at` data step**, with the container
  stopped. A rollback doesn't use the people API: the container is stopped for the env change anyway, so the data
  step costs no extra downtime, and it deletes nothing. Both images refuse a disabled account everywhere: `hasAccess`
  (`access.ts`) refuses its API keys and push, and its OL Auth tokens are refused too, with `403 account_disabled`
  while the role scopes are on (`verifyExternalToken`) and as unauthenticated in one-account mode
  (`findOrProvisionOnlyAccount` passes the row through `hasAccess`). That code is the same in release 1 (`1041266`)
  and release 2. Because nothing is deleted, the undo below brings back their sign-in **and** their keys. The API's
  deactivation, which deletes keys and tokens for good, is for offboarding only. Do it in this order, and start the
  container only at the end:

  1. **Stop.** `docker stop <philo container>` (under Compose, `docker compose stop` with §3's project and file).
     Check it is the container upgrade step 2 started:
     `docker inspect --format '{{.Config.Image}}' <philo container>` prints the `IMG` value from `vars.sh`.
     Otherwise stop and ask.
  2. **The account check**, read-only, with the container stopped:
     ```sh
     docker run --rm -v <data volume>:/data alpine sh -c 'apk add --no-cache sqlite >/dev/null && sqlite3 -readonly /data/philo.db "
       SELECT count(*) FROM users WHERE id = 1 AND role = '\''admin'\'' AND disabled_at IS NULL;
       SELECT count(*) FROM users WHERE id <> 1 AND disabled_at IS NULL;
       SELECT count(*), max(created_at) FROM __drizzle_migrations;" && chown -R 1000:1000 /data'
     ```
     Write the three lines to the log. The first is **A**, the second **N**, and the third must be
     `22|1796575130008`, release 2's last migration (0021; anything else: stop and ask). A doesn't read
     `role_confirmed_at`, and needn't: one-account mode ignores the 30-day rule, so a lapsed `id=1` works again after
     step 5.
     - **A is 1 and N is 0:** no data step. Go to step 5.
     - **A is 1 and N is more than 0:** steps 3 and 4 (the gate, then the disabling write).
     - **A is 0:** `id=1` was demoted, most likely by a sign-in without `philo-admins`. Prefer the OL Auth fix while
       the scopes are still on: start the container again unchanged (`docker start <philo container>`, or
       `docker compose start`, then the bounded wait), have the maintainer add `philo-admins` and sign in to the PWA,
       which sets admin again (`confirmRole`), and then start over at step 1. Only if that can't be done, steps 3
       and 4: the gate, then the admin write (and the disabling write too, if N is more than 0).
  3. **The OK and a backup.** Nothing in step 4 runs without both:
     - **The maintainer's explicit OK**, given after they hear the consequence: N accounts (say the number) can't sign
       in, and their API keys, agents and push stop, until the undo below; nothing is deleted, and the undo brings
       all of it back. For the admin write: `id=1` becomes an admin again. The OK covers the undo too. Write the OK
       and its time to the log.
     - **A fresh, named backup**, copied off the host: upgrade step 1's block with `prerelease2` and
       `philo-prerelease2.db` replaced by `rollback-<HHMM>` and `philo-rollback-<HHMM>.db`. Expect `ok`, write the
       count to the log, and copy the three files off the host as there. `prerelease2` doesn't do: it predates every
       account release 2 made.
  4. **The data step**, with the container still stopped. Each write prints a count. If it prints anything other
     than the count named here, stop: the UPDATE has already committed, so restore step 3's backup
     (DEPLOYMENT.md § Restoring the online backup, with the container stopped), or ask.
     - **The admin write**, only if A is 0 and OL Auth can't fix it. It prints `1`:
       ```sh
       docker run --rm -v <data volume>:/data alpine sh -c 'apk add --no-cache sqlite >/dev/null && sqlite3 -bail /data/philo.db "
         UPDATE users SET role = '\''admin'\'' WHERE id = 1;
         SELECT changes();" && chown -R 1000:1000 /data'
       ```
     - **The disabling write**, if N is more than 0. Write down `date +%s%3N` as **T1**, run this, then write down
       `date +%s%3N` as **T2**. It prints N:
       ```sh
       docker run --rm -v <data volume>:/data alpine sh -c 'apk add --no-cache sqlite >/dev/null && sqlite3 -bail /data/philo.db "
         UPDATE users SET disabled_at = CAST(unixepoch('\''subsec'\'') * 1000 AS integer) WHERE id <> 1 AND disabled_at IS NULL;
         SELECT changes();" && chown -R 1000:1000 /data'
       ```
       `disabled_at` is milliseconds (`timestamp_ms` in `schema.ts`; migration 0013 writes `role_confirmed_at` the
       same way). Write T1, T2 and N to the log.
  5. **The env change and the start.** Edit the env and rebuild it, as above. Then, under `docker run`,
     `docker rm <philo container>` (step 1 checked it) and start it with upgrade step 2's launch; under Compose,
     `docker compose up -d --force-recreate`. Then the bounded wait, and the boot line
     (`docker logs <philo container> 2>&1 | grep -E '^  identity'`) ends `, one account`.

  **Undo it** once the scopes are back on (the env change reverted and the container recreated, as above). It runs
  under step 3's OK, which covered it, with a new backup (step 3's block, a new `<HHMM>`) and the container stopped:
  `UPDATE users SET disabled_at = NULL WHERE id <> 1 AND disabled_at BETWEEN <T1> AND <T2>; SELECT changes();`
  prints N, with step 4's rule for anything else. Run it as the rollback ran its write: step 1's stop (with its image
  check), the new backup, the SQL inside step 4's `docker run … sqlite3 -bail … && chown` wrapper, then
  `docker start <philo container>` (or `docker compose start`) and the bounded wait. The bounds leave out anyone offboarded before T1. Nobody can be
  offboarded between T1 and the undo (see "Release 2: offboarding"), so no one else is caught. Their
  sign-in, keys and push are back as they were. A reactivation through the API (`{"disabled":false}`) does the same
  for one account, since the data step deleted nothing.
- **The image itself fails**, or upgrade step 2's wait failed: back to release 1's image, env and container. Release
  1's image runs one-account mode too, so the accounts need the same check.
  1. **Stop.** `docker stop <philo container>` (under Compose, `docker compose stop`). This also stops a
     crash-looping container.
  2. **Restore the named backup.** With the container stopped (`docker inspect --format '{{.State.Running}}'
     <philo container>` prints `false`), set the release-2 database aside, unread, and put upgrade step 1's backup in
     its place. This replaces 0014–0021, every account release 2 created and anything written since the backup, so
     the account check and data step of the roles rollback aren't needed here:
     ```sh
     . ~/philo-release2-<date>/vars.sh
     ( umask 077; mkdir -p "$D/failed-release2" )
     ( cd "$D/prerelease2" && sha256sum -c ../prerelease2.sha256 )                     # all OK, or stop
     docker run --rm -v <data volume>:/data -v "$D/prerelease2":/backup:ro -v "$D/failed-release2":/keep \
       alpine sh -c 'apk add --no-cache sqlite >/dev/null &&
         sqlite3 "file:/backup/philo-prerelease2.db?immutable=1" "PRAGMA integrity_check" | grep -qx ok &&
         for f in philo.db philo.db-wal philo.db-shm; do [ ! -e /data/$f ] || mv /data/$f /keep/; done &&
         cp /backup/philo-prerelease2.db /data/philo.db &&
         cp /backup/oidc-signing-key.json /backup/vapid-keys.json /data/ &&
         chown -R 1000:1000 /data &&
         sqlite3 -readonly /data/philo.db "PRAGMA integrity_check;
           SELECT count(*), max(created_at) FROM __drizzle_migrations;
           SELECT count(*) FROM leads; SELECT count(*) FROM lead_attachments;"'
     ```
     The backup is read with `immutable=1`, not `-readonly`: it is a WAL-mode database on a read-only mount, and
     `sqlite3 -readonly` fails there with `unable to open database file`, because it needs to create the `-shm` file.
     The 2026-12-06 rehearsal hit exactly that. Expect `ok`, `14|1795723669355`, then L0 and F0 from upgrade step 1. Anything else: stop and tell the
     maintainer, and start nothing. `$D/failed-release2` holds the release-2 database: leads that came in after the
     backup are only there (and in the staff new-lead emails). Don't read it under §1's data rules; the maintainer
     decides how to recover them, and it is deleted with the backups under D3.
  3. **Release 1's env files** back, from the copies:
     ```sh
     . ~/philo-release2-<date>/vars.sh
     install -m 600 -p /<deploy dir>/philo-ol.env.public.r1 /<deploy dir>/philo-ol.env.public
     ```
     Rebuild `philo-ol.env` from it with §5's secret command, then
     `cmp -s /<deploy dir>/philo-ol.env /<deploy dir>/philo-ol.env.r1 && echo same` prints `same`. If it doesn't,
     the secret has changed since release 1 (`<philo container>-r1` still holds the old one): stop and tell the
     maintainer.
  4. **Release 1's container** back:
     - **`docker run` launch:** check both names, then swap them back:
       ```sh
       . ~/philo-release2-<date>/vars.sh
       [ "$(docker inspect --format '{{.Config.Image}}' <philo container>)" = "$IMG" ] && docker rm <philo container>
       [ "$(docker inspect --format '{{.Config.Image}}' <philo container>-r1)" = "$R1_IMG" ] &&
         docker rename <philo container>-r1 <philo container> &&
         docker update --restart=<the policy recorded in §3> <philo container> &&
         docker start <philo container>
       ```
       If either check fails, stop.
     - **Compose launch:** put `compose.yaml.r1` back in place of the compose file and `docker compose up -d` with
       the project and file recorded in §3.

     Then the bounded wait, `sh "$D/wait.sh" <philo container>`. Check that
     `docker inspect --format '{{.Config.Image}}' <philo container>` prints the `R1_IMG` value and that the boot line
     ends `, one account`. If the wait fails, stop and tell the maintainer.

  **After the restore**, check the way back is complete:
  ```sh
  . ~/philo-release2-<date>/vars.sh
  docker inspect --format '{{.Config.Image}} {{.State.Health.Status}}' <philo container>   # $R1_IMG healthy
  curl -s https://philo.oberonlogistics.com/version                                       # {"name":"philo","version":"0.7.0"}
  docker run --rm -v <data volume>:/data:ro <sqlite helper image> sqlite3 "file:/data/philo.db?mode=ro" \
    "SELECT count(*), max(created_at) FROM __drizzle_migrations; SELECT count(*) FROM leads;"   # 14|1795723669355, L0
  ```
  `R1_IMG` is release 1's pinned reference, today
  `ghcr.io/oberonlogistics/philo:ol-v0.7.0-1@sha256:6f47e9477cb4e7d9013ca4e480cce8fa26467404936ba72abd8dbccdc89094c9`.
  `/version` says `0.7.0` for both releases (DEPLOY.md §7), so the image check is the one that proves which runs.
  Then `scripts/health-check.sh` from the website repo: 0 failures. If release 2 is tried again later, it starts
  from upgrade step 1 with a new backup.

  **Further back, to stock 0.5.1**, only if release 1's image fails too: §8 R2 from its start. The restore left
  release 1's state (`14|1795723669355`), which is what its checks expect.

Then the upgrade's steps 3, 4 and 7 again: expecting Philo's own menu after a chrome, roles or image rollback, and the
shared chrome still after an agent-only one.

### Release 2: offboarding

To remove someone, an admin deactivates them through the people API, and the maintainer removes their roles at OL
Auth. Deactivation is immediate and permanent where it matters: it deletes their API keys, Philo-issued tokens and
push subscriptions for good, and refuses their OL Auth tokens from the next request (the people API above). Philo
keeps running, and intake isn't touched.

**Not during a rollback.** While a roles or image rollback's `disabled_at` data step is in effect (between its T1
and its undo), don't offboard anyone. Every other account is already disabled, so the API's deactivation writes
nothing and deletes no keys, and the undo would bring the person back with their keys. Record the offboarding as
**pending** in the log (the time and "pending", not the address), and tell the maintainer. Run it right after the
undo, as below. If the maintainer needs the person cut off at once during the rollback, they are already refused:
every account except `id=1` is disabled. Until the undo, removing their roles at OL Auth is enough.

1. **The OK and a backup.** Nothing in step 3 runs without both:
   - **The maintainer's explicit OK**, given after they hear the consequence: this person's API keys, tokens and push
     subscriptions are **deleted for good**. A reactivation restores sign-in only; they'd make new keys and
     re-connect their agents. Write the OK and its time to the log, not the address.
   - **A fresh, named backup**, copied off the host: upgrade step 1's block with `prerelease2` and
     `philo-prerelease2.db` replaced by `offboard-<HHMM>` and `philo-offboard-<HHMM>.db` (the online form, with
     production running). Expect `ok`, write the count to the log, and copy the three files off the host as there.
**Steps 2 and 3 are the maintainer's**, at their own terminal. `read` needs a person typing the address, and an
agent would have to put it back into argv or history. The agent prepares the commands and checks the outcome codes
they report.

2. **Find them.** Run the people API's checks first (`200`, then `409`), then this. `read` takes the address from
   the terminal, so it stays out of shell history:
   ```sh
   . ~/philo-release2-<date>/vars.sh
   P=https://philo.oberonlogistics.com/api/v1/users
   read -r E                     # type their address, then Enter
   F='[.users[] | select((.email | ascii_downcase) == ($e | ascii_downcase) and .id != 1)]'
   curl -s -H @"$D/admin-key.hdr" "$P" | jq --arg e "$E" "$F | length"                          # 1
   curl -s -H @"$D/admin-key.hdr" "$P" | jq --arg e "$E" "$F | map(select(.status == \"disabled\")) | length"   # 0
   ```
   Anything but `1`, then `0`, is a stop. `0` on the first line means no such account (or it is `id=1`, which can't
   deactivate itself). `1` on the second means they are already deactivated, most likely by a rollback's data step
   that hasn't been undone. Deactivating them again would write nothing and delete no keys (see "Not during a
   rollback" above), so tell the maintainer. Either way, run `unset E; rm "$D/admin-key.hdr"` and go no further.
3. **Deactivate them**, in the same shell:
   ```sh
   id=$(curl -s -H @"$D/admin-key.hdr" "$P" | jq --arg e "$E" "$F | .[0].id")
   [ "$id" != null ] && [ -n "$id" ] &&
     curl -s -o /dev/null -w '%{http_code}\n' -X PATCH -H @"$D/admin-key.hdr" \
       -H 'content-type: application/json' -d '{"disabled":true}' "$P/$id"                     # 200
   curl -s -H @"$D/admin-key.hdr" "$P" | jq --arg e "$E" "$F | map(select(.status == \"disabled\")) | length"   # 1
   unset E id; rm "$D/admin-key.hdr"
   ```
   No code printed (the guard found no id), any code but `200`, or a last count that isn't 1, is a stop. Write down
   `date +%s%3N` in the log as the offboarding time, not the address (no row content in the log).

Undo, if it was a mistake: the same `PATCH` with `{"disabled":false}`. That restores sign-in, not the deleted keys.

**Only if no admin can use the API**, the data step instead. First, with `sqlite3 -readonly` in the helper container,
`SELECT count(*) FROM users WHERE role = 'admin' AND disabled_at IS NULL AND id <> <their id>` must be at least 1. If
it is 0, this would leave no active admin: do the OL Auth fix first (`philo-admins` and a sign-in). The maintainer runs this
fallback at their own terminal, as with steps 2 and 3. They look up the id read-only (`SELECT id FROM users WHERE
lower(email) = lower('<address>')`, with a leading space so the command stays out of shell history), then disable by
that id. The agent never types the address. Intake is down from step 1 to step 4:

1. **Stop**, as the roles rollback's step 1 does.
2. **The OK and a backup**, as its step 3 does, before any write. The consequence to state: this one person can't
   sign in, and their keys, agents and push stop; nothing is deleted, and **any reactivation, the API's
   `{"disabled":false}` included, brings their keys back**.
3. **The write.** Write down `date +%s%3N` in the log as the offboarding time. Run the roles rollback's step 4
   disabling write with `WHERE email = '<their address, in lower case>' AND id <> 1 AND disabled_at IS NULL` in place
   of its `WHERE`. `SELECT changes()` must print 1, with step 4's rule for anything else. Unlike the API, this
   deletes nothing: their keys stay in the database, refused by `hasAccess` while `disabled_at` is set. A later
   `PATCH` with `{"disabled":true}` doesn't delete them either, because the account is already deactivated. Write
   that in the log next to the time.
4. **Start it again unchanged**: `docker start <philo container>` (under Compose, `docker compose start`), then the
   bounded wait.

## Release 3 (replies by email, `ol-v0.8.0-1`)

**Draft.** An image-and-env upgrade on top of release 2, with six data migrations, `0022`–`0027` (see "Release 3:
the migrations it applies"), and Philo's own receiver for the leads' replies (ADR-0020). Like release 2, the way
back is a restore of the named pre-upgrade backup, not a reversal of a migration: 0022 rewrites the leads whose
`fields` hold UTM tags or click ids, filling their new `attribution`.
Intake is down only while the container is swapped (about a minute). Inbound mail needs three things outside the
image, each in its own section below: the listener's port, an MX record and a firewall rule, and the reply domain in
Server settings. This section records what ran on 2026-12-06; re-check it against the release's own commit before
using it again.

| | After release 2 | After release 3 |
|---|---|---|
| Image | `ol-v0.7.0-2` (`d15b68f`) | `ol-v0.8.0-1` (`6b5f31c`, `sha256:6c0129c6…`), version `0.8.0` |
| Data | 22 migrations (`22\|1796575130008`) | **The same volume**, migrated in place by `0022`–`0027` to 28 (`28\|1796583109691`) |
| Ports | `127.0.0.1:3000:3000` | Also `<internal IP>:25:2525`, the receiver (see "Release 3: the inbound SMTP listener") |
| Replies | Go to the funnel's reply-to | With a reply domain set, land on the lead's thread through `<token>@reply.oberonlogistics.com` |

### Release 3: cut and check the release

`ol-v0.8.0-1` points at `6b5f31c` (fork PR #44, the sync of upstream v0.8.0). From a checkout of the fork:

```sh
git fetch origin --tags
REL3_COMMIT=$(git rev-parse ol-v0.8.0-1^{commit})                                     # 6b5f31c609b2…
git merge-base --is-ancestor $REL3_COMMIT origin/main && echo on-main                     # on-main
git diff --name-only ol-v0.7.0-2 $REL3_COMMIT -- 'packages/server/drizzle/*.sql'           # exactly 0022_lead_attribution.sql … 0027_email_import.sql (6 files)
git ls-tree --name-only $REL3_COMMIT packages/server/drizzle/ | grep -c '\.sql$'           # 28
git show $REL3_COMMIT:packages/server/drizzle/meta/_journal.json | grep -c '"when": 1796583109691'   # 1 (0027's, the newest)
git show $REL3_COMMIT:package.json | grep '"version"'                                     # "version": "0.8.0"
```

If the diff lists anything but `0022_lead_attribution.sql`, `0023_follow_up_digest.sql`, `0024_lead_messages.sql`,
`0025_inbound_replies.sql`, `0026_approve_before_send.sql` and `0027_email_import.sql`, or the newest journal entry
is not 0027's, stop: this section, its rehearsal and its rollback were written for exactly those. A later release
that adds other migrations is covered by its own section below (for example "Release 5" for `ol-v0.10.0-1`), with
its own cut-and-check, rehearsal and rollback. Follow that section instead; if the release you are deploying adds
migrations and has no section here yet, stop and write one before the window.

### Release 3: as run on 2026-12-06

All times CT. The working directory was `~/philo-release3-20261206`, set up like release 2's (`vars.sh` with `IMG`,
`R2_IMG`, the helper image `H`, `INT`, and `PRE='22|1796575130008'` / `POST='28|1796583109691'`; `wait.sh` copied
from release 2's). Its `log.md` is the record below.

- **5:23–5:25 PM:** the rehearsal on a copy passed every check below, the restore included.
- **5:25 PM:** upgrade step 1's backup: integrity `ok`, `22|1796575130008`, 28 leads, 0 attachments, 7 files hashed.
- **5:26:09–5:26:54 PM:** the swap, healthy after 45 s.
- **5:37 PM:** post-checks: `v0.8.0` healthy, `28|1796583109691`; both intake forms answered `204` to the preflight and
  `422` (the log keeps the codes, not the requests); sign-in redirected (`302`) with no `invalid_scope`; `/mcp` answered `401` with its
  protected-resource metadata; `scripts/health-check.sh` had 0 failures. A throwaway funnel and lead got the
  acknowledgement and notification emails, an attachment, a `send_message` that was delivered and a Notify post, and
  were then deleted. Inbound was still blocked: no MX, no firewall rule, no reply domain.
- **5:43 PM:** the firewall rule `<firewall rule>` created and the `<tag>` tag added to `<vm>`.
- **5:54 PM:** the MX record for `reply.oberonlogistics.com`.
- **5:55–5:56 PM:** the reply domain set by stopping Philo and writing the setting into the database (47 s down; see
  "Release 3: setting the reply domain" for why that is not the way to do it again). A copy of the database was
  taken first, to `pre-replydomain/`.
- **5:58 PM:** inbound checks: a reply was threaded onto its lead with its attachment, and mail to `inbox@` was filed
  as unmatched. The test funnel, lead and unmatched mail were deleted.
- **6:26 PM:** the receiver's own certificate (`PHILO_SMTP_TLS_CERT` / `PHILO_SMTP_TLS_KEY`, below) after a backup
  to `pre-tlsfix/` (4 files); healthy after 44 s.

Not every step left a record. See the PR that added this section for what is still marked TODO.

### Release 3: the migrations it applies

The first boot applies these in one transaction (§8 R2), so a failed boot leaves all of them or none. The `when`
values are from `packages/server/drizzle/meta/_journal.json`.

| Migration | `when` | What it does |
|---|---|---|
| `0022_lead_attribution` | `1796576090016` | Adds `leads.attribution` (`'{}'`, `CHECK (json_valid(attribution))`), then **backfills** it for every lead whose `fields` hold UTM tags or click ids, under intake's caps (ADR-0018). Not searched: the FTS index and its triggers are untouched |
| `0023_follow_up_digest` | `1796576420820` | Adds `users.follow_up_digest` (default true) |
| `0024_lead_messages` | `1796579006979` | Adds the empty `lead_messages` table (email to and from a lead, cascading on lead delete) with its lead, queue and unique `message_id` indexes |
| `0025_inbound_replies` | `1796580255462` | Adds `lead_messages.in_reply_to`, `auto` and `flags` (`'[]'`), and `leads.last_reply_at` and `leads.reply_token`, with an index on `last_reply_at` and a unique index on `reply_token` |
| `0026_approve_before_send` | `1796582033985` | Adds `lead_messages.approved_by` and `approved_at`, and `pipelines.approval` (default `'off'`) |
| `0027_email_import` | `1796583109691` | Adds the empty `held_attachments` table (attachments held with an imported or unmatched message, cascading on message delete) and its index |

Only 0022 rewrites existing rows, and only the leads that carry those fields. Approval before sending stays off on
every funnel (`approval` defaults to `'off'`). `conversion_connections` is untouched: production had one connection,
disabled, before and after (`1|0`).

### Release 3: settings it adds or changes

- **`PHILO_SMTP_LISTEN=0.0.0.0:2525`**, added to both `philo-ol.env.public` and `philo-ol.env`. Unset, Philo sends but
  doesn't receive. The container runs as a non-root user, so it listens above 1024 and the host publishes port 25 to
  it (next section).
- **`PHILO_SMTP_TLS_CERT=<cert mount>/cert.pem` and `PHILO_SMTP_TLS_KEY=<cert mount>/key.pem`**, added at 6:26 PM, set
  together (boot fails with only one). Unset, the receiver offers a built-in self-signed pair for STARTTLS. On
  production they name a self-signed certificate for `philo.oberonlogistics.com` with `reply.oberonlogistics.com` as
  a second name, valid until 2036, from a directory under `<deploy dir>` (owned by the container user, owner-only
  perms), mounted read-only as a second volume: `"<deploy dir>/<cert dir>:<cert mount>:ro"`. Never print the key.
- **`PHILO_WEB_HOST_SCRIPT_URL`**: the `?v=` bump from `ol-v0.7.0-2` to `ol-v0.8.0-1`, as in release 2.
- The rehearsal first checked that neither env file already set any `PHILO_ATTACHMENT_*` or `PHILO_SMTP_*`, and that
  outbound SMTP still offers STARTTLS (release 2's check, port 587). Either failing is a stop.

After the edit, compare the key names only, never the values:

```sh
diff <(sed -E 's/=.*//' /<deploy dir>/philo-ol.env.pre-r3) <(sed -E 's/=.*//' /<deploy dir>/philo-ol.env)   # only > PHILO_SMTP_LISTEN
```

On 2026-12-06 the certificate came later, so this diff showed only `PHILO_SMTP_LISTEN`. A repeat run that sets the
certificate in the same edit also shows `PHILO_SMTP_TLS_CERT` and `PHILO_SMTP_TLS_KEY`.

### Release 3: the inbound SMTP listener

```yaml
    ports: ["127.0.0.1:3000:3000", "<internal IP>:25:2525"]
```

Port 25 is published on `<vm>`'s **internal address only** (`$INT`, from `hostname -I | awk '{print $1}'`), to the
container's `2525`. The cloud provider forwards the external address's traffic to that internal address, so mail
from the internet reaches it. It is not `-p 25:2525` (all addresses), as upstream's
DEPLOYMENT.md shows, because the host MTA already listens on loopback port 25 for local mail. Leave the host MTA
alone: nothing in this release needs it changed.

Check it on the host:

```sh
ss -ltnp | grep -E ':25 '                         # $INT:25 docker-proxy, and loopback :25 the host MTA
docker logs <philo container> 2>&1 | grep -E '^  replies'   # replies:         receiving on 0.0.0.0:2525
```

With no reply domain set, the boot log also prints `note: no reply domain is set, so every recipient is refused`.
The receiver is still up then; it refuses every recipient during the SMTP conversation.

### Release 3: reply-domain prerequisites (the maintainer confirms each)

The business's own mail doesn't move. Only a subdomain's mail comes to Philo.

- [ ] **MX** for `reply.oberonlogistics.com` → `philo.oberonlogistics.com`, priority 10, in Cloudflare DNS (the `A`
  record for `philo.oberonlogistics.com` already points at `<vm>` and is not proxied). **The apex MX records stay
  Google Workspace's**; don't touch them. The reply domain needs no SPF or DKIM: the From address doesn't change.
- [ ] **Cloud firewall rule `<firewall rule>`**: ingress, `tcp:25`, source `0.0.0.0/0`, target tag `<tag>`. The tag
  is on `<vm>` only, so no other instance opens port 25.

Check both read-only:

```sh
curl -s -H 'accept: application/dns-json' 'https://cloudflare-dns.com/dns-query?name=reply.oberonlogistics.com&type=MX'   # "10 philo.oberonlogistics.com."
gcloud compute firewall-rules describe '<firewall rule>' --project <project> \
  --format='value(direction,allowed,sourceRanges.list(),targetTags.list(),disabled)'      # INGRESS tcp 25 0.0.0.0/0 <tag> False
gcloud compute instances list --project <project> --filter='tags.items=<tag>' --format='value(name,tags.items.list())'   # <vm> only
```

Pass `--project` on each command; never `gcloud config set`.

### Release 3: setting the reply domain

**The supported way is the settings page:** sign in as an admin, open Server settings → Email → **Replies**, and set
**Reply domain** to `reply.oberonlogistics.com`. The card says `The receiver is running: replies to emails from
Philo come back to the lead.` once both are in place. No restart is needed (from the code; not yet tried on production). The receiver reads the reply domain from
the settings for each message (`packages/server/src/inbound/receiver.ts`). From then on every email to a lead carries
`Reply-To: <token>@reply.oberonlogistics.com`, and mail to `inbox@reply.oberonlogistics.com` goes to the review queue
unless it replies to something Philo sent.

**Don't repeat the 2026-12-06 method.** That night the reply domain was written straight into `philo.db` with
Philo stopped (47 s of downtime), because the run had no signed-in browser and the MCP server has no tool for the
email settings. Use it again only if there is no other way, and then only with the maintainer's OK, a named backup
first and Philo stopped for the write.

### Release 3: rehearse on a copy

Release 2's rehearsal again, with release 3's `vars.sh`. The copy is scrubbed before its first boot so it can't send
mail, push or call a webhook: `DELETE FROM settings WHERE key LIKE 'email.%'; DELETE FROM push_subscriptions;
DELETE FROM webhooks;`. The copy runs as `philo-scratch` on its own volume (the scratch run checks that it isn't the
data volume) on `<scratch port>`.

1. **Before the first boot:** `PRAGMA integrity_check` is `ok`; the migration line is `22|1796575130008`; write
   down **U0** (users), the `id=1` admin count, **L0** (leads) and `conversion_connections` as `count|enabled`.
2. **Boot `"$IMG"` with the listener**, exactly as production will run it:
   `-e PHILO_SMTP_LISTEN=0.0.0.0:2525 -p "$INT:25:2525"`. This works only before the swap, while production has
   nothing on `$INT:25`. The wait reports `running healthy` (32 s on 2026-12-06). Then an SMTP probe to `$INT:25`:
   `EHLO`, whether it offers STARTTLS, and the answer to `RCPT TO:<inbox@reply.oberonlogistics.com>`. The scrubbed
   copy has no reply domain, so by the code every recipient is refused. The probe prints its answers; it is not a
   stop, and 2026-12-06's answers weren't kept in the log.
3. **After stopping it**, 0022–0027 have applied and nothing else changed:
   - `SELECT count(*)||'|'||max(created_at) FROM __drizzle_migrations` is `28|1796583109691`;
   - `SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN ('lead_messages','held_attachments')` is 2,
     and both tables have 0 rows;
   - `SELECT count(*) FROM pragma_table_info('leads') WHERE name IN ('attribution','last_reply_at','reply_token')` is 3;
   - `SELECT count(*) FROM pragma_table_info('lead_messages') WHERE name IN ('in_reply_to','auto','flags','approved_by','approved_at')` is 5;
   - `users.follow_up_digest` and `pipelines.approval` exist (`1|1`), and `SELECT count(*) FROM pipelines WHERE approval<>'off'` is 0;
   - `conversion_connections` is unchanged and none is enabled;
   - `SELECT count(*) FROM leads WHERE json_valid(attribution)` is L0;
   - `SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name LIKE 'leads_fts_%'` is 3, and the leads count
     equals `leads_fts_docsize`'s;
   - U0, the `id=1` admin count and L0 are unchanged; `PRAGMA integrity_check` is `ok` and `PRAGMA foreign_key_check`
     prints nothing.
4. **The restore works:** restore the copy from its backup (release 2's restore, which opens the backup with
   `immutable=1`), scrub it again, boot `"$R2_IMG"`, and after stopping it the migration line is `22|1796575130008`,
   the leads count is L0 and `PRAGMA integrity_check` is `ok`.
5. **Delete the copy** and its volume straight away.

Any check in steps 1, 3 and 4 failing is a stop. All of them passed on 2026-12-06.

### Release 3: the upgrade

1. **Back up to a named file and verify it, right before the swap:** release 2's upgrade step 1 with `prerelease3`
   and `philo-prerelease3.db`, reading the backup with `file:…?immutable=1`. Copy `compose.yaml`,
   `philo-ol.env.public`, `philo-ol.env` and `<deploy dir>/philo.env` beside it, and hash all seven files into
   `prerelease3.sha256`. Expect `ok`, `22|1796575130008`, then the lead and attachment counts (L0, F0) and
   `conversion_connections`. No backup, or any check failing, is a stop.
2. **Swap the container** (Compose launch). Check that production runs `"$R2_IMG"` and that both images are present.
   Keep `compose.yaml.r2`, `philo-ol.env.public.pre-r3` and `philo-ol.env.pre-r3` beside the originals, with
   owner-only perms and their times kept. Edit `image:` to `"$IMG"` and `ports:` to the line above, make the env changes in "Release 3: settings
   it adds or changes", and run `docker-compose -p philo -f compose.yaml up -d`. Then the bounded wait.
3. **The post-boot check**, read-only with the helper: the migration line is **`28|1796583109691`**,
   `conversion_connections` is unchanged, `lead_messages` is 0, no funnel has approval on, there are 3 FTS triggers,
   and `PRAGMA integrity_check` is `ok`. `ss -ltn` shows `$INT:25`. Anything else goes to the rollback.
4. **Post-checks**, as listed in "as run" above, with `scripts/health-check.sh` at 0 failures.
5. **Inbound**, once the prerequisites and the reply domain are in place: a reply to a test lead's email lands on its
   thread with its attachment, and the test data is deleted.

### Release 3: rollback

Restore `prerelease3/philo-prerelease3.db` with release 2's image rollback (`immutable=1` check, the release-3 DB
set aside unread), put back `compose.yaml.r2` and the `.pre-r3` env files, and start `"$R2_IMG"`. Without
`PHILO_SMTP_LISTEN` and the port, nothing listens on port 25: senders can't deliver to the reply domain and, after
their retries, bounce.
Leads and replies that arrived after the backup are lost. Only the restore and an `ol-v0.7.0-2` boot on it were
rehearsed; a production rollback of release 3 has not been run.

### Release 3: health check

`oberon/scripts/health-check.sh` is a copy of the website repository's `scripts/health-check.sh` at
oberonlogistics-web `b7a7580` (2026-12-06), so this runbook has the version that matched the site on the release
date. It includes the careers page's title check (`check "$base/jobs.html" "Careers | Oberon Logistics"`). It only
reads: `GET`s and a CORS preflight (`OPTIONS`) for each intake URL, no form post. The website repository's copy
stays the one to run; refresh this copy when that one changes.

## Release 5 (send-once conversions, per-funnel From, saved views, `ol-v0.10.0-1`)

**Draft.** An image-only upgrade on top of release 4, with three data migrations, `0028`–`0030` (see "Release 5:
the migrations it applies"). No env key, port or mount changes; the only setting that moves is the `?v=` bump. Like
releases 2 and 3, the way back is a restore of the named pre-upgrade backup (DEPLOY.md §6 R2, "Otherwise" path;
DEPLOY.md §7's "with one, §6 R2 applies"), not a reversal of a migration: `0029` drops
`conversion_connections.send_contact`, which `ol-v0.9.0-1` still reads. Intake is down only while the container is
swapped (45 s on 2026-12-07). This section records what ran on 2026-12-07; re-check it against the release's own
commit before using it again.

Release 4 (`ol-v0.9.0-1`, `ee73a64`, upstream v0.9.0) added no migrations and has no section here: it was an image
swap and `?v=` bump that left the migration line at `28|1796583109691`.

| | After release 4 | After release 5 |
|---|---|---|
| Image | `ol-v0.9.0-1` (`ee73a64`, `sha256:aae00fb6…`), version `0.9.0` | `ol-v0.10.0-1` (`a9e0a76`, `sha256:dfd04017…`), version `0.10.0` |
| Data | 28 migrations (`28\|1796583109691`) | **The same volume**, migrated in place by `0028`–`0030` to 31 (`31\|1796695929911`) |
| Conversions | `send_contact` on each connection | `contact_fields` per connection (`["email","phone"]` where `send_contact` was 1, `[]` where it was 0), plus a send-once ledger and an ad opt-out list |
| MCP | 62 tools | 69 tools |
| Health | `/version` reports `0.9.0` | `/version` reports `0.10.0` |

### Release 5: cut and check the release

`ol-v0.10.0-1` points at `a9e0a76` (fork PR #48, the sync of upstream v0.10.0, plus #49). From a checkout of the
fork:

```sh
git fetch origin --tags
REL5_COMMIT=$(git rev-parse ol-v0.10.0-1^{commit})                                    # a9e0a7600630…
git merge-base --is-ancestor $REL5_COMMIT origin/main && echo on-main                     # on-main
git diff --name-only ol-v0.9.0-1 $REL5_COMMIT -- 'packages/server/drizzle/*.sql'          # exactly 0028_funnel_from_address.sql … 0030_saved_views.sql (3 files)
git ls-tree --name-only $REL5_COMMIT packages/server/drizzle/ | grep -c '\.sql$'           # 31
git show $REL5_COMMIT:packages/server/drizzle/meta/_journal.json | grep -c '"when": 1796695929911'   # 1 (0030's, the newest)
git show $REL5_COMMIT:package.json | grep '"version"'                                     # "version": "0.10.0"
```

If the diff lists anything but `0028_funnel_from_address.sql`, `0029_conversion_send_once.sql` and
`0030_saved_views.sql`, or the newest journal entry is not 0030's, stop: this section, its rehearsal and its rollback
were written for exactly those.

### Release 5: as run on 2026-12-07

All times ET. The working directory was a fresh `<working dir>` beside release 4's, set up like release 3's: `vars.sh` with `IMG` (the new tag and digest), `R4_IMG` (the running one), the helper image `H`,
and `PRE='28|1796583109691'` / `POST='31|1796695929911'`; `wait.sh` and the identity env copied from release 4's.
A small `fp.sh` hashes the config rows (webhooks, conversion connections, settings, funnels) so the run can show they
didn't change without printing any value. Its `log.md` on the host is the record; real names, paths and addresses
stay there, not here.

- **Before the backup, the same evening:** the rehearsal on a copy passed every check below, the restore and an
  `ol-v0.9.0-1` boot on it included. The copy was deleted straight after.
- **Right before the swap:** upgrade step 1's backup: integrity `ok`, `28|1796583109691`, 34 leads, 0 attachments,
  conversion connections `1|1`, 2 funnels, 1 webhook, 7 files hashed, `sha256sum -c` ok. A second copy was taken
  off the host and verified against the same hashes.
- **10:27:22–10:28:07 PM:** the swap, healthy after 45 s.
- **After the swap:** the post-boot check and post-checks below all passed: `31|1796695929911`, config fingerprints
  unchanged, `scripts/health-check.sh` 86 OK / 0 failed, 69 MCP tools. A throwaway funnel and lead (an internal
  inbox, no consent key, no phone) got the acknowledgement and a delivered `send_message`, and an inbound reply on
  the listener was threaded onto it; both were then deleted, leaving production at 34 leads and 2 funnels.

### Release 5: the migrations it applies

The first boot applies these in one transaction (§8 R2), so a failed
boot leaves all of them or none. The `when` values are from `packages/server/drizzle/meta/_journal.json`.

| Migration | `when` | What it does |
|---|---|---|
| `0028_funnel_from_address` | `1796693183756` | Adds `pipelines.from_address` (`''`, not null). Empty means the funnel keeps using the instance From address |
| `0029_conversion_send_once` | `1796694977303` | Adds the empty `conversion_sends` table (the send-once ledger, keyed on connection, lead and event, cascading on either delete) and the empty `conversion_suppressions` table (the ad opt-out list: kind and hash, unique together). Adds `conversion_connections.contact_fields` (default `["email","phone"]`), sets it to `[]` where `send_contact` was 0 (ADR-0023), then **drops `send_contact`** |
| `0030_saved_views` | `1796695929911` | Adds the empty `saved_views` table (owner and creator cascade / set null on user delete) and its owner index |

Only 0029 rewrites existing rows, and only `conversion_connections`. A connection that sent contact hashes keeps
sending both email and phone; one that sent none keeps sending none. No funnel gets a From address. Webhooks,
settings and funnels are untouched.

### Release 5: settings it adds or changes

- **`PHILO_WEB_HOST_SCRIPT_URL`**: the `?v=` bump from `ol-v0.9.0-1` to `ol-v0.10.0-1`, in both
  `philo-ol.env.public` and `philo-ol.env`, as in releases 2 and 3.
- **`image:`** in `compose.yaml`: `"$R4_IMG"` → `"$IMG"`. Ports, mounts and the receiver's certificate are unchanged.
- Nothing else. After the edit the key names are unchanged (compare names only, never values):

```sh
diff <(sed -E 's/=.*//' <deploy dir>/philo-ol.env.pre-r5) <(sed -E 's/=.*//' <deploy dir>/philo-ol.env) && echo "env keys unchanged"
```

Changes after the upgrade are product settings, made in the UI, not part of the release: unticking Phone on the Meta
connection's Ad tracking screen, or setting a funnel's From address (which needs the outbound relay allowed to send as
that address). Neither was changed on 2026-12-07.

### Release 5: rehearse on a copy

Release 3's rehearsal, with release 5's `vars.sh`. The copy is scrubbed before its first boot so it can't send mail,
push, call a webhook or send a conversion: `DELETE FROM settings WHERE key LIKE 'email.%'; DELETE FROM
push_subscriptions; DELETE FROM webhooks; UPDATE conversion_connections SET enabled=0;`. The copy runs as
`philo-scratch` on its own volume (the run checks that its mountpoint isn't the data volume's) on `<scratch port>`,
with no listener (release 5 doesn't change it).

1. **Before the first boot:** take an online backup of production into the working directory and copy it onto the
   scratch volume. Write down `conversion_connections` as `count|enabled|send_contact` (C0) before the scrub, then
   after it: `PRAGMA integrity_check` is `ok`, the migration line is `28|1796583109691`, and **U0** (users), **L0**
   (leads), **F0** (funnels), **M0** (`lead_messages`) and the config fingerprints (conversions, settings, funnels).
2. **Boot `"$IMG"`.** The wait reports `running healthy`; `curl /version` on the scratch port says `0.10.0`.
3. **After stopping it**, 0028–0030 have applied and nothing else changed:
   - `SELECT count(*)||'|'||max(created_at) FROM __drizzle_migrations` is `31|1796695929911`;
   - `SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN ('conversion_sends','conversion_suppressions','saved_views')`
     is 3, and all three have 0 rows;
   - `pipelines.from_address` exists, and `SELECT count(*) FROM pipelines WHERE from_address<>''` is 0;
   - `conversion_connections` has `contact_fields` and no `send_contact` (`0|1`), and the number of connections
     with `contact_fields='["email","phone"]'` equals C0's `send_contact` sum;
   - the conversion, settings and funnel fingerprints match step 1's;
   - U0, L0, F0 and M0 are unchanged; `PRAGMA integrity_check` is `ok` and `PRAGMA foreign_key_check` prints nothing.
4. **The restore works:** restore the copy from the step 1 backup, scrub it again, boot `"$R4_IMG"`, and after
   stopping it the migration line is `28|1796583109691`, `send_contact` is back on `conversion_connections` and
   `PRAGMA integrity_check` is `ok`.
5. **Delete the copy**, its volume and the rehearsal backup straight away.

Any check in steps 1, 3 and 4 failing is a stop. All of them passed on 2026-12-07, before the backup and swap.

### Release 5: the upgrade

1. **Back up to a named file and verify it, right before the swap:** release 3's upgrade step 1 with `prerelease5`
   and `philo-prerelease5.db`, reading the backup with `file:…?immutable=1`. Copy both key files,
   `compose.yaml`, `philo-ol.env.public`, `philo-ol.env` and `<deploy dir>/philo.env` beside it, hash all seven files
   into `prerelease5.sha256` and run `sha256sum -c`. Expect `ok`, `28|1796583109691`, then the lead, attachment,
   conversion (`count|enabled`), funnel, webhook and `lead_messages` counts. Save the config fingerprints as
   `fp.pre`. No backup, or any check failing, is a stop. Keep a verified copy off the host as well.
2. **Swap the container** (Compose launch). Check that production runs `"$R4_IMG"` and that both images are
   present. Keep `compose.yaml.r4`, `philo-ol.env.public.pre-r5` and `philo-ol.env.pre-r5` beside the originals,
   with owner-only perms and their times kept. Edit `image:` to `"$IMG"`, make the `?v=` bump, confirm the env key
   names are unchanged and that only the `image:` line differs from `compose.yaml.r4`, and run
   `docker-compose -p philo -f compose.yaml up -d`. Then the bounded wait (240 s). If the wait fails, go straight
   to the rollback below.
3. **The post-boot check**, read-only with the helper, against the files and the database:
   - the migration line is **`31|1796695929911`**, `PRAGMA integrity_check` is `ok` and `PRAGMA foreign_key_check`
     prints nothing;
   - the config fingerprints match `fp.pre` (webhooks, conversion connections, settings, funnels), so the **Meta
     connection** (still enabled, same consent key, `contact_fields` as mapped by 0029), **webhook 1**, the
     **instance From settings** and the **reply domain** are unchanged;
   - no funnel has a `from_address`, and `conversion_sends`, `conversion_suppressions` and `saved_views` are empty;
   - the lead, funnel, user, webhook and `lead_messages` counts match the backup's;
   - the boot lines (identity, notify, MCP, web host, replies, email, conversions) look as before, and
     `ss -ltn` still shows `<internal IP>:25`.

   Anything else goes to the rollback.
4. **Post-checks:**
   - `GET /version` reports `0.10.0` (DEPLOY.md §7: it shows the upstream version, not the fork tag);
   - `scripts/health-check.sh` at 0 failures (86 OK on 2026-12-07);
   - sign-in redirects (`302`) to OL Auth with no `invalid_scope`; `/mcp` answers `401` with its protected-resource
     metadata; the image registers **69 MCP tools** (62 in `ol-v0.9.0-1`);
   - both intake forms answer `204` to the preflight and `422` to an empty post;
   - **inbound email**: STARTTLS on `<internal IP>:25` offers the receiver's own certificate (same fingerprint as
     before), and a reply to the throwaway lead lands on its thread;
   - a throwaway funnel and lead on an internal inbox, with no consent key and no phone, get the acknowledgement and
     a delivered `send_message`; `conversion_sends` stays 0. Never use a real applicant. Delete the test lead and
     funnel afterwards and check the counts are back to the backup's;
   - the container log has no errors since the start.

### Release 5: rollback

DEPLOY.md §6 R2's restore path, as release 3's rollback: no hand reversal of `0029` (which drops
`send_contact`) was written or rehearsed, so the way back is the named backup.

1. Stop Philo (`docker-compose -p philo -f compose.yaml stop`), so there is one writer.
2. Move the release-5 database aside, unread, to a `failed-r5/` directory on the data volume. Keep it: it holds any
   leads, replies and edits made after the backup.
3. Copy `prerelease5/philo-prerelease5.db` in as `philo.db` (check it with `immutable=1` first), and fix ownership
   for the container user. The key files on the volume didn't change; restore them from `prerelease5/` only if they
   did.
4. Put back `compose.yaml.r4`, `philo-ol.env.public.pre-r5` and `philo-ol.env.pre-r5` (times kept), run
   `docker-compose -p philo -f compose.yaml up -d` and wait for healthy on `"$R4_IMG"`.
5. Re-run the post-checks: the migration line is `28|1796583109691`, `/version` reports `0.9.0`,
   `scripts/health-check.sh` at 0 failures, sign-in, one test lead on an internal inbox.

Leads and replies that arrived after the backup are lost from the restored database; carry them over from
`failed-r5/` by hand as DEPLOY.md §6 R2 describes (there is no merge tool). On 2026-12-07 the restore and an
`ol-v0.9.0-1` boot on it were **rehearsed on a copy** (step 4 above) before the window; a production rollback of
release 5 has not been run. The swap script carried this rollback inline for a failed wait; it wasn't needed.

Keep `prerelease5/` (on the host and off it) and the `.r4` / `.pre-r5` files until the next release has run cleanly.

## Release 6 (lead search chrome, `ol-v0.10.0-2`, image only)

**Draft.** `ol-v0.10.0-2` points at `3c84322` (fork PR #50, lead search aligned with the ol-design v3 chrome). Its diff
from `ol-v0.10.0-1` touches only `apps/web/`, `oberon/web/` and `oberon/docs/`: **no migrations** and no server, env or
compose changes beyond the image and `?v=`. The version stays `0.10.0`, so `/version` doesn't change (DEPLOY.md §7), and
the migration line stays `31|1796695929911`. Because nothing migrates, rollback is DEPLOY.md §7's "without a
migration" path: put back the previous compose and env files, with no database restore.

| | After release 5 | After release 6 |
|---|---|---|
| Image | `ol-v0.10.0-1` (`a9e0a76`, `sha256:dfd04017…`) | `ol-v0.10.0-2` (`3c84322`, `sha256:e8846312b8f9e55c6dff3152a167dc36cf26c6030265053e591ae96867e4c1ea`), version `0.10.0` |
| Data | `31\|1796695929911` | Unchanged |
| Env | `?v=ol-v0.10.0-1` | `?v=ol-v0.10.0-2`; key names unchanged |

### Release 6: cut and check the release

```sh
git fetch origin --tags
REL6_COMMIT=$(git rev-parse ol-v0.10.0-2^{commit})                                    # 3c84322d3c61…
git merge-base --is-ancestor $REL6_COMMIT origin/main && echo on-main                     # on-main
git diff --name-only ol-v0.10.0-1 $REL6_COMMIT -- 'packages/server/drizzle/'              # nothing
git show $REL6_COMMIT:package.json | grep '"version"'                                     # "version": "0.10.0"
```

If the drizzle diff lists anything, stop: this is not an image-only release, and it needs a section with a rehearsal
and a restore rollback like release 5's.

### Release 6: as run on 2026-12-09

All times ET. A fresh `<working dir>` beside release 5's, with `vars.sh` holding `IMG` (the new tag and digest),
`R5_IMG` (the running one), the helper image `H` and `PRE='31|1796695929911'`; `wait.sh`, the identity env and
`fp.sh` were carried over. Its `log.md` on the host is the record.

- **Before the swap:** backup `prerelease6/` (integrity `ok`, `31|1796695929911`, 37 leads, 1 attachment,
  conversions `1|1`, 2 funnels, 1 webhook, 7 files hashed, `sha256sum -c` ok), plus a verified copy off the host.
  Config fingerprints saved as `fp.pre`.
- **1:08:17–1:09:00 PM:** the swap, about 43 s down.
- **After:** migration line, integrity and FK unchanged; config fingerprints unchanged (Meta connection, webhook 1,
  settings including the instance From and reply domain, funnels); `/version` `0.10.0`; `scripts/health-check.sh`
  86 OK / 0 failed; 69 MCP tools; `/mcp` `401` with its protected-resource metadata; the host script answers with
  the new `?v=`; the receiver's certificate and `<internal IP>:25` intact; 0 log errors; 37 leads, 2 funnels.
- **No smoke test** (no throwaway funnel or lead): the change touched only the web UI, so no data was created.

### Release 6: the upgrade

1. **Back up** as in release 5's step 1, with `prerelease6` and `philo-prerelease6.db` (seven files hashed into
   `prerelease6.sha256`), and save `fp.pre`. The rollback below doesn't need it; it's there in case something
   unexpected touched the data.
2. **Keep the previous files**, owner-only, times kept. The pattern is `compose.yaml.r<previous release>` and
   `<env file>.pre-r<this release>`; for release 6 that is `compose.yaml.r5`, `philo-ol.env.public.pre-r6` and
   `philo-ol.env.pre-r6`.
3. **Edit** `image:` to `"$IMG"`, and bump `?v=` in `PHILO_WEB_HOST_SCRIPT_URL` from `ol-v0.10.0-1` to `ol-v0.10.0-2`
   in both env files. Check that the env key names are unchanged and that `compose.yaml` differs from
   `compose.yaml.r5` only in the `image:` line (2 changed lines in the diff).
4. **Swap:** `docker-compose -p philo -f compose.yaml up -d`, then the bounded wait (240 s).
5. **Checks:** the "After" list above. Anything wrong goes to the rollback.

### Release 6: rollback (no database restore)

Neither image adds a migration, so `ol-v0.10.0-1` runs on the same database. Put back `compose.yaml.r5`,
`philo-ol.env.public.pre-r6` and `philo-ol.env.pre-r6` (times kept), run `docker-compose -p philo -f compose.yaml up -d`
and wait for healthy on `"$R5_IMG"`. Nothing is restored, so no lead is lost. Then re-run the checks with `?v=ol-v0.10.0-1`.
Keep `prerelease6/` for the case where the data itself turns out to be damaged; restoring it is release 5's restore
path and loses anything written after the backup.

## Release 7 (stage ask-field, MCP skills, silent-token fixes, `ol-v0.11.0-1`)

**Draft.** `ol-v0.11.0-1` points at `5491b30` (fork PR #55, the sync of upstream v0.11.0, plus fork PR #54). It adds
**one migration**, `0031_stage_ask_field` (see "Release 7: the migrations it applies"), so it is not image-only and
release 6's procedure doesn't cover it. No env key, port or mount changes; the only setting that moves is the `?v=`
bump. The Dockerfile gains one line that copies `apps/mcp/skills/` into the image (ADR-0025). `0031` only adds a
nullable column, and `ol-v0.10.0-2` was rehearsed booting on a restored pre-upgrade copy. Even so, the way back is
release 5's: a restore of the named pre-upgrade backup (DEPLOY.md §6 R2, "Otherwise" path; DEPLOY.md §7's "with one,
§6 R2 applies"), not a reversal of the migration. This section records the rehearsal run on 2026-12-09; re-check it
against the release's own commit before using it again.

What the release changes for people:

- **The PWA** (staff only): a stage can name one typed field of its funnel that the PWA asks for when a person moves
  a lead in (ADR-0024; on a terminal stage, the close reason). It's skippable, and never asked of a rule, the API or
  an agent. Typed-field choice filters take a value or a label (#168), `after:` / `before:` read the business clock
  (#169), and the funnel switcher counts only listed leads (#166).
- **MCP:** five workflow skills served over the MCP Skills extension (#171). The tool list is unchanged.
- **Silent tokens** (oberonlogistics/philo#53): the host script's silent `getToken` asks share one page-level queue
  (fork PR #54), and Philo's extra-token helper runs its hidden frames one at a time and no longer keeps
  `request_forbidden`, `server_error` or `temporarily_unavailable` as refusals (#167).
- **Applicants, Meta and outbound mail:** nothing changes. Intake, the acknowledgement, conversions and the From
  settings are untouched.

| | After release 6 | After release 7 |
|---|---|---|
| Image | `ol-v0.10.0-2` (`3c84322`, `sha256:e8846312…`), version `0.10.0` | `ol-v0.11.0-1` (`5491b30`, `sha256:7cea935aba2d18d2ad821459cfebff2c426473cef71c06bf8ece72bca77cb4db`), version `0.11.0` |
| Data | 31 migrations (`31\|1796695929911`) | **The same volume**, migrated in place by `0031` to 32 (`32\|1796848684552`) |
| Stages | no `ask_field_id` | `stages.ask_field_id`, null on every existing stage |
| Env | `?v=ol-v0.10.0-2` | `?v=ol-v0.11.0-1`; key names unchanged |
| MCP | 69 tools | **69 tools** (the same names), plus 5 skills in `apps/mcp/skills/` |
| Health | `/version` reports `0.10.0` | `/version` reports `0.11.0` |

### Release 7: cut and check the release

From a checkout of the fork:

```sh
git fetch origin --tags
REL7_COMMIT=$(git rev-parse ol-v0.11.0-1^{commit})                                    # 5491b3010ecd…
git merge-base --is-ancestor $REL7_COMMIT origin/main && echo on-main                     # on-main
git diff --name-only ol-v0.10.0-2 $REL7_COMMIT -- 'packages/server/drizzle/*.sql'          # exactly 0031_stage_ask_field.sql
git ls-tree --name-only $REL7_COMMIT packages/server/drizzle/ | grep -c '\.sql$'           # 32
git show $REL7_COMMIT:packages/server/drizzle/meta/_journal.json | grep -c '"when": 1796848684552'   # 1 (0031's, the newest)
git show $REL7_COMMIT:package.json | grep '"version"'                                     # "version": "0.11.0"
git diff --name-only ol-v0.10.0-2 $REL7_COMMIT -- Dockerfile '*compose*' '*.env*'          # Dockerfile only
```

If the drizzle diff lists anything but `0031_stage_ask_field.sql`, the newest journal entry is not 0031's, or the
last diff lists more than the Dockerfile, stop: this section, its rehearsal and its rollback were written for exactly
those. The Dockerfile diff should be the one `COPY` of `apps/mcp/skills`.

Then check the image itself (the helper reads nothing on the data volume):

```sh
docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$IMG"   # 5491b3010ecd…
docker run --rm --entrypoint node "$IMG" -e 'console.log(require("/app/package.json").version)'    # 0.11.0
docker run --rm --entrypoint sh "$IMG" -c 'ls /app/apps/mcp/skills'    # email-leads find-leads follow-up screen-lead set-up-funnel
docker run --rm --entrypoint sh "$IMG" -c 'grep -rhoE "registerTool\(\s*[\"'"'"'][a-z_]+" /app/apps/mcp/dist | sort -u | wc -l'   # 69
```

Run the last line on `"$R6_IMG"` too: both give 69, and the sorted names are identical.

### Release 7: the migrations it applies

The first boot applies it on its own (§8 R2). The `when` value is from `packages/server/drizzle/meta/_journal.json`.

| Migration | `when` | What it does |
|---|---|---|
| `0031_stage_ask_field` | `1796848684552` | `ALTER TABLE stages ADD ask_field_id integer REFERENCES funnel_fields(id) ON DELETE set null`. Nullable, no default, so every existing stage gets null and asks for nothing |

It is additive: no table is dropped or rewritten and no existing row changes. Deleting a funnel field later clears
any stage that names it. Webhooks, conversion connections, settings, funnels, leads and messages are untouched.

### Release 7: settings it adds or changes

- **`PHILO_WEB_HOST_SCRIPT_URL`**: the `?v=` bump from `ol-v0.10.0-2` to `ol-v0.11.0-1`, in both
  `philo-ol.env.public` and `philo-ol.env`. It matters this time: `philo-host.js` changed (fork PR #54).
- **`image:`** in `compose.yaml`: `"$R6_IMG"` → `"$IMG"`. Ports, mounts and the receiver's certificate are unchanged.
- Nothing else. After the edit the key names are unchanged (compare names only, never values), as in release 5:

```sh
diff <(sed -E 's/=.*//' <deploy dir>/philo-ol.env.pre-r7) <(sed -E 's/=.*//' <deploy dir>/philo-ol.env) && echo "env keys unchanged"
```

Which stages ask for a field is a product setting, made per stage in the UI after the upgrade, not part of the release.

### Release 7: rehearse on a copy

Release 5's rehearsal, with release 7's `vars.sh`: `IMG` (the new tag and digest), `R6_IMG` (the running one), the
helper image `H`, `PRE='31|1796695929911'` and `POST='32|1796848684552'`; `wait.sh`, the identity env and `fp.sh`
carried over from release 6's working directory. The copy is scrubbed before each boot so it can't send mail, push,
call a webhook or send a conversion: `DELETE FROM settings WHERE key LIKE 'email.%'; DELETE FROM push_subscriptions;
DELETE FROM webhooks; UPDATE conversion_connections SET enabled=0;`. The copy runs as `philo-scratch` on its own
volume (the run checks that its mountpoint isn't the data volume's) on `<scratch port>`, with no listener. Production
is only read, by the online `.backup`.

1. **Before the first boot:** take an online backup of production into the working directory and copy it onto the
   scratch volume. Write down `conversion_connections` as `count|enabled` (C0) before the scrub, then after it:
   `PRAGMA integrity_check` is `ok`, the migration line is `31|1796695929911`, `stages` has no `ask_field_id`, and
   **U0** (users), **L0** (leads), **F0** (funnels), **M0** (`lead_messages`), **S0** (`stages`), **FF0**
   (`funnel_fields`) and the config fingerprints (conversions, settings, funnels).
2. **Boot `"$IMG"`.** The wait reports `running healthy`; `curl /version` on the scratch port says `0.11.0`; the log
   has no errors.
3. **After stopping it**, 0031 has applied and nothing else changed:
   - `SELECT count(*)||'|'||max(created_at) FROM __drizzle_migrations` is `32|1796848684552`;
   - `SELECT count(*) FROM pragma_table_info('stages') WHERE name='ask_field_id'` is 1, and
     `SELECT count(*) FROM stages WHERE ask_field_id IS NOT NULL` is 0;
   - `pragma_foreign_key_list('stages')` has `ask_field_id` → `funnel_fields(id)`, `ON DELETE SET NULL`;
   - the conversion, settings and funnel fingerprints match step 1's;
   - U0, L0, F0, M0, S0 and FF0 are unchanged; `PRAGMA integrity_check` is `ok` and `PRAGMA foreign_key_check`
     prints nothing.
4. **The restore works:** restore the copy from the step 1 backup, scrub it again, boot `"$R6_IMG"`. It turns
   healthy and `/version` says `0.10.0`; after stopping it the migration line is `31|1796695929911`, `stages` has no
   `ask_field_id`, the lead and stage counts are L0 and S0, and `PRAGMA integrity_check` is `ok`.
5. **Delete the copy**, its volume and the rehearsal backup straight away.

Any check in steps 1, 3 and 4 failing is a stop. **As run on 2026-12-09** (evening, before any window): every check
passed. `ol-v0.11.0-1` was healthy on the copy in 33 s with 0 log errors, the copy went `31|1796695929911` →
`32|1796848684552` with `ask_field_id` null on all 13 stages and the users, leads, funnels, messages, stages and
fields counts unchanged, and `ol-v0.10.0-2` was healthy on the restored copy in 33 s, back at `31|1796695929911`.
Production's image, migration line and config fingerprints were the same before and after. The copy was deleted
straight after.

### Release 7: the upgrade

1. **Back up to a named file and verify it, right before the swap:** release 5's upgrade step 1 with `prerelease7`
   and `philo-prerelease7.db`, reading the backup with `file:…?immutable=1`. Copy both key files, `compose.yaml`,
   `philo-ol.env.public`, `philo-ol.env` and `<deploy dir>/philo.env` beside it, hash all seven files into
   `prerelease7.sha256` and run `sha256sum -c`. Expect `ok`, `31|1796695929911`, then the lead, attachment,
   conversion (`count|enabled`), funnel, webhook and `lead_messages` counts; note the `stages` count as well. Save
   the config fingerprints as `fp.pre`. No backup, or any check failing, is a stop. Keep a verified copy off the
   host as well.
2. **Swap the container** (Compose launch). Check that production runs `"$R6_IMG"` and that both images are
   present. Keep `compose.yaml.r6`, `philo-ol.env.public.pre-r7` and `philo-ol.env.pre-r7` beside the originals,
   with owner-only perms and their times kept. Edit `image:` to `"$IMG"`, bump `?v=` from `ol-v0.10.0-2` to
   `ol-v0.11.0-1` in both env files, confirm the env key names are unchanged and that only the `image:` line differs
   from `compose.yaml.r6` (2 changed lines in the diff), and run `docker-compose -p philo -f compose.yaml up -d`.
   Then the bounded wait (240 s). If the wait fails, go straight to the rollback below.
3. **The post-boot check**, read-only with the helper, against the files and the database:
   - the migration line is **`32|1796848684552`**, `PRAGMA integrity_check` is `ok` and `PRAGMA foreign_key_check`
     prints nothing;
   - **stages:** `stages.ask_field_id` exists, `SELECT count(*) FROM stages WHERE ask_field_id IS NOT NULL` is 0, and
     the `stages` count matches the backup's;
   - the config fingerprints match `fp.pre` (webhooks, conversion connections, settings, funnels), so the **Meta
     connection** (enabled, same consent key and `contact_fields`), **webhook 1**, the **instance From settings**
     and the **reply domain** are unchanged;
   - the lead, funnel, user, webhook and `lead_messages` counts match the backup's;
   - the boot lines (identity, notify, MCP, web host, replies, email, conversions) look as before, and
     `ss -ltn` still shows `<internal IP>:25`.

   Anything else goes to the rollback.
4. **Post-checks:**
   - `GET /version` reports `0.11.0` (DEPLOY.md §7);
   - `scripts/health-check.sh` at 0 failures;
   - sign-in redirects (`302`) to OL Auth with no `invalid_scope`; `/mcp` answers `401` with its protected-resource
     metadata; the running image registers **69 MCP tools** and has the five skills in `/app/apps/mcp/skills`;
   - the host script answers `200` at the new `?v=ol-v0.11.0-1`;
   - both intake forms answer `204` to the preflight and `422` to an empty post;
   - **inbound email**: STARTTLS on `<internal IP>:25` offers the receiver's own certificate (same fingerprint as
     before);
   - signed in to the PWA, the notifications bell and the app switcher both load on first paint (#53);
   - the container log has no errors since the start.

   A smoke test is optional: the release changes no intake, mail or conversion path. If one is run, use a throwaway
   funnel and lead on an internal inbox, with no consent key and no phone, never a real applicant; a test lead also
   sends the new-lead notice to the maintainer. Delete both afterwards and check the counts are back to the backup's.

### Release 7: rollback

DEPLOY.md §6 R2's restore path, as release 5's rollback. `0031` is additive and `ol-v0.10.0-2` was rehearsed on the
restored copy, but no hand reversal of `0031` was written, so the way back is the named backup.

1. Stop Philo (`docker-compose -p philo -f compose.yaml stop`), so there is one writer.
2. Move the release-7 database aside, unread, to a `failed-r7/` directory on the data volume. Keep it: it holds any
   leads, replies and edits made after the backup.
3. Copy `prerelease7/philo-prerelease7.db` in as `philo.db` (check it with `immutable=1` first), and fix ownership
   for the container user. The key files on the volume didn't change; restore them from `prerelease7/` only if they
   did.
4. Put back `compose.yaml.r6`, `philo-ol.env.public.pre-r7` and `philo-ol.env.pre-r7` (times kept), run
   `docker-compose -p philo -f compose.yaml up -d` and wait for healthy on `"$R6_IMG"`.
5. Re-run the post-checks: the migration line is `31|1796695929911`, `stages` has no `ask_field_id`, `/version`
   reports `0.10.0`, the host script answers at `?v=ol-v0.10.0-2`, `scripts/health-check.sh` at 0 failures, sign-in.

Leads and replies that arrived after the backup are lost from the restored database; carry them over from
`failed-r7/` by hand as DEPLOY.md §6 R2 describes (there is no merge tool). Step 4 was rehearsed on a copy on
2026-12-09; a production rollback of release 7 has not been run.

Keep `prerelease7/` (on the host and off it) and the `.r6` / `.pre-r7` files until the next release has run cleanly.

## Release 8 (Meta website `Lead` for consented website leads, `ol-v0.11.0-2`)

**Draft.** Release 8 is fork PR #58 (issue #57), still a draft when this section was written. The tag `ol-v0.11.0-2`
does not exist yet: it is cut on the merge commit once the PR is merged and `main` is green. The package version stays
`0.11.0`, so the tag follows `ol-v0.11.0-1` with the next build number. It adds **one migration**,
`0032_conversion_website_contexts`, so it is not image-only and follows release 7's procedure. No env key, port,
mount or Dockerfile change. The way back is release 7's: restore the named pre-upgrade backup (DEPLOY.md §6 R2).

What the release changes:

- **Meta conversions, consented website leads only (`web_lead=true`):** a new lead's first event is `Lead`, sent as a
  website event (`action_source: "website"`) with `event_source_url`, `user_data.client_user_agent` and, when known,
  `client_ip_address`. Its `event_id` is the form's optional `event_id`, else the stable `philo-<lead id>-<hash>`.
  A stored first-stage mapping of `CRMLead` is read as `Lead` in code, so `CRMLead` is never sent and no data
  migration or connection update is needed.
- **Stage events** (Offer, Hired, Rejected) stay CRM events: `action_source: "system_generated"` with the CRM
  `custom_data`. There is no CLOSED stage or mapping in the driver funnel, and none is added.
- **No phone hash** goes to Meta, whatever `contact_fields` says.
- **Lead Ads leads and leads without `web_lead=true`** are still not sent. The consent key and opt-out list are
  unchanged.
- Without a user agent or a page, the first event still goes as `Lead`, but as a CRM event
  (`action_source: "system_generated"`).
- Intake, the acknowledgement, notifications and outbound mail are otherwise unchanged. `event_id` and `page_url`
  are never stored in the lead's fields.

| | After release 7 | After release 8 |
|---|---|---|
| Image | `ol-v0.11.0-1` (`5491b30`), version `0.11.0` | `ol-v0.11.0-2` (merge commit of PR #58), version `0.11.0` |
| Data | 32 migrations (`32\|1796848684552`) | **The same volume**, migrated in place by `0032` to 33 (`33\|1797270383591`) |
| New table | none | `conversion_website_contexts` (empty; rows live only between intake and the first event) |
| Env | `?v=ol-v0.11.0-1` | `?v=ol-v0.11.0-2`; key names unchanged |
| Health | `/version` reports `0.11.0` | `/version` reports `0.11.0` (unchanged, so check the image revision too) |

### Release 8: cut and check the release

From a checkout of the fork, after PR #58 is merged:

```sh
git fetch origin --tags
REL8_COMMIT=$(git rev-parse ol-v0.11.0-2^{commit})
git merge-base --is-ancestor $REL8_COMMIT origin/main && echo on-main                     # on-main
git diff --name-only ol-v0.11.0-1 $REL8_COMMIT -- 'packages/server/drizzle/*.sql'          # exactly 0032_conversion_website_contexts.sql
git ls-tree --name-only $REL8_COMMIT packages/server/drizzle/ | grep -c '\.sql$'           # 33
git show $REL8_COMMIT:packages/server/drizzle/meta/_journal.json | grep -c '"when": 1797270383591'   # 1 (0032's, the newest)
git show $REL8_COMMIT:package.json | grep '"version"'                                     # "version": "0.11.0"
git diff --name-only ol-v0.11.0-1 $REL8_COMMIT -- Dockerfile '*compose*' '*.env*'          # nothing
```

If the drizzle diff lists anything but `0032_conversion_website_contexts.sql`, or the newest journal entry is not
0032's, stop. Then check the image: its `org.opencontainers.image.revision` label is `$REL8_COMMIT`, and
`/app/package.json` says `0.11.0`.

### Release 8: the migration it applies

| Migration | `when` | What it does |
|---|---|---|
| `0032_conversion_website_contexts` | `1797270383591` | `CREATE TABLE conversion_website_contexts (lead_id integer PRIMARY KEY REFERENCES leads(id) ON DELETE cascade, event_id text, event_source_url text, client_user_agent text, client_ip_address text, created_at integer NOT NULL)` |

It is additive: no existing table, column or row changes, and `conversion_connections` is not rewritten.

### Release 8: settings it adds or changes

- **`PHILO_WEB_HOST_SCRIPT_URL`**: the `?v=` bump from `ol-v0.11.0-1` to `ol-v0.11.0-2`, in both env files.
- **`image:`** in `compose.yaml`: the release 7 image → `"$IMG"`.
- **Meta connection:** no change needed. The stored `CRMLead` mapping is read as `Lead` by the new code. Confirm
  after the deploy with `list_conversion_connections`: the first stage's `eventName` reads `Lead`. Do not update the
  connection as part of the deploy.
- Nothing else. Compare env key names only, never values, as in release 7.

### Release 8: rehearse on a copy

Release 7's rehearsal, with `IMG` (the new tag and digest), `R7_IMG` (the running `ol-v0.11.0-1`), `H`,
`PRE='32|1796848684552'` and `POST='33|1797270383591'`. Scrub the copy before each boot as in release 7, and also disable the conversion connections
(`UPDATE conversion_connections SET enabled=0`) so the copy cannot send a conversion.

1. Before the first boot: online backup of production onto the scratch volume, scrub, then record
   `PRAGMA integrity_check` `ok`, the migration line `32|1796848684552`, no `conversion_website_contexts` table, and
   the counts and config fingerprints as in release 7, plus `contact_fields` of the Meta connection.
2. Boot `"$IMG"`: healthy, `/version` `0.11.0`, no log errors.
3. After stopping it: migration line `33|1797270383591`; `conversion_website_contexts` exists and is empty; every
   other `sqlite_master` entry is identical to the backup's; counts and fingerprints unchanged;
   `PRAGMA foreign_key_check` prints nothing.
4. Restore the copy from the step 1 backup, scrub, boot `"$R7_IMG"`: healthy, migration line `32|1796848684552`.
   The old image ignores the extra table if the new database is kept; the rollback still restores the backup.
5. Delete the copy, its volume and the rehearsal backup straight away.

### Release 8: the upgrade

1. **Back up** to a named file and verify it, right before the swap: release 7's step 1 with `prerelease8` and
   `philo-prerelease8.db`. Copy both key files, `compose.yaml`, both env files and the deploy `philo.env` beside it,
   hash all seven into `prerelease8.sha256` and run `sha256sum -c`. Expect `ok` and `32|1796848684552`, then the
   counts. Save the fingerprints as `fp.pre`. Keep a verified copy off the host too.
2. **Swap the container:** check production runs `"$R7_IMG"` and both images are present. Keep `compose.yaml.r7`
   and the `.pre-r8` env files. Edit `image:` to `"$IMG"`, bump `?v=` to `ol-v0.11.0-2`, confirm only the `image:`
   line differs and env key names are unchanged, then `docker-compose -p philo -f compose.yaml up -d` and the
   bounded wait (240 s). If the wait fails, go straight to the rollback.
3. **Post-boot check**, read-only:
   - migration line **`33|1797270383591`**, `integrity_check` `ok`, `foreign_key_check` empty;
   - `conversion_website_contexts` exists and is empty;
   - fingerprints match `fp.pre`: Meta connection (enabled, consent key `web_lead`, same `contact_fields`),
     webhook 1, From settings and reply domain unchanged;
   - lead, funnel, user, webhook and `lead_messages` counts match the backup's;
   - boot lines as before, and the inbound receiver still listens.
4. **Post-checks:** `GET /version` `0.11.0`; `scripts/health-check.sh` at 0 failures; sign-in redirect, `/mcp`
   `401`, host script at `?v=ol-v0.11.0-2`; both intake forms answer the preflight and an empty post as before;
   inbound STARTTLS certificate unchanged; the log has no errors since the start.
5. **Website and lead-form smoke test** (standing rule: after every Philo upgrade):
   - submit the spam-trap payloads (`_hp` filled) to each website lead form and the driver intake, as in the daily
     smoke test;
   - check each is filed as spam, with no acknowledgement, notification, webhook or Meta event, and no row in
     `conversion_website_contexts`;
   - check the live form labels and fields;
   - delete the smoke-test leads afterwards, and check the lead count is back to the backup's. Deleting leads needs
     its own go-ahead.
6. **Meta TEST payload**, only after Forge's go:
   - note the connection's `config`, then set `testEventCode` to `TEST2711` temporarily with
     `update_conversion_connection` (keep `datasetId` unchanged);
   - run `test_conversion_connection` once. It sends one website `Lead` built from example data
     (`test@example.test`), which lands in Events Manager's Test Events tab and never counts;
   - check the connection's last outcome is `200`;
   - set `testEventCode` back to `""` and confirm with `list_conversion_connections`.
   - While the code is set, real events would also carry it, so do this outside business submissions and clear it
     straight away.

### Release 8: rollback

DEPLOY.md §6 R2's restore path, as release 7's rollback.

1. Stop Philo (`docker-compose -p philo -f compose.yaml stop`).
2. Move the release 8 database aside, unread, to `failed-r8/` on the data volume. Keep it.
3. Copy `prerelease8/philo-prerelease8.db` in as `philo.db` (check with `immutable=1`), fix ownership.
4. Put back `compose.yaml.r7` and the `.pre-r8` env files, `docker-compose -p philo -f compose.yaml up -d`, wait
   for healthy on `"$R7_IMG"`.
5. Re-run the post-checks: migration line `32|1796848684552`, `/version` `0.11.0`, host script at
   `?v=ol-v0.11.0-1`, health check 0 failures.

Leads, replies and edits made after the backup are lost from the restored database; carry them over from
`failed-r8/` by hand (DEPLOY.md §6 R2). Events already sent to Meta cannot be taken back.

## Release 9 (Meta CAPI send audit, `ol-v0.11.0-3`)

**Draft.** Release 9 is fork PR #60, squash-merged to `main` as `b54cb97`. The tag `ol-v0.11.0-3` does not exist
yet: it is cut on `b54cb97` once this section is merged and `main` is green. The package version stays `0.11.0`,
so the tag follows `ol-v0.11.0-2` with the next build number. It adds **one migration**,
`0033_conversion_send_audit`, so it is not image-only and follows release 8's procedure. No env key, port, mount
or Dockerfile change. The way back is release 8's: restore the named pre-upgrade backup (DEPLOY.md §6 R2).

What the release changes:

- **Send audit:** each `conversion_sends` row records, when the send went, the `event_id` Philo posted, the
  `action_source` on the wire, and Meta's answer: `events_received`, `fbtrace_id` and the HTTP status.
  Rows copied from before the upgrade keep these columns empty.
- **Meta's response body is read:** a 2xx whose `events_received` is 0 or missing counts as a failed send
  (permanent, no retry) and is recorded as the connection's last error.
- **Log line per Meta send:** `meta conversion send` (info) or `meta conversion send rejected` (warn), with
  `events_received`, `messages`, `fbtrace_id`, event name, `action_source`, `event_id`, lead id and whether a
  test code was set. No contact hashes and no token.
- **Lead deletion** sets `conversion_sends.lead_id` to null instead of deleting the row, so the audit trail
  survives. Before, the row was deleted with the lead.
- What is sent to Meta (event names, website/CRM choice, consent, no phone hash) is unchanged.

| | After release 8 | After release 9 |
|---|---|---|
| Image | `ol-v0.11.0-2` (`c90a170`), version `0.11.0` | `ol-v0.11.0-3` (`b54cb97`), version `0.11.0` |
| Data | 33 migrations (`33\|1797270383591`) | **The same volume**, migrated in place by `0033` to 34 (`34\|1797356803711`) |
| `conversion_sends` | 5 columns; `lead_id` NOT NULL, FK to `leads` ON DELETE cascade | rebuilt: 10 columns (`event_id`, `action_source`, `events_received`, `fbtrace_id`, `http_status` added); `lead_id` nullable, FK ON DELETE set null; same rows |
| Env | `?v=ol-v0.11.0-2` | `?v=ol-v0.11.0-3`; key names unchanged |
| Health | `/version` reports `0.11.0` | `/version` reports `0.11.0` (unchanged, so check the image revision too) |

### Release 9: cut and check the release

From a checkout of the fork, after this section is merged:

```sh
git fetch origin --tags
REL9_COMMIT=$(git rev-parse ol-v0.11.0-3^{commit})
git merge-base --is-ancestor $REL9_COMMIT origin/main && echo on-main                     # on-main
git diff --name-only ol-v0.11.0-2 $REL9_COMMIT -- 'packages/server/drizzle/*.sql'          # exactly 0033_conversion_send_audit.sql
git ls-tree --name-only $REL9_COMMIT packages/server/drizzle/ | grep -c '\.sql$'           # 34
git show $REL9_COMMIT:packages/server/drizzle/meta/_journal.json | grep -c '"when": 1797356803711'   # 1 (0033's, the newest)
git show $REL9_COMMIT:package.json | grep '"version"'                                     # "version": "0.11.0"
git diff --name-only ol-v0.11.0-2 $REL9_COMMIT -- Dockerfile '*compose*' '*.env*'          # nothing
```

If the drizzle diff lists anything but `0033_conversion_send_audit.sql`, or the newest journal entry is not
0033's, stop. Then check the image: its `org.opencontainers.image.revision` label is `$REL9_COMMIT`, and
`/app/package.json` says `0.11.0`.

### Release 9: the migration it applies

| Migration | `when` | What it does |
|---|---|---|
| `0033_conversion_send_audit` | `1797356803711` | Rebuilds `conversion_sends`: creates `__new_conversion_sends` with `lead_id integer` (nullable) referencing `leads(id)` ON DELETE set null, plus `event_id text`, `action_source text`, `events_received integer`, `fbtrace_id text`, `http_status integer`; copies `connection_id, lead_id, event_name, sent_at, created_at`; drops the old table; renames the new one. Primary key stays (`connection_id`, `lead_id`, `event_name`). |

It rewrites one table but keeps every row: the row count and the old columns are unchanged, and the new columns
are empty on copied rows. `conversion_connections` is not rewritten. The file's own `PRAGMA foreign_keys` lines
do nothing inside the migrator's transaction; the migrator turns foreign keys off around all migrations
(`packages/server/src/db/index.ts`) and checks referential integrity afterwards.

Checked on a copy (a release 8 database brought to 33 migrations): after 0033 the migration line is
`34|1797356803711`, the `conversion_sends` rows are the same, `integrity_check` is `ok` and
`foreign_key_check` is empty.

**Backward compatibility.** The old image (`ol-v0.11.0-2`) reads and writes `conversion_sends` by column name
(claim insert, mark sent, release), so the extra columns and the nullable `lead_id` do not stop it, and its
migrator ignores a newer migration it does not know. One behaviour differs: with the new schema, deleting a lead
keeps its `conversion_sends` rows with `lead_id` null, where the old schema deleted them. That is harmless to the
old image, but it is a data difference. **The rollback therefore restores the pre-migration backup** rather than
running the old image on the migrated database.

### Release 9: settings it adds or changes

- **`PHILO_WEB_HOST_SCRIPT_URL`**: the `?v=` bump from `ol-v0.11.0-2` to `ol-v0.11.0-3`, in both env files.
- **`image:`** in `compose.yaml`: the release 8 image → `"$IMG"`.
- **Meta connection:** no change. Do not update it as part of the deploy.
- Nothing else. Compare env key names only, never values, as in release 8.

### Release 9: rehearse on a copy

Release 8's rehearsal, with `IMG` (the new tag and digest), `R8_IMG` (the running `ol-v0.11.0-2`), `H`,
`PRE='33|1797270383591'` and `POST='34|1797356803711'`. Scrub the copy before each boot as in release 8, and
disable the conversion connections (`UPDATE conversion_connections SET enabled=0`) so the copy cannot send a
conversion.

1. Before the first boot: online backup of production onto the scratch volume, scrub, then record
   `PRAGMA integrity_check` `ok`, the migration line `33|1797270383591`, the `conversion_sends` row count and
   rows, `pragma_table_info('conversion_sends')` (5 columns), and the counts and config fingerprints as in
   release 8.
2. Boot `"$IMG"`: healthy, `/version` `0.11.0`, no log errors.
3. After stopping it: migration line `34|1797356803711`; `conversion_sends` has the 10 columns above and the
   same row count and old-column values as the backup, new columns empty; `pragma_foreign_key_list('conversion_sends')`
   shows `leads ... SET NULL`; every other `sqlite_master` entry is identical to the backup's; counts and
   fingerprints unchanged; `PRAGMA foreign_key_check` prints nothing.
4. Restore the copy from the step 1 backup, scrub, boot `"$R8_IMG"`: healthy, migration line
   `33|1797270383591`, `conversion_sends` back to 5 columns with the backup's rows.
5. Delete the copy, its volume and the rehearsal backup straight away.

### Release 9: the upgrade

1. **Back up** to a named file and verify it, right before the swap: release 8's step 1 with `prerelease9` and
   `philo-prerelease9.db`. Copy both key files, `compose.yaml`, both env files and the deploy `philo.env` beside
   it, hash all seven into `prerelease9.sha256` and run `sha256sum -c`. Expect `ok` and `33|1797270383591`,
   then the counts, including the `conversion_sends` row count. Save the fingerprints as `fp.pre`. Keep a
   verified copy off the host too.
2. **Swap the container:** check production runs `"$R8_IMG"` and both images are present. Keep
   `compose.yaml.r8` and the `.pre-r9` env files. Edit `image:` to `"$IMG"`, bump `?v=` to `ol-v0.11.0-3`,
   confirm only the `image:` line differs and env key names are unchanged, then
   `docker-compose -p philo -f compose.yaml up -d` and the bounded wait (240 s). If the wait fails, go straight
   to the rollback.
3. **Post-boot check**, read-only:
   - migration line **`34|1797356803711`**, `integrity_check` `ok`, `foreign_key_check` empty;
   - `conversion_sends` has `event_id`, `action_source`, `events_received`, `fbtrace_id` and `http_status`,
     its row count matches the backup's, and the copied rows keep their old values;
   - fingerprints match `fp.pre`: Meta connection (enabled, consent key `web_lead`, same `contact_fields`,
     `testEventCode` empty), webhook 1, From settings and reply domain unchanged;
   - lead, funnel, user, webhook and `lead_messages` counts match the backup's;
   - boot lines as before, the inbound receiver still listens, and the log has no errors since the start.
4. **Post-checks:** `GET /version` `0.11.0`; `scripts/health-check.sh` at 0 failures; sign-in, `/mcp` `401`,
   host script at `?v=ol-v0.11.0-3`; both intake forms answer the preflight as before; inbound STARTTLS
   certificate unchanged.
5. **Website and lead-form smoke check** (standing rule: after every Philo upgrade). Unless Forge or Jim asks for
   submissions, run it without submitting anything: the website pages and forms load, each intake endpoint
   answers the CORS preflight (`204`), and the lead count is unchanged. If submissions are asked for, use the
   spam-trap payloads (`_hp` filled) as in release 8, and delete those leads only with a go-ahead.
6. No Meta test event is part of this release unless Forge gives a separate go.

### Release 9: rollback

DEPLOY.md §6 R2's restore path, as release 8's rollback. `0033` rebuilds `conversion_sends`, so the way back is
the named pre-migration backup, not the migrated database.

1. Stop Philo (`docker-compose -p philo -f compose.yaml stop`).
2. Move the release 9 database aside, unread, to `failed-r9/` on the data volume. Keep it.
3. Copy `prerelease9/philo-prerelease9.db` in as `philo.db` (check with `immutable=1`), fix ownership.
4. Put back `compose.yaml.r8` and the `.pre-r9` env files, `docker-compose -p philo -f compose.yaml up -d`,
   wait for healthy on `"$R8_IMG"`.
5. Re-run the post-checks: migration line `33|1797270383591`, `conversion_sends` with 5 columns and the
   backup's row count, `/version` `0.11.0`, host script at `?v=ol-v0.11.0-2`, `scripts/health-check.sh` at
   0 failures.

Leads, replies and edits made after the backup are lost from the restored database; carry them over from
`failed-r9/` by hand (DEPLOY.md §6 R2). Events already sent to Meta cannot be taken back.
