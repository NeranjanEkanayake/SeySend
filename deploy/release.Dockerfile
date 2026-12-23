ARG NODE_BASE
FROM ${NODE_BASE} AS base
ARG DEBIAN_SNAPSHOT
# Debian verifies the snapshot against the base image's archive keyring.
RUN test -n "$DEBIAN_SNAPSHOT" && \
    printf 'deb [check-valid-until=no signed-by=/usr/share/keyrings/debian-archive-keyring.gpg] http://snapshot.debian.org/archive/debian/%s/ bookworm main\n' "$DEBIAN_SNAPSHOT" > /etc/apt/sources.list && \
    printf 'deb [check-valid-until=no signed-by=/usr/share/keyrings/debian-archive-keyring.gpg] http://snapshot.debian.org/archive/debian-security/%s/ bookworm-security main\n' "$DEBIAN_SNAPSHOT" >> /etc/apt/sources.list && \
    printf 'Dir::Etc::sourceparts "-";\n' > /etc/apt/apt.conf.d/99snapshot && \
    apt-get -o APT::Update::Error-Mode=any update && apt-get install -y --no-install-recommends openssl ca-certificates
WORKDIR /app

FROM base AS web
COPY app/ ./
ENV CI=1 EXPO_NO_DOTENV=1 EXPO_NO_TELEMETRY=1
RUN npm ci && npm run typecheck
RUN --network=none ./node_modules/.bin/expo export --platform web --clear
FROM scratch AS export
COPY --from=web /app/dist/ /

FROM base AS build
COPY backend/ ./
RUN npm ci && ./node_modules/.bin/prisma generate && npm run build && npm prune --omit=dev && \
    test -f dist/src/startTemplateWorker.js && test -f node_modules/prisma/build/index.js

FROM base AS runtime
RUN apt-get install -y --no-install-recommends tini ffmpeg && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/prisma ./prisma
COPY --from=build --chown=node:node /app/package.json ./
RUN mkdir -p /data/media && chown node:node /data/media
USER node
EXPOSE 4000
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/src/server.js"]
