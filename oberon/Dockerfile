# oberon/Dockerfile: the Oberon layer on top of the stock Philo image built
# from the same commit by the upstream ./Dockerfile. Build that one first:
#
#   docker build -t philo-upstream:local .
#   docker build -f oberon/Dockerfile --build-arg PHILO_BASE=philo-upstream:local .
#
# It adds the Oberon static files (oberon/web/*.js and *.css) under the PWA's
# dist, which apps/standalone serves, so they're same-origin at /oberon/<file>
# (oberon/docs/chrome.md §3.1), and puts the theme boot script in the built
# shell's <head> (§4.1). Everything else (USER node, HEALTHCHECK, VOLUME /data,
# CMD) is inherited unchanged.
# No default: a missing --build-arg fails instead of layering onto a stale image.
ARG PHILO_BASE

# Pick the files in a throwaway stage: a COPY glob fails the build when it
# matches nothing, and oberon/web may hold only its README (or tests later).
FROM busybox:1.37@sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec AS oberon-web
COPY oberon/web/ /in/
RUN mkdir /out && find /in -maxdepth 1 -type f \( -name '*.js' -o -name '*.css' \) -exec cp {} /out/ \;

# The stock shell with philo-theme.js added, made by the base image's own node,
# so apps/web/index.html stays upstream's. Fails when the shell has changed
# shape (no single </head>) rather than shipping it without the script.
FROM ${PHILO_BASE} AS oberon-shell
COPY oberon/scripts/inject-theme-boot.mjs oberon/web/philo-theme.js /tmp/oberon/
RUN node /tmp/oberon/inject-theme-boot.mjs /app/apps/web/dist/index.html /tmp/oberon/philo-theme.js /tmp/index.html

FROM ${PHILO_BASE}
# No --chown: the served files stay root-owned, read-only to the node user.
COPY --from=oberon-web /out/ /app/apps/web/dist/oberon/
COPY --from=oberon-shell /tmp/index.html /app/apps/web/dist/index.html
