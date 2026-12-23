#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

TARGET_TAG="${IMAGE_TAG:-latest}"
PREVIOUS_TAG=""
if [ -f .current_tag ]; then
  PREVIOUS_TAG="$(cat .current_tag)"
fi

echo "Deploying AuthGuard V2 (IMAGE_TAG=${TARGET_TAG})..."
export IMAGE_TAG="${TARGET_TAG}"

docker compose pull api frontend
docker compose up -d postgres redis
docker compose run --rm api npm run db:migrate
docker compose up -d --remove-orphans
docker compose restart nginx

echo "Waiting for /api/v2/health..."
HEALTHY=0
for i in $(seq 1 30); do
  if curl -fsS http://127.0.0.1/api/v2/health >/dev/null 2>&1; then
    HEALTHY=1
    break
  fi
  sleep 2
done

if [ "$HEALTHY" -ne 1 ]; then
  echo "Health check failed!"
  if [ -n "$PREVIOUS_TAG" ] && [ "$PREVIOUS_TAG" != "$TARGET_TAG" ]; then
    echo "Rolling back to IMAGE_TAG=${PREVIOUS_TAG}..."
    export IMAGE_TAG="${PREVIOUS_TAG}"
    docker compose pull api frontend || true
    docker compose up -d --remove-orphans
  fi
  exit 1
fi

echo "${TARGET_TAG}" > .current_tag
docker image prune -f >/dev/null 2>&1 || true
echo "AuthGuard V2 deployed successfully (${TARGET_TAG})."
