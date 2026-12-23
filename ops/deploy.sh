#!/usr/bin/env bash
# Installed under /opt/flowcore/ci. Never execute code supplied over SSH.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
[[ $# == 2 && $1 =~ ^[0-9a-f]{40}$ && $2 =~ ^sha256:[0-9a-f]{64}$ ]] || exit 64
revision=$1
digest=$2
repo=docker.io/otrewyi191/flowcore
candidate="$repo@$digest"
probe=flowcore-preflight

healthy() {
  local n
  for n in {1..30}; do
    if podman exec "$1" /flowcore healthcheck >/dev/null 2>&1; then return 0; fi
    sleep 0.5
  done
  echo "$1 failed healthcheck" >&2
  return 1
}

check_proxy() {
  [[ $(curl -fsS --retry 2 --max-time 8 "$url/api/health") == ok ]]
}

# Check live state, disk and the registry before interrupting the existing writer.
read -r url < public-url
[[ $url =~ ^https://[a-zA-Z0-9.-]+:[0-9]+$ ]]
read -r previous < active-image
[[ $previous =~ ^docker\.io/otrewyi191/flowcore@sha256:[0-9a-f]{64}$ ]]
[[ -d backups && -d data && ! -L data && -s data/flowcore.db && -x run-app.sh ]]
if mountpoint -q data || podman container exists "$probe"; then exit 73; fi
previous_id=$(podman image inspect --format '{{.Id}}' "$previous")
[[ $(podman inspect --format '{{.Image}}' flowcore) == "$previous_id" ]]
healthy flowcore
check_proxy
timeout 180 podman pull "$candidate"
[[ $(podman image inspect --format '{{.Digest}}' "$candidate") == "$digest" ]]
[[ $(podman image inspect --format '{{index .Labels "org.opencontainers.image.revision"}}' "$candidate") == "$revision" ]]
[[ $(podman image inspect --format '{{.Architecture}}' "$candidate") == amd64 ]]
if [[ $previous == "$candidate" ]]; then
  echo "$revision already active"
  exit 0
fi
free_kb=$(df -Pk . | awk 'END {print $4}')
data_kb=$(du -sk data | cut -f1)
(( free_kb > 2 * data_kb + 1048576 )) || { echo 'Insufficient backup space' >&2; exit 73; }
backup=$(mktemp -d "$PWD/backups/ci-$(date -u +%Y%m%d-%H%M%S)-XXXXXXXX")
cp -p active-image run-app.sh "$backup/"
printf '%s\n' "$candidate" > "$backup/next-image"
printf '%s\n' "$revision" > "$backup/revision"
echo "Deploying $revision. Recovery directory $backup"

# The original directory is never opened by the new binary. If a migration
# fails, the original WAL, uploads and DB remain together for the old writer.
recover() {
  local rc=$?
  trap - EXIT
  set +e
  echo "Restoring $previous" >&2
  if podman container exists "$probe"; then podman rm -f "$probe" || exit 90; fi
  if [[ -d "$backup/data" ]]; then
    if podman container exists flowcore; then podman rm -f flowcore || exit 91; fi
    if [[ -d data ]]; then mv -T data "$backup/rejected" || exit 92; fi
    mv -T "$backup/data" data || exit 93
    cp -p "$backup/active-image" active-image || exit 94
  fi
  if podman container exists flowcore; then
    podman start flowcore
  else
    ./run-app.sh
  fi
  if healthy flowcore && check_proxy; then
    echo 'Rollback healthy'
  else
    echo 'Manual recovery required' >&2
    exit 95
  fi
  exit "$rc"
}
trap recover EXIT
podman stop -t 15 flowcore
cp -a --reflink=auto data "$backup/stage"
podman run -d --pull=never --network none --name "$probe" --stop-signal SIGINT \
  --memory 192m --pids-limit 80 --security-opt=no-new-privileges --cap-drop ALL --read-only \
  -v "$backup/stage:/data:rw" "$candidate"
healthy "$probe"
podman stop -t 15 "$probe"
podman rm "$probe"
podman rm flowcore
mv -T data "$backup/data"
mv -T "$backup/stage" data
mv -T "$backup/next-image" active-image
./run-app.sh
healthy flowcore
[[ $(podman inspect --format '{{.Image}}' flowcore) == "$(podman image inspect --format '{{.Id}}' "$candidate")" ]]
check_proxy
trap - EXIT
echo "Active $candidate"
