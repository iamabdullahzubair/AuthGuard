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
    *pg_dump*) echo dump ;;
    *pg_restore*) grep -q dump ;;
    *db:migrate*) [[ ${FAIL:-} != migration ]] ;;
    *"exec -T nginx test"*) return 1 ;;
  esac
}
export old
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
: > operations
bash incoming/deploy.sh "$new" false true
grep -q "API_TAG=$old" .env
grep -q "WEB_TAG=$new" .env
if grep -Eq 'db:migrate|pull api' operations; then exit 1; fi
bash incoming/deploy.sh "$new" true false
grep -q "API_TAG=$new" .env
grep -q "WEB_TAG=$new" .env
echo "Deployment tests passed"
