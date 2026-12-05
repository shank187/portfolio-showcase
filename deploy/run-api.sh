#!/usr/bin/env bash
# Template: run the API as a locked-down container with no published ports.
#   ORIGIN=https://example.com ADMIN_USER=owner bash deploy/run-api.sh
set -euo pipefail

: "${ORIGIN:?set ORIGIN, e.g. https://example.com}"
: "${ADMIN_USER:?set ADMIN_USER}"
api=$(cd "$(dirname "$0")/../api" && pwd)
network=portfolio-private
data=type=volume,source=portfolio-data,target=/data

docker network inspect "$network" >/dev/null 2>&1 || docker network create "$network" >/dev/null
docker volume create portfolio-data >/dev/null
docker run --rm --mount "$data" node:24-alpine sh -c 'chown 1000:1000 /data && chmod 0700 /data'

# Run `npm ci --prefix api` first: the code is mounted read-only.
docker run -d --name portfolio-api --network "$network" --restart unless-stopped --init \
  --user 1000:1000 --read-only --cap-drop ALL --security-opt no-new-privileges \
  --memory 256m --cpus 0.75 --pids-limit 80 \
  --mount type=bind,source="$api",target=/app/api,readonly \
  --mount "$data" \
  -e PORTFOLIO_ORIGIN="$ORIGIN" -e PORTFOLIO_DATA_DIR=/data -e PORTFOLIO_ADMIN_USER="$ADMIN_USER" \
  node:24-alpine node /app/api/vps/server.js
