# ATLAS full-stack image (RFC-0001): nginx on PORT routes to Next.js (fe) and the Go API (be), one container.
# Build context: app/, plus the repo-root skills/ as named context "skills" (docs pages read them at build time):
#   docker build --build-context skills=skills -t atlas app

FROM golang:1.25-alpine AS be
WORKDIR /src
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend/ .
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/atlas ./cmd/atlas

FROM node:22-alpine AS fe-deps
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json* ./
RUN npm ci

FROM node:22-alpine AS fe
WORKDIR /app
COPY --from=fe-deps /app/node_modules ./node_modules
COPY frontend/ .
COPY --from=skills . /skills
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

# nginx base + the Node binary from the build stage (Alpine's own nginx package is not reliable).
FROM nginx:1.29-alpine AS runner
RUN apk add --no-cache libstdc++ libgcc
COPY --from=fe-deps /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    STORAGE_DIR=/app/storage \
    BE_URL=http://127.0.0.1:8080

RUN addgroup --system --gid 1001 nodejs && adduser --system --uid 1001 nextjs

COPY --from=fe /app/.next/standalone ./
COPY --from=fe /app/.next/static ./.next/static
COPY --from=be /out/atlas /usr/local/bin/atlas
COPY deploy/nginx.conf /etc/atlas/nginx.conf
COPY deploy/entrypoint.sh /usr/local/bin/atlas-entrypoint

RUN mkdir -p /app/storage && chmod +x /usr/local/bin/atlas-entrypoint && chown -R nextjs:nodejs /app
USER nextjs

# Attachments live here: mount a persistent volume.
VOLUME ["/app/storage"]

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1 || exit 1

ENTRYPOINT ["atlas-entrypoint"]
