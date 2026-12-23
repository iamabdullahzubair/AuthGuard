#!/usr/bin/env bash
# Exercise deployment decisions without a Docker daemon or production credentials.
set -euo pipefail
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/incoming"
cp -r deploy.sh docker-compose.yml readiness.mjs nginx "$work/incoming/"
cd "$work"
cp -r incoming/nginx .
echo legacy > docker-compose.yml
echo POSTGRES_DB=test > .env
old=$(printf 'a%.0s' {1..40})
new=$(printf 'b%.0s' {1..40})
stale=$(printf 'c%.0s' {1..40})
repo=ghcr.io/iamabdullahzubair/authguard-v2
echo "$old" > .current_tag

flock() { return 0; }
sleep() { SECONDS=$((SECONDS + 110)); }
curl() {
  if [[ ${FAIL:-} == frontend && $WEB_TAG != "$old" && ${!#} == */login ]]; then
    printf 503
  else
    printf 200
  fi
}
timeout() { shift; "$@"; }
docker() {
  echo "$API_TAG $WEB_TAG $*" >> operations
  case "$*" in
    "image ls "*)
      printf '%s\n' "${!#}:$old" "${!#}:$new" "${!#}:$stale" "${!#}:latest" "other:$stale"
      ;;
    *pg_dump*) echo dump ;;
    *pg_restore*) grep -q dump ;;
    *db:migrate*) [[ ${FAIL:-} != migration ]] ;;
    *"exec -T nginx test"*) return 1 ;;
  esac
}
export old new stale
export -f flock curl timeout docker sleep

if FAIL=migration bash incoming/deploy.sh "$new" true false >log 2>&1; then exit 1; fi
grep -q 'Rollback verified' log || { cat log; exit 1; }
grep -q '^legacy$' docker-compose.yml
grep -q "$old $old compose exec -T api node" operations
[[ $(cat backups/*.dump) == dump ]]
if FAIL=frontend bash incoming/deploy.sh "$new" false true >log 2>&1; then exit 1; fi
grep -q 'Readiness checks timed out' log
grep -q 'Rollback verified' log
grep -q '^legacy$' docker-compose.yml
if grep -Eq 'prune|image rm' operations; then exit 1; fi
touch "backups/manual copy.dump"
for day in {1..6}; do touch "backups/2000010${day}T000000Z-$old.dump"; done
: > operations
bash incoming/deploy.sh "$new" false true
[[ $(grep 'image rm' operations) == "$old $new image rm --no-prune $repo-web:$stale" ]]
[[ -f "backups/manual copy.dump" && ! -f backups/20000102T000000Z-$old.dump ]]
[[ -f backups/20000103T000000Z-$old.dump ]]
if grep -Eq ' (image|container) prune ' operations; then exit 1; fi
grep -q "API_TAG=$old" .env
grep -q "WEB_TAG=$new" .env
if grep -Eq 'db:migrate|pull api' operations; then exit 1; fi
: > operations
bash incoming/deploy.sh "$new" true false
[[ $(grep 'image rm' operations) == "$new $new image rm --no-prune $repo-api:$stale" ]]
files=(backups/*Z-*.dump)
[[ ${#files[@]} == 5 ]]
: > operations
bash incoming/deploy.sh "$new" false false
if grep -Eq 'image rm|prune' operations; then exit 1; fi
grep -q "API_TAG=$new" .env
grep -q "WEB_TAG=$new" .env
echo "Deployment tests passed"
