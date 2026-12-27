#!/usr/bin/env bash
# Defined runtime shim — the internal source-development surface.
#
# Locates a container engine, ensures the pinned image exists (builds it on
# first run or when tool pins change), mounts the target repo rw and
# runtime/ + lib/ + standards/ ro, then execs comply.mts inside the container.
#
# Usage: ./runtime/comply.sh            # local/agent loop (default): bootstrap + repair + verify
#        ./runtime/comply.sh --check-only  # read-only no-fix pass (tests + no-write checks)
#        ./runtime/comply.sh scan          # read-only no-fix pass, no bootstrap check (never adopts)
#
# `comply` is the always-use default; `--check-only` is the pipeline-style
# read-only pass, kept for the fixture tests and local no-write checks; `scan`
# is the install-less verb (same no-fix pass, bootstrap check skipped). The
# installed `defined` launcher is the public surface; this shim is gate
# development only.
#
# Engine preference is podman → docker: podman adheres more strictly to OCI
# semantics, so developing against it keeps the image honest; docker's
# leniency means anything that runs here runs there too.

set -euo pipefail

EXPLAIN="explain"
REFLECT="reflect"
AUDIT="audit"

# Map the default verb and the read-only/scan verbs to the runtime contract.
# `explain` passes through with its topic, `reflect` with its flags, and
# `audit` with its flags as the remaining arguments.
VERB="comply"
if [[ "${1:-}" == "--check-only" ]]; then
    VERB="verify"
    shift
elif [[ "${1:-}" == "${EXPLAIN}" ]]; then
    VERB="${EXPLAIN}"
    shift
elif [[ "${1:-}" == "${REFLECT}" ]]; then
    VERB="${REFLECT}"
    shift
elif [[ "${1:-}" == "${AUDIT}" ]]; then
    VERB="${AUDIT}"
    shift
elif [[ "${1:-}" == "scan" ]]; then
    VERB="scan"
    shift
fi

RUNTIME_DIR="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
GATE_ROOT="$(dirname "${RUNTIME_DIR}")"
LIB_DIR="${GATE_ROOT}/lib"
STANDARDS_DIR="${GATE_ROOT}/standards"

# Repo root comes from the invocation CWD's git root — never from where this
# script lives — so the gate can run against any checkout.
REPO_ROOT="$(git -C "${PWD}" rev-parse --show-toplevel)" || {
    # The report contract is one JSON line on stdout, and a caller reading the
    # pipe must be able to tell "could not run" from an empty run. The human
    # message stays on stderr.
    echo '{"status":"error","errors":[{"check":"git","kind":"execution","message":"not inside a git repository (run from within the target project)"}]}'
    echo "ERROR: not inside a git repository (run from within the target project)" >&2
    exit 1
}

# Repo identity for named shadow volumes (decision #3): dependencies are
# restored *inside* the container so host↔image ABI mismatches (e.g. Arch-built
# native modules) never leak in. Volumes are keyed by this hash so two checkouts
# of the same repo share one restore cache. The npm and nuget stores are
# machine-global content-addressed caches (`defined-npm`, `defined-nuget`),
# safe across concurrent runs, so a new worktree starts warm.
REPO_HASH="$(printf '%s' "${REPO_ROOT}" | sha256sum | cut -c1-12)"

if command -v podman >/dev/null 2>&1; then
    ENGINE="podman"
elif command -v docker >/dev/null 2>&1; then
    ENGINE="docker"
else
    echo "ERROR: no container engine found. Install podman or docker:" >&2
    echo "  see runtime/Containerfile for the supported base" >&2
    exit 1
fi

# Refuse a contradictory network choice before any engine work, as the
# installed launcher does.
if [[ -n "${DEFINED_OFFLINE:-}" && -n "${DEFINED_NETWORK:-}" && "${DEFINED_NETWORK}" != "none" ]]; then
    echo "ERROR: DEFINED_OFFLINE and DEFINED_NETWORK=${DEFINED_NETWORK} disagree — set one" >&2
    exit 1
fi

PINHASH="$(sha256sum "${RUNTIME_DIR}/tool-versions.env" | cut -c1-12)"
IMAGE="localhost/defined:${PINHASH}"

# Base image pins come from tool-versions.env — the single source of truth —
# and are injected as build args because FROM needs them before COPY.
# shellcheck source=runtime/tool-versions.env
source "${RUNTIME_DIR}/tool-versions.env"

