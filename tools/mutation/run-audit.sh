#!/usr/bin/env bash
# tools/mutation/run-audit.sh — full mutation audit entry point (container or host).
set -euo pipefail

export TMPDIR="${TMPDIR:-/var/tmp/mutation-audit}"
SCRIPT_DIR="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
CLI="$SCRIPT_DIR/mutation-audit.mts"

if ! command -v node >/dev/null 2>&1; then
    echo "node is required for the mutation audit (Node 26+)." >&2
    exit 1
fi

mkdir -p "$TMPDIR"
exec node "$CLI" "$@"
