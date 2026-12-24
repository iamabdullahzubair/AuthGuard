#!/usr/bin/env bash
set -Eeuo pipefail

# Run from the production directory, with new configuration staged in incoming/.
sha=${1:?Expected commit SHA}
[[ $sha =~ ^[0-9a-f]{40}$ && -f .env ]]
exec 9>.deploy.lock
flock -n 9
umask 077
previous=$(mktemp -d .rollback.XXXXXXXX)
trap 'rm -rf "$previous"' EXIT
old_api=$(sed -n 's/^API_TAG=//p' .env | tail -1)
old_web=$(sed -n 's/^WEB_TAG=//p' .env | tail -1)
if [[ -z $old_api && -f .current_tag ]]; then
  old_api=$(<.current_tag)
  old_web=$old_api
fi
export API_TAG=$old_api WEB_TAG=$old_web
if [[ $2 == true ]]; then API_TAG=$sha; fi
if [[ $3 == true ]]; then WEB_TAG=$sha; fi
if [[ ! $API_TAG =~ ^[0-9a-f]{40}$ || ! $WEB_TAG =~ ^[0-9a-f]{40}$ ]]; then
  echo "Missing image tags. Run a full manual release on release/v2." >&2
  exit 1
fi

domain=authguard.duckdns.org
probe() {
  local base=http://127.0.0.1
  local opts=(--silent --max-time 5 --noproxy '*' --output /dev/null --write-out '%{http_code}')
  if docker compose exec -T nginx test -f "/etc/letsencrypt/live/$domain/fullchain.pem"; then
    base=https://$domain
    opts+=(--resolve "$domain:443:127.0.0.1")
  fi
  [[ $(curl "${opts[@]}" "$base/api/v2/health") == 200 ]] || return 1
  [[ $(curl "${opts[@]}" "$base/login") == 200 ]] || return 1
  timeout 10 docker compose exec -T api node --input-type=module - "$1" < incoming/readiness.mjs
}

verify() {
  local since deadline
  since=$(date +%s%3N)
  deadline=$((SECONDS + 100))
  while (( SECONDS < deadline )); do
    if probe "$since"; then return 0; fi
    sleep 3
  done
  echo "Readiness checks timed out" >&2
  return 1
}

rollback() {
  trap - ERR
  echo "Deployment failed" >&2
  if [[ -f $previous/docker-compose.yml ]]; then
    cp "$previous/docker-compose.yml" .
    cp "$previous"/nginx/*.conf nginx/
  fi
  if [[ -z $old_api || -z $old_web || ! -f $previous/docker-compose.yml ]]; then
    echo "No previous deployment available" >&2
    exit 1
  fi
  export API_TAG=$old_api WEB_TAG=$old_web IMAGE_TAG=$old_api
  echo "Restoring API $API_TAG and frontend $WEB_TAG. Database changes are retained."
  if docker compose up -d --remove-orphans &&
     docker compose up -d --force-recreate --no-deps nginx && verify; then
    echo "Rollback verified"
  else
    echo "ROLLBACK FAILED. Inspect containers and database compatibility immediately." >&2
  fi
  exit 1
}

cleanup_images() {
  local repo="ghcr.io/iamabdullahzubair/authguard-v2-$1" current=$2 prior=$3
  local refs ref tag
  # On a partial release we only know the rollback tag for the changed service.
  [[ $prior =~ ^[0-9a-f]{40}$ && $prior != "$current" ]] || return 0
  refs=$(docker image ls --format '{{.Repository}}:{{.Tag}}' "$repo") || return 1
  while IFS= read -r ref; do
    tag=${ref#"$repo:"}
    [[ $ref == "$repo:"* && $tag =~ ^[0-9a-f]{40}$ ]] || continue
    [[ $tag != "$current" && $tag != "$prior" ]] || continue
    docker image rm --no-prune "$ref" || echo "Could not remove $ref" >&2
  done <<< "$refs"
}

rotate_backups() {
  # Generated names sort chronologically by UTC timestamp.
  local LC_ALL=C file
  local -a dumps=()
  for file in backups/*.dump; do
    [[ $file =~ ^backups/[0-9]{8}T[0-9]{6}Z-[0-9a-f]{40}\.dump$ ]] || continue
    dumps+=("$file")
  done
  if (( ${#dumps[@]} > 5 )); then
    rm -f -- "${dumps[@]:0:${#dumps[@]}-5}"
  fi
}

if [[ -f docker-compose.yml ]]; then
  cp -r docker-compose.yml nginx "$previous/"
fi
mkdir -p nginx downloads
chmod 755 downloads
trap rollback ERR
cp incoming/docker-compose.yml .
cp incoming/nginx/*.conf nginx/
docker compose config -q
if [[ $2 == true ]]; then docker compose pull api; fi
if [[ $3 == true ]]; then docker compose pull frontend; fi
docker compose up -d --wait --wait-timeout 120 postgres redis
if [[ $2 == true ]]; then
  mkdir -p backups
  backup="backups/$(date -u +%Y%m%dT%H%M%SZ)-$sha.dump"
  docker compose exec -T postgres sh -ec 'pg_dump -Fc -U "$POSTGRES_USER" "$POSTGRES_DB"' > "$backup.tmp"
  docker compose exec -T postgres pg_restore --list < "$backup.tmp" >/dev/null
  mv "$backup.tmp" "$backup"
  echo "Database backup saved to $backup"
  docker compose run --rm api npm run db:migrate
fi
docker compose up -d --remove-orphans
docker compose up -d --force-recreate --no-deps nginx
verify
sed '/^API_TAG=/d; /^WEB_TAG=/d' .env > "$previous/env"
printf '\nAPI_TAG=%s\nWEB_TAG=%s\n' "$API_TAG" "$WEB_TAG" >> "$previous/env"
mv "$previous/env" .env
trap - ERR
cleanup_images api "$API_TAG" "$old_api" || echo "API image cleanup failed" >&2
cleanup_images web "$WEB_TAG" "$old_web" || echo "Web image cleanup failed" >&2
rotate_backups || echo "Backup rotation failed" >&2
echo "Verified API $API_TAG and frontend $WEB_TAG"