if ! "${ENGINE}" image inspect "${IMAGE}" >/dev/null 2>&1; then
    # The container fixtures run in parallel on a cold host: each misses the
    # same tag and races the build. Serialise on the tag (one process builds
    # while the rest wait), then re-inspect so a waiter reuses the new image
    # instead of starting a second colliding build.
    BUILD_LOCK="${TMPDIR:-/tmp}/defined-build-${PINHASH}-$(id -u).lock"
    LOCKED=""
    if command -v flock >/dev/null 2>&1; then
        exec 9>"${BUILD_LOCK}"
        flock 9
        LOCKED=1
    fi
    if ! "${ENGINE}" image inspect "${IMAGE}" >/dev/null 2>&1; then
        echo "Building ${IMAGE} ..." >&2
        "${ENGINE}" build \
            -f "${RUNTIME_DIR}/Containerfile" \
            --build-arg "NODE_IMAGE_TAG=${NODE_IMAGE_TAG}" \
            --build-arg "NODE_IMAGE_DIGEST=${NODE_IMAGE_DIGEST}" \
            -t "${IMAGE}" "${GATE_ROOT}"
    fi
    if [[ -n "${LOCKED}" ]]; then
        flock -u 9
        exec 9>&-
    fi
fi

# Network mode mirrors cli/defined: the read-only guidance/report verbs need no
# network and default to `none`, which also sidesteps podman's pasta backend on
# hosts without the tun module. DEFINED_NETWORK overrides, DEFINED_OFFLINE
# forces `none`.
NET_ARGS=()
if [[ -n "${DEFINED_NETWORK:-}" ]]; then
    NET_ARGS=(--network="${DEFINED_NETWORK}")
elif [[ -n "${DEFINED_OFFLINE:-}" || "${VERB}" == "${EXPLAIN}" || "${VERB}" == "${REFLECT}" || "${VERB}" == "${AUDIT}" ]]; then
    NET_ARGS=(--network=none)
fi

# The image runs as non-root (uid 1000); map the invoking host user onto that
# uid so the mounted repo and the cache volumes stay writable. podman maps the
# host user to uid 1000 via --userns=keep-id; docker (rootful) runs the
# container as the host uid via --user. Either way the host user owns
# everything the gate writes, and no root is ever needed.
if [[ "${ENGINE}" == "podman" ]]; then
    USER_ARGS=("--userns=keep-id:uid=1000,gid=1000")
else
    USER_ARGS=(--user "$(id -u):$(id -g)")
fi

# Podman and docker create a nested volume's mount point *inside* the
# bind-mounted repo, as the namespace root: rootless podman lands it as
# 100000:100000, a path the invoking user cannot write afterwards. Create it
# here as the invoking user, and drop it again when the run leaves it empty.
# cli/defined carries the same logic for the launcher; comply-sh.test.mts holds
# this file's copy honest.
DEPS_DIR="${REPO_ROOT}/node_modules"
DEPS_ARGS=()
MADE_DEPS_DIR=""
if [[ "${VERB}" != "${EXPLAIN}" && "${VERB}" != "${REFLECT}" && "${VERB}" != "${AUDIT}" ]]; then
    DEPS_ARGS=(-v "defined-node-${PINHASH}-${REPO_HASH}:/repo/node_modules")
    # Label the per-repo volumes with their path, exactly as cli/defined does,
    # so `defined prune` can attribute a leftover after a fixture's temp repo
    # is gone. An existing volume makes `volume create` fail and the run's `-v`
    # mount auto-creates it anyway, so this is best effort.
    for kind in node cache; do
        "${ENGINE}" volume create \
            --label "defined.repo.path=${REPO_ROOT}" \
            "defined-${kind}-${PINHASH}-${REPO_HASH}" >/dev/null 2>&1 || true
    done
    if [[ ! -e "${DEPS_DIR}" ]]; then
        if mkdir -p "${DEPS_DIR}"; then
            MADE_DEPS_DIR=1
        fi
    elif [[ ! -w "${DEPS_DIR}" ]]; then
        # Left by an earlier container run: only root could chown it, so name the
        # one-off fix rather than failing the gate over it.
        echo "WARNING: ${DEPS_DIR} is not writable by you — a host install there will fail; clear it once with: rmdir ${DEPS_DIR}" >&2
    fi
fi

# The ratchet compares the working config with the base revision's. A caller
# that names one (CI passes the PR base, or the previous main tip) has it
# forwarded; otherwise the gate falls back to origin/HEAD inside the mount.
BASE_ARGS=()
if [[ -n "${DEFINED_BASE_REF:-}" ]]; then
    BASE_ARGS=(-e "DEFINED_BASE_REF=${DEFINED_BASE_REF}")
fi

# The verification concurrency bound: forwarded when the caller names one, so
# the container runs with the same bound the host asked for.
CONCURRENCY_ARGS=()
if [[ -n "${DEFINED_CONCURRENCY:-}" ]]; then
    CONCURRENCY_ARGS=(-e "DEFINED_CONCURRENCY=${DEFINED_CONCURRENCY}")
fi

