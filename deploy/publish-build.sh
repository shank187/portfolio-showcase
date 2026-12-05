#!/usr/bin/env bash
# Template: publish a static build into another app's running Nginx container without restarting it.
# The new build is staged beside the live one, swapped in with two renames, checked over HTTPS, and
# swapped back if any check fails. The previous build is kept on the host.
#   PROXY=<container> SITE=example.com HOST_ROOT=/var/www/site \
#   CONTAINER_ROOT=/usr/share/nginx/site bash deploy/publish-build.sh <build.tar.gz>
set -euo pipefail

archive=$1
: "${PROXY:?}" "${SITE:?}" "${HOST_ROOT:?}" "${CONTAINER_ROOT:?}"
test -d "$HOST_ROOT"
exec 9>/run/lock/site-release.lock
flock -n 9 # one release at a time

staged_host=$(mktemp -d "$HOST_ROOT-release.XXXXXXXX")
id=${staged_host##*.}
previous_host=$HOST_ROOT-before-$id
staged=$CONTAINER_ROOT-release-$id
previous=$CONTAINER_ROOT-before-$id
activated=false
host_backed_up=false
complete=false
rollback() {
  if "$complete"; then return; fi
  if "$host_backed_up" && [ ! -e "$HOST_ROOT" ]; then mv "$previous_host" "$HOST_ROOT"; fi
  if "$activated"; then
    docker exec "$PROXY" sh -ec 'mv "$1" "$3"; mv "$2" "$1"' sh "$CONTAINER_ROOT" "$previous" "$staged"
  fi
}
trap rollback EXIT

tar -xzf "$archive" --no-same-owner --no-same-permissions -C "$staged_host"
test -f "$staged_host/index.html"
# Keep old hashed assets so pages already open in a browser still load them.
if [ -d "$HOST_ROOT/_astro" ]; then
  cp -a --update=none "$HOST_ROOT/_astro/." "$staged_host/_astro/"
fi
chmod 0755 "$staged_host"
chown -R --reference="$HOST_ROOT" "$staged_host"
docker exec "$PROXY" mkdir "$staged"
docker cp "$staged_host/." "$PROXY:$staged/"
docker exec "$PROXY" nginx -t
docker exec "$PROXY" sh -ec 'mv "$1" "$3"; if ! mv "$2" "$1"; then mv "$3" "$1"; exit 1; fi' \
  sh "$CONTAINER_ROOT" "$staged" "$previous"
activated=true

verify() {
  local status
  status=$(curl -sS --max-time 10 --resolve "$SITE:443:127.0.0.1" -o /dev/null -w '%{http_code}' "https://$SITE$2")
  echo "$status $2"
  test "$status" = "$1"
}
verify 200 /
verify 303 /admin/
verify 401 /api/admin-messages

mv "$HOST_ROOT" "$previous_host"
host_backed_up=true
mv "$staged_host" "$HOST_ROOT"
complete=true
echo "Published. Previous build kept at $previous_host."
