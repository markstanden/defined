#!/usr/bin/env bash
# tools/mutation/run-container.sh — run the mutation audit in a capped container.
#
# Defaults to detached mode so an interactive client restart cannot cancel the
# audit. Use --foreground (or -f) to attach and tear the container down on exit;
# --force is forwarded to Stryker (a clean-run no-op while incremental is pinned
# false). The host repo is mounted at /work
# and host /var/tmp/mutation-audit as TMPDIR, with the invoking uid/gid mapped
# so artefacts stay host-writable. Stop gracefully with `podman stop -t 120`.
set -euo pipefail

IMAGE="${MUTATION_IMAGE:-defined-mutation:local}"
NAME="${MUTATION_CONTAINER:-defined-mutation}"
AUDIT_TMP="/var/tmp/mutation-audit"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

usage() {
    cat <<'EOF'
usage: tools/mutation/run-container.sh [--foreground|-f] [--force] [--help]

  --foreground, -f  run attached and remove the container on exit
  --force           forward --force to Stryker (no-op while incremental is pinned false)
  --help            print this message
EOF
    return 0
}

foreground=false
force=false
for arg in "$@"; do
    case "$arg" in
    --foreground | -f)
        foreground=true
        ;;
    --force)
        force=true
        ;;
    --help | -h)
        usage
        exit 0
        ;;
    *)
        echo "unknown argument: $arg" >&2
        usage >&2
        exit 2
        ;;
    esac
done

if ! podman image exists "$IMAGE"; then
    echo "missing image $IMAGE; build it with: podman build -t $IMAGE tools/mutation" >&2
    exit 1
fi

if podman container exists "$NAME"; then
    if [[ "$(podman inspect --format '{{.State.Running}}' "$NAME")" == "true" ]]; then
        echo "mutation container $NAME is already running" >&2
        exit 1
    fi
    podman rm "$NAME" >/dev/null
fi

mkdir -p "$AUDIT_TMP"

podman_args=(
    --name "$NAME"
    --init
    --userns=keep-id
    --user "$(id -u):$(id -g)"
    --cpus=12
    --memory=8g
    --memory-swap=8g
    --pids-limit=1024
    -v "$REPO_ROOT:/work:rw"
    -v "$AUDIT_TMP:$AUDIT_TMP:rw"
    -w /work
    -e HOME=/tmp
    -e TMPDIR="$AUDIT_TMP"
)

audit_command=(bash tools/mutation/run-audit.sh)
if [[ "$force" == true ]]; then
    audit_command+=(--force)
fi

if [[ "$foreground" == true ]]; then
    exec podman run --rm "${podman_args[@]}" "$IMAGE" "${audit_command[@]}"
fi

podman run -d "${podman_args[@]}" "$IMAGE" "${audit_command[@]}"
echo "started $NAME; follow logs: podman logs -f $NAME"
echo "stop gracefully: podman stop -t 120 $NAME"
