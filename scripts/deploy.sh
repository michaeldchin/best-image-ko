#!/usr/bin/env bash
# Pull the latest main and redeploy the game with docker compose.
#
# Run on the NAS (or from the self-hosted runner job in
# .github/workflows/deploy.yml). It expects the repo to be cloned at the deploy
# path; docker-compose.yml and Caddyfile are made from the examples the first
# time if they are missing, and never overwritten afterwards.
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONTAINER="${CONTAINER_NAME:-best-image-ko}"
cd "$APP_DIR"

# Some NASes (UGOS) have Docker but no git on the host; run git in a throwaway
# container that mounts this repo, so pull still works.
if command -v git >/dev/null 2>&1; then
  git_cmd() { git -c safe.directory="$APP_DIR" "$@"; }
else
  git_cmd() {
    docker run --rm -v "$APP_DIR":/repo -w /repo alpine/git \
      -c safe.directory=/repo "$@"
  }
fi

echo "==> pulling main"
git_cmd pull --ff-only origin main

# First deploy on a fresh clone: create the local deploy files from the examples.
if [ ! -f docker-compose.yml ]; then
  cp docker-compose.caddy.example.yml docker-compose.yml
  echo "==> created docker-compose.yml from docker-compose.caddy.example.yml"
fi
if [ ! -f Caddyfile ] && grep -q '^  caddy:' docker-compose.yml; then
  cp Caddyfile.example Caddyfile
  echo "==> created Caddyfile from Caddyfile.example"
fi

echo "==> rebuilding"
# No `docker compose pull`: the game image is built here, not pulled.
docker compose up -d --build --remove-orphans

echo "==> waiting for health"
for _ in $(seq 1 30); do
  status="$(docker inspect --format='{{.State.Health.Status}}' "$CONTAINER" 2>/dev/null || echo starting)"
  if [ "$status" = "healthy" ]; then
    echo "==> deploy healthy"
    exit 0
  fi
  sleep 5
done

echo "!! container did not become healthy; recent logs:" >&2
docker compose logs --tail=100 >&2 || true
exit 1
