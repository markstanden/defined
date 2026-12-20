#!/usr/bin/env bash
# tools/mutation/run-container.sh — run the full mutation audit in a capped container.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
CLI="$SCRIPT_DIR/mutation-container.mts"

if ! command -v node >/dev/null 2>&1; then
    echo "node is required for the mutation container wrapper (Node 26+)." >&2
    exit 1
fi

export MUTATION_AUDIT_HOST_TMP="${MUTATION_AUDIT_HOST_TMP:-/var/tmp/mutation-audit}"
exec node "$CLI" "$@"
