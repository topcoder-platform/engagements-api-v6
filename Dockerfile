# syntax=docker/dockerfile:1.7
# Keep build tooling aligned with the version used by local development.
ARG NODE_VERSION=26.13.1

# ---- Base Stage ----
FROM node:${NODE_VERSION}-alpine AS base
RUN apk upgrade --no-cache && apk add --no-cache 'zlib>=1.4-r0' openssl
WORKDIR /usr/src/app

# ---- Tooling Stage ----
FROM base AS tooling
# Pin build tooling so dependency resolution remains reproducible.
RUN npm install -g pnpm@11.15.1

# ---- Dependencies Stage ----
FROM tooling AS deps
# Copy dependency-defining files
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY tools ./tools
# Install dependencies
RUN pnpm install --frozen-lockfile
COPY prisma ./prisma
COPY prisma.config.ts ./
RUN DATABASE_URL="postgresql://user:pass@localhost:5432/db?schema=public" pnpm prisma:generate

# ---- Build Stage ----
FROM tooling AS build
COPY --from=deps /usr/src/app/node_modules ./node_modules
COPY . .
RUN pnpm run test:dependency-compat
# Build the application
RUN pnpm build

# ---- Production Dependencies Stage ----
FROM tooling AS prod-deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY tools ./tools
COPY prisma ./prisma
COPY prisma.config.ts ./
# Install into a clean virtual store so build-only packages are absent from the
# final image. Download the migration engine during the build and generate the
# client with the same locked Prisma CLI that runs startup migrations.
RUN pnpm install --prod --frozen-lockfile --ignore-scripts \
  && pnpm rebuild @prisma/engines \
  && pnpm exec prisma generate --schema prisma/schema.prisma

# ---- Production Stage ----
# Install Alpine's dynamically linked Node.js build so the runtime uses the
# distribution-patched OpenSSL libraries instead of Node's bundled copy.
FROM alpine:3.24 AS production
ARG NODE_VERSION
RUN apk upgrade --no-cache \
  && apk add --no-cache 'libcrypto3>=3.5.9-r1' 'libssl3>=3.5.9-r1' 'zlib>=1.4-r0' 'nodejs-current~26.13.1' openssl \
  && test "$(node -p 'process.versions.node')" = "${NODE_VERSION}" \
  && addgroup -S app \
  && adduser -S -D -H -u 10001 -G app app
WORKDIR /usr/src/app
ENV NODE_ENV=production
# Copy built application from the build stage
COPY --chown=app:app --from=build /usr/src/app/dist ./dist
# Copy production dependencies from the deps stage
COPY --chown=app:app --from=prod-deps /usr/src/app/node_modules ./node_modules
COPY --chown=app:app --from=build /usr/src/app/package.json ./package.json
COPY --chown=app:app --from=build /usr/src/app/prisma ./prisma
COPY --chown=app:app --from=build /usr/src/app/prisma.config.ts ./prisma.config.ts
COPY --chown=app:app --chmod=755 appStartUp.sh ./appStartUp.sh

# Public RDS roots for verified PostgreSQL connections.
ADD --checksum=sha256:b1711d12bae51838581281e23b6cb97b1074016873b4dafc80ed14002462dd77 --chmod=0444 \
    https://truststore.pki.rds.amazonaws.com/us-east-1/us-east-1-bundle.pem /etc/ssl/certs/rds-us-east-1.pem

USER app

# Expose the application port
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=3 \
  CMD ["node", "-e", "const r=require('node:http').get('http://127.0.0.1:3000/v6/engagements/health',r=>{r.resume();process.exit(r.statusCode>=200&&r.statusCode<300?0:1)});r.setTimeout(4000,()=>{r.destroy();process.exit(1)});r.on('error',()=>process.exit(1))"]

# Apply pending migrations before starting the application.
CMD ["./appStartUp.sh"]
