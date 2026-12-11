# syntax=docker/dockerfile:1

FROM node:22-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498 AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable
WORKDIR /app

# All dependencies, for the build.
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile

# Builds the admin app and the server.
FROM deps AS build
COPY tsconfig*.json vite.config.ts ./
COPY src ./src
COPY scripts ./scripts
RUN pnpm build
# The About screen lists every production package, direct and transitive, with its licence. pnpm
# reads the package index from the store, which is a cache mount that only a RUN with the mount
# can see; the install before it refills the store if the cache was pruned. The script fails on an
# empty list, so that a broken pipe cannot ship an image without the list.
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile \
    && pnpm licenses list --prod --json | pnpm exec tsx scripts/third-party.ts > dist/third-party.json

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