# The consumer's .NET test-runner choice: forwarded when set, so the gate
# inside the container resolves the same CLI shape as the repo asked for.
DOTNET_RUNNER_ARGS=()
if [[ -n "${DOTNET_TEST_RUNNER:-}" ]]; then
    DOTNET_RUNNER_ARGS=(-e "DOTNET_TEST_RUNNER=${DOTNET_TEST_RUNNER}")
fi

# The explicit .NET workspace: forwarded when set so the container sees the
# same solution or project selection the host asked for.
TOOL_WORKSPACE_ARGS=()
if [[ -n "${TOOL_WORKSPACE:-}" ]]; then
    TOOL_WORKSPACE_ARGS=(-e "TOOL_WORKSPACE=${TOOL_WORKSPACE}")
fi

# Reflect is read-only and needs only the content cache read-only, to read the
# last timed run record; explain and audit mount no cache volumes either.
CACHE_ARGS=()
if [[ "${VERB}" == "${REFLECT}" ]]; then
    CACHE_ARGS=(
        -v "defined-cache-${PINHASH}-${REPO_HASH}:/home/node/.cache/defined:ro"
    )
elif [[ "${VERB}" != "${EXPLAIN}" && "${VERB}" != "${AUDIT}" ]]; then
    CACHE_ARGS=(
        -v "defined-npm:/home/node/.npm"
        -v "defined-nuget:/home/node/.nuget/packages"
        -v "defined-cache-${PINHASH}-${REPO_HASH}:/home/node/.cache/defined"
        -e "NUGET_PACKAGES=/home/node/.nuget/packages"
    )
fi

# The read-only guidance and report verbs never write the checkout.
REPO_MOUNT="${REPO_ROOT}:/repo"
if [[ "${VERB}" == "${EXPLAIN}" || "${VERB}" == "${REFLECT}" || "${VERB}" == "${AUDIT}" ]]; then
    REPO_MOUNT="${REPO_ROOT}:/repo:ro"
fi

# The container hostname is its container ID, so forward the host machine name
# for `--timings` identity metadata.
HOST_NAME="${DEFINED_HOST:-${HOSTNAME:-unknown}}"
HOST_ARGS=(-e "DEFINED_HOST=${HOST_NAME}")

# The shim runs the local checkout runtime: name it in the report's gate pin
# and forward the host checkout name for the report's repo slot.
LAUNCHER_REV="$(git -C "${REPO_ROOT}" rev-parse HEAD 2>/dev/null || true)"
LOCAL_RUNTIME_ARGS=(
    -e "DEFINED_LAUNCHER_REV=${LAUNCHER_REV}"
    -e "DEFINED_LOCAL_RUNTIME=1"
    -e "DEFINED_REPO_NAME=$(basename "${REPO_ROOT}")"
)

# Not exec: an empty mount point is removed whichever way the run ends, and the
# gate's status is the shim's status. The streams are captured synchronously so
# a failed run's stderr can be inspected for a network backend error with no
# reader race before every byte is replayed unchanged.
OUT_FILE="$(mktemp)"
ERR_FILE="$(mktemp)"
STATUS=0
"${ENGINE}" run --rm \
    "${USER_ARGS[@]}" \
    "${NET_ARGS[@]}" \
    -v "${REPO_MOUNT}" \
    -v "${RUNTIME_DIR}:/opt/defined/runtime:ro" \
    -v "${LIB_DIR}:/opt/defined/lib:ro" \
    -v "${STANDARDS_DIR}:/opt/defined/standards:ro" \
    "${DEPS_ARGS[@]}" \
    "${CACHE_ARGS[@]}" \
    "${BASE_ARGS[@]}" \
    "${CONCURRENCY_ARGS[@]}" \
    "${DOTNET_RUNNER_ARGS[@]}" \
    "${TOOL_WORKSPACE_ARGS[@]}" \
    "${HOST_ARGS[@]}" \
    "${LOCAL_RUNTIME_ARGS[@]}" \
    --workdir /repo \
    "${IMAGE}" "${VERB}" "$@" \
    >"${OUT_FILE}" 2>"${ERR_FILE}" || STATUS=$?
cat "${OUT_FILE}"
cat "${ERR_FILE}" >&2

if [[ -n "${MADE_DEPS_DIR}" ]]; then
    rmdir "${DEPS_DIR}" 2>/dev/null || true
fi
if [[ "${STATUS}" -ne 0 ]] && grep -qiE 'pasta|/dev/net/tun' "${ERR_FILE}"; then
    echo "HINT: the container network failed (pasta needs /dev/net/tun) — retry with DEFINED_NETWORK=host, or DEFINED_OFFLINE=1 to run without the network" >&2
fi
rm -f "${OUT_FILE}" "${ERR_FILE}"
exit "${STATUS}"
