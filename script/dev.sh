#!/bin/sh
# Local dev stack: Postgres (Docker) + Go API (Docker, Go not needed on the host) + Next.js on :3100.
# Mirrors the production container (app/deploy/entrypoint.sh) without nginx: in dev, Next.js serves every path
# and calls the Go API through BE_URL. Ctrl-C stops Next.js and the API container; the database keeps running.
#
#   script/dev.sh                      start everything
#   BE_PORT=8090 script/dev.sh         Go API on another host port (default 8081; 8080 is often taken)
#   ATLAS_DB_CONTAINER=x script/dev.sh use another Postgres container name (default atlas-db)
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
FE=$ROOT/app/frontend
BE=$ROOT/app/backend
DB=${ATLAS_DB_CONTAINER:-atlas-db}
API=atlas-dev-api
BE_PORT=${BE_PORT:-8081}

command -v docker >/dev/null || { echo "dev.sh: Docker is required." >&2; exit 1; }
if [ ! -f "$FE/.env" ]; then
  echo "dev.sh: app/frontend/.env is missing. Run: cp app/frontend/.env.example app/frontend/.env, then set DATABASE_URL and SENTRA_*." >&2
  exit 1
fi

# 1. Database: reuse the container if it exists, otherwise create the README's throwaway one.
if docker container inspect "$DB" >/dev/null 2>&1; then
  docker start "$DB" >/dev/null
else
  docker run -d --name "$DB" -e POSTGRES_USER=atlas -e POSTGRES_PASSWORD=atlas -e POSTGRES_DB=atlas \
    -p 5433:5432 postgres:17 >/dev/null
  echo "dev.sh: created $DB. Make sure app/frontend/.env has DATABASE_URL=postgres://atlas:atlas@localhost:5433/atlas"
fi
i=0
until docker exec "$DB" pg_isready -q >/dev/null 2>&1; do
  i=$((i + 1)); [ "$i" -lt 30 ] || { echo "dev.sh: $DB did not become ready." >&2; exit 1; }
  sleep 1
done

# 2. Dependencies and migrations.
[ -d "$FE/node_modules" ] || (cd "$FE" && npm install)
(cd "$FE" && npm run db:migrate)

# 3. Go API in Docker. Same .env as Next.js; localhost inside the container means the container, so point it at the host.
STORAGE=$(sed -n 's/^STORAGE_DIR=//p' "$FE/.env" | tail -1)
case "${STORAGE:-./storage}" in /*) STORAGE_HOST=$STORAGE ;; *) STORAGE_HOST=$FE/${STORAGE#./} ;; esac
mkdir -p "$STORAGE_HOST"
ENVF=$(mktemp)
sed -e 's#localhost#host.docker.internal#g' -e 's#127\.0\.0\.1#host.docker.internal#g' "$FE/.env" > "$ENVF"

cleanup() {
  docker rm -f "$API" >/dev/null 2>&1 || true
  rm -f "$ENVF"
}
trap cleanup EXIT INT TERM
docker rm -f "$API" >/dev/null 2>&1 || true
docker run -d --name "$API" --env-file "$ENVF" \
  -e HOST=0.0.0.0 -e PORT=8080 -e STORAGE_DIR=/storage -v "$STORAGE_HOST":/storage \
  -v "$BE":/src -w /src -v atlas-gomod:/go/pkg/mod -v atlas-gocache:/root/.cache/go-build \
  -p "127.0.0.1:$BE_PORT:8080" golang:1.25-alpine go run ./cmd/atlas serve >/dev/null
docker logs -f "$API" 2>&1 | sed 's/^/[api] /' &
echo "dev.sh: Go API starting on http://127.0.0.1:$BE_PORT (first run compiles, give it a minute)"

# 4. Next.js in the foreground.
cd "$FE"
BE_URL=http://127.0.0.1:$BE_PORT npm run dev
