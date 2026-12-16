#!/bin/sh
# Caps every spindle workflow container at SPINDLE_CPUS CPUs: the nixery engine sets only a memory limit.
cpus="${SPINDLE_CPUS:-3}"
cap() { docker update --cpus "$cpus" "$1" >/dev/null 2>&1 && echo "capped $1 at $cpus CPUs"; }
for id in $(docker ps -q --filter label=org.tangled.pipeline/workflow_id); do cap "$id"; done
docker events --filter type=container --filter event=start --filter label=org.tangled.pipeline/workflow_id --format '{{.Actor.ID}}' |
  while read -r id; do cap "$id"; done
