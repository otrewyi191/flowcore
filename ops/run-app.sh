#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
read -r image < active-image
[[ $image =~ ^docker\.io/otrewyi191/flowcore@sha256:[0-9a-f]{64}$ ]]
exec podman run -d --pull=missing --name flowcore --network flowcore-net --ip 10.89.36.2 \
  --restart always --stop-signal SIGINT --memory 192m --pids-limit 80 --log-opt max-size=10m \
  --security-opt=no-new-privileges --cap-drop ALL --read-only -v "$PWD/data:/data:rw" "$image"
