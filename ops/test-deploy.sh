#!/usr/bin/env bash
# No registry, network, credentials, container engine or production data needed.
set -euo pipefail
cd "$(dirname "$0")"
test_root=$(mktemp -d)
trap 'rm -rf -- "$test_root"' EXIT
mkdir -p "$test_root"/{bin,ci,backups,data/uploads,state}
cp deploy.sh "$test_root/ci/"
cp run-app.sh "$test_root/"
cd "$test_root"
chmod +x ci/deploy.sh run-app.sh
export PATH="$PWD/bin:$PATH"
export REV OLD NEW
REV=$(printf 'a%.0s' {1..40})
OLD=docker.io/otrewyi191/flowcore@sha256:$(printf '1%.0s' {1..64})
NEW=docker.io/otrewyi191/flowcore@sha256:$(printf '2%.0s' {1..64})
printf '%s\n' "$OLD" > active-image
printf '%s\n' "$OLD" > state/flowcore
printf '%s\n' 'https://flowcore.invalid:8443' > public-url
echo old > data/flowcore.db
echo old > data/uploads/file
echo old > data/flowcore.db-wal
cat >bin/systemd-run <<'SH'
#!/usr/bin/env bash
set -eu
[[ $1 == --quiet && $2 == --scope && $3 == podman ]]
shift 2
exec "$@"
SH
cat >bin/curl <<'SH'
#!/usr/bin/env bash
set -eu
if [[ -e state/bad-proxy && $(cat state/flowcore) == "$NEW" ]]; then exit 1; fi
echo ok
SH
cat >bin/podman <<'SH'
#!/usr/bin/env bash
set -eu
case $1 in
  image)
    case $4 in
      '{{.Id}}') echo "$5";;
      '{{.Digest}}') echo "${5##*@}";;
      '{{.Architecture}}') echo amd64;;
      *revision*) echo "$REV";;
      *) exit 2;;
    esac;;
  inspect) cat "state/$4";;
  exec) test -s "state/$2";;
  container) test -f "state/$3";;
  pull|start) :;;
  stop) echo stopped >> state/stops;;
  rm) rm "state/${!#}";;
  run)
    while [[ $# -gt 1 ]]; do
      case $1 in
        --name) name=$2;;
        -v) stage=${2%:/data:rw};;
      esac
      shift
    done
    echo "$1" > "state/$name"
    if [[ $name == flowcore-preflight ]]; then
      echo migrated > "$stage/flowcore.db"
      if [[ -e state/bad-migration ]]; then exit 1; fi
    fi;;
  *) exit 2;;
esac
SH
chmod +x bin/*
deploy() { ./ci/deploy.sh "$REV" "${NEW##*@}"; }
expect_old() {
  grep -Fxq "$OLD" active-image
  grep -Fxq "$OLD" state/flowcore
  grep -Fxq old data/flowcore.db
  grep -Fxq old data/flowcore.db-wal
  grep -Fxq old data/uploads/file
  test ! -e state/flowcore-preflight
}
if ./ci/deploy.sh "$REV" 'sha256:not-a-digest'; then exit 1; fi
if ./ci/deploy.sh "$(printf 'b%.0s' {1..40})" "${NEW##*@}"; then exit 1; fi
test ! -e state/stops
for failure in bad-migration bad-proxy; do
  touch "state/$failure"
  if deploy; then exit 1; fi
  expect_old
  rm "state/$failure"
done
deploy
grep -Fxq "$NEW" active-image
grep -Fxq "$NEW" state/flowcore
grep -Fxq migrated data/flowcore.db
grep -Fxq old data/uploads/file
grep -Fxq old backups/*/data/flowcore.db
stops=$(wc -l < state/stops)
deploy
test "$(wc -l < state/stops)" = "$stops"
echo 'OK: invalid input, revision mismatch, migration failure, proxy rollback, success, replay'
