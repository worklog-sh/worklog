# syntax=docker/dockerfile:1

FROM node:22-bookworm-slim AS build
WORKDIR /app

COPY package.json package-lock.json tsconfig.json tsconfig.build.json ./
# better-sqlite3 ships prebuilt binaries; skip npm's implicit node-gyp rebuild.
RUN npm ci --ignore-scripts

COPY src ./src
COPY templates ./templates
RUN npm run build && npm prune --omit=dev --ignore-scripts

FROM node:22-bookworm-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    WORKLOG_NO_TELEMETRY=1 \
    WORKLOG_NO_UPDATE_NOTIFIER=1 \
    WORKLOG_DB_PATH=/tmp/worklog/log.db

COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/templates ./templates

USER node

CMD ["node", "/app/dist/bin.js", "mcp"]
