#!/usr/bin/env bash
# tools/mutation/run-audit.sh — container entry point for the full audit.
#
# Refreshes lcov first so the summary's covered-survivor column is current,
# then runs Stryker with the run log teed for the dry-run net time, then writes
# the per-module summary and survivor ledger under .mutation-testing/summary/.
set -euo pipefail

export TMPDIR="${TMPDIR:-/var/tmp/mutation-audit}"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
mkdir -p "$TMPDIR"

force=false
for arg in "$@"; do
    case "$arg" in
    --force | -f)
        force=true
        ;;
    --help | -h)
        echo "usage: tools/mutation/run-audit.sh [--force]"
        exit 0
        ;;
    *)
        echo "unknown argument: $arg" >&2
        exit 2
        ;;
    esac
done

cd "$REPO_ROOT"
mkdir -p .mutation-testing

npm --prefix tools/mutation run mutation:coverage

if [[ "$force" == true ]]; then
    npm --prefix tools/mutation run mutation -- --force 2>&1 | tee .mutation-testing/run.log
else
    npm --prefix tools/mutation run mutation 2>&1 | tee .mutation-testing/run.log
fi

npm --prefix tools/mutation run mutation:summary
npm --prefix tools/mutation run mutation:baseline
