# syntax=docker/dockerfile:1

FROM node:22-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498 AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable
WORKDIR /app

# All dependencies, for the build. pnpm reads the licence data from the store, which is a cache
# mount that only this RUN can see, so the raw list of the production packages is written here, in
# the same step as the install, for the About screen.
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile \
    && pnpm licenses list --prod --json > /tmp/licences.json

# Builds the admin app and the server.
FROM deps AS build
COPY tsconfig*.json vite.config.ts ./
COPY src ./src
COPY scripts ./scripts
RUN pnpm build
# Every production package, direct and transitive, with its licence. The script fails on an empty
# or invalid list, so that an image cannot ship without it.
RUN pnpm exec tsx scripts/third-party.ts < /tmp/licences.json > dist/third-party.json

# Production dependencies only.
FROM base AS prod-deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --prod

FROM node:22-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498 AS runtime
ENV NODE_ENV=production
ENV TZ=UTC
WORKDIR /app
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY drizzle ./drizzle
COPY package.json ./
COPY --chmod=0755 bin/shortforge /usr/local/bin/shortforge
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
ENTRYPOINT ["shortforge"]
CMD ["serve"]
