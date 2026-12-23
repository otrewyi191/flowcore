#!/usr/bin/env bash
# Install this script as the forced command on the restricted CI key.
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
[[ ${SSH_ORIGINAL_COMMAND:-} =~ ^deploy\ ([0-9a-f]{40})\ (sha256:[0-9a-f]{64})$ ]] || {
  echo 'Only a FlowCore deployment is permitted' >&2
  exit 64
}
revision=${BASH_REMATCH[1]}
digest=${BASH_REMATCH[2]}
# Continue after SSH disconnects. Close the lock FD before spawning Podman
# so its long-lived conmon never inherits the deployment lock.
exec systemd-run --quiet --wait --collect --unit="flowcore-deploy-$revision" \
  /usr/bin/flock -n --close /opt/flowcore/ci/deploy.lock \
  /opt/flowcore/ci/deploy.sh "$revision" "$digest"
