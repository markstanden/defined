// Tests for cli/defined: the installed host launcher (decision #25).
//
// The launcher is bash; unit tests inject fake `podman`/`docker`/`git`
// executables on PATH (no real engine needed) and assert on the recorded
// invocations. Each fake writes its argv to a log file, so engine choice,
// mount modes, image selection and arg forwarding are all observable.
// Run: node --test cli/defined.test.mts

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import {
    chmod,
    mkdtemp,
    mkdir,
    readFile,
    rm,
    stat,
    symlink,
    writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { escapeRegex } from "../runtime/core/regex-escape.mts";

const LAUNCHER = resolve(import.meta.dirname, "defined");
const INSTALL_SH = resolve(import.meta.dirname, "install.sh");
const IMAGE_REPO = "ghcr.io/markstanden/defined";

/** Full remote revision whose 12-char prefix is the pin used in tests. */
const REMOTE_REV = "87fe682a2339fa854560a286276e831df71a8ab5";
const PIN = REMOTE_REV.slice(0, 12);
const LAUNCHER_SHORT = REMOTE_REV.slice(0, 7);
/** A stale revision, used to prove the drift verdicts. */
const STALE_REV = "3f9c1a2" + "0".repeat(33);

/** True when some output line contains every given fragment. */
function hasLine(stdout: string, ...fragments: string[]): boolean {
    return stdout
        .split("\n")
        .some((line) => fragments.every((fragment) => line.includes(fragment)));
}

/** The launching user's uid, as the fake engine reports it for a mount point. */
function hostUid(): string {
    const uid = process.getuid?.();
    assert.ok(uid !== undefined, "the launcher is POSIX-only");
    return String(uid);
}

interface LauncherRun {
    status: number;
    stdout: string;
    stderr: string;
    log: string[];
    curlLog: string[];
    /** What the fake engine saw at FAKE_RUN_OBSERVE when it was invoked. */
    observed: string[];
}

interface Fixture {
    root: string;
    bin: string;
    repo: string;
    /** Where `update` installs the launcher (DEFINED_BIN_DIR). */
    install: string;
    /** A fake raw.githubusercontent.com checkout served by fake curl. */
    remote: string;
}

/**
 * Temp dir + fake bin + a git repo containing the given .defined.json.
 * `pin` is either a version string, a full config object (for versionless
 * configs), or undefined (no .defined.json at all).
 */
async function makeFixture(
    pin?: string | Record<string, unknown>,
): Promise<Fixture> {
    const root = await mkdtemp(join(tmpdir(), "quality-launcher-"));
    const bin = join(root, "bin");
    const repo = join(root, "repo");
    const install = join(root, "install");
    const remote = join(root, "remote");
    await mkdir(bin);
    await mkdir(repo);
    await mkdir(install);
    await mkdir(join(remote, "cli"), { recursive: true });
    // The fake downloader serves the real launcher + installer, so the
    // installer's embedded checksum and the launcher bytes stay a matched pair.
    await writeFile(join(remote, "cli", "defined"), await readFile(LAUNCHER));
    await writeFile(
        join(remote, "cli", "install.sh"),
        await readFile(INSTALL_SH),
    );
    if (typeof pin === "string") {
        await writeFile(
            join(repo, ".defined.json"),
            `${JSON.stringify({ version: pin })}\n`,
        );
    } else if (pin !== undefined) {
        await writeFile(
            join(repo, ".defined.json"),
            `${JSON.stringify(pin)}\n`,
        );
    }
    return { root, bin, repo, install, remote };
}

/** Run a test body against a fresh fixture, always cleaning up. */
async function withFixture<T>(
    pin: string | Record<string, unknown> | undefined,
    fn: (fixture: Fixture) => Promise<T>,
): Promise<T> {
    const fixture = await makeFixture(pin);
    try {
        return await fn(fixture);
    } finally {
        await rm(fixture.root, { recursive: true, force: true });
    }
}

/**
 * Write a fake engine (podman/docker). Behaviour is controlled by env vars
 * read from its own environment at invocation time:
 *   FAKE_INSPECT_FAIL=1   → `image inspect` exits 1 (image absent)
 *   FAKE_DIGEST=<digest>  → printed by `image inspect --format ...`
 *   FAKE_MANIFEST_FAIL=1  → `manifest inspect` exits 1 (tag unknown/offline)
 *   FAKE_MANIFEST_ERROR=… → the failure message (default "manifest unknown")
 *   FAKE_PULL_FAIL=1      → `pull` exits 1 (offline)
 *   FAKE_VOLUME_FAIL=1    → `volume rm` exits 1 (prune is best-effort)
 *   FAKE_VOLUME_INSPECT_FAIL=1 → `volume inspect` exits 1 (labels unreadable)
 *   FAKE_NO_ENGINE=1      → `--version`/inspect succeed but do nothing
 *   FAKE_RUN_OBSERVE=<p>  → `run` records what is at path <p> as
 *                           present:<uid>:<entries> or absent:0:0
 *   FAKE_RUN_LEAVE=<name> → `run` writes <name> into FAKE_RUN_OBSERVE
 *   FAKE_RUN_STDOUT=<text> → `run` prints <text> on stdout
 *   FAKE_RUN_STDERR=<text> → `run` prints <text> on stderr
 *   FAKE_RUN_EXIT=<n>     → `run` exits with status <n>
 * Every invocation is appended to <bin>/<name>.log as a single line.
 */
async function fakeEngine(
    bin: string,
    name: string,
    env: Record<string, string> = {},
): Promise<void> {
    const logPath = join(bin, `${name}.log`);
    const observePath = join(bin, "observe.log");
    const envAssign = Object.entries(env)
        .map(([k, v]) => `export ${k}="${v}"`)
        .join("\n");
    const script = `#!/usr/bin/env bash
${envAssign}
printf '%s\\n' "$*" >> "${logPath}"
if [[ "$1" == "--version" ]]; then
    echo "${name} version 9.9.9"
    exit 0
fi
if [[ "$1" == "image" && "$2" == "inspect" ]]; then
    if [[ "\${FAKE_INSPECT_FAIL:-0}" == "1" ]]; then
        exit 1
    fi
    echo "\${FAKE_DIGEST:-}"
    exit 0
fi
if [[ "$1" == "manifest" && "$2" == "inspect" ]]; then
    if [[ "\${FAKE_MANIFEST_FAIL:-0}" == "1" ]]; then
        echo "\${FAKE_MANIFEST_ERROR:-manifest unknown}" >&2
        exit 1
    fi
    exit 0
fi
if [[ "$1" == "pull" ]]; then
    [[ "\${FAKE_PULL_FAIL:-0}" == "1" ]] && exit 1 || exit 0
fi
if [[ "$1" == "volume" ]]; then
    case "\${2:-}" in
        ls)
            [[ "\${FAKE_VOLUME_LS_FAIL:-0}" == "1" ]] && exit 1
            cat "\${FAKE_VOLUMES_FILE:-/dev/null}"
            exit 0
            ;;
        inspect)
            [[ "\${FAKE_VOLUME_INSPECT_FAIL:-0}" == "1" ]] && exit 1
            shift 2
            [[ "\${1:-}" == "--format" ]] && shift 2
            declare -A LP=()
            if [[ -n "\${FAKE_LABELS_FILE:-}" && -f "\${FAKE_LABELS_FILE}" ]]; then
                while IFS="$(printf '\\t')" read -r n p; do
                    LP["$n"]="$p"
                done < "\${FAKE_LABELS_FILE}"
            fi
            for name in "$@"; do
                printf '%s\\t%s\\n' "$name" "\${LP[$name]:-}"
            done
            exit 0
            ;;
        create)
            [[ "\${FAKE_VOLUME_CREATE_FAIL:-0}" == "1" ]] && exit 1 || exit 0
            ;;
        *)
            [[ "\${FAKE_VOLUME_FAIL:-0}" == "1" ]] && exit 1 || exit 0
            ;;
    esac
fi
if [[ "$1" == "run" ]]; then
    if [[ "$*" == *RECENT_CHANGES.txt* && -n "\${FAKE_RECENT_CHANGES:-}" ]]; then
        printf '%s\\n' "\${FAKE_RECENT_CHANGES}"
    fi
    if [[ -n "\${FAKE_RUN_OBSERVE:-}" ]]; then
        if [[ -d "\${FAKE_RUN_OBSERVE}" ]]; then
            printf 'present:%s:%s\\n' "$(stat -c %u "\${FAKE_RUN_OBSERVE}")" "$(ls -A "\${FAKE_RUN_OBSERVE}" | wc -l)" >> "${observePath}"
        else
            printf 'absent:0:0\\n' >> "${observePath}"
        fi
    fi
    if [[ -n "\${FAKE_RUN_LEAVE:-}" && -d "\${FAKE_RUN_OBSERVE:-}" ]]; then
        printf 'x\\n' > "\${FAKE_RUN_OBSERVE}/\${FAKE_RUN_LEAVE}"
    fi
    if [[ -n "\${FAKE_RUN_STDOUT:-}" ]]; then
        printf '%s\\n' "\${FAKE_RUN_STDOUT}"
    fi
    if [[ -n "\${FAKE_RUN_STDERR:-}" ]]; then
        printf '%s\\n' "\${FAKE_RUN_STDERR}" >&2
    fi
    if [[ -n "\${FAKE_RUN_EXIT:-}" ]]; then
        exit "\${FAKE_RUN_EXIT}"
    fi
fi
exit 0
`;
    const path = join(bin, name);
    await writeFile(path, script);
    await chmod(path, 0o755);
}

/**
 * Symlink the coreutils the launcher needs into the fake bin so a bare PATH
 * (used to prove the no-engine path) still resolves basename/tr/cut/sha256sum
 * without exposing a real container engine.
 */
async function symlinkTools(bin: string): Promise<void> {
    for (const tool of [
        "bash",
        "basename",
        "cut",
        "readlink",
        "sed",
        "sha256sum",
        "tr",
    ]) {
        const link = join(bin, tool);
        try {
            await symlink(`/usr/bin/${tool}`, link);
        } catch {
            // Already linked (a fixture reused by a second run) — fine.
        }
    }
}

/** Write a fake git that always reports `repo` as the top-level. */
async function fakeGit(bin: string, repo: string): Promise<void> {
    const script = `#!/usr/bin/env bash
if [[ "$*" == *"rev-parse --show-toplevel"* ]]; then
    if [[ "\${FAKE_GIT_NO_REPO:-0}" == "1" ]]; then
        exit 1
    fi
    echo "${repo}"
    exit 0
fi
if [[ "$*" == *"ls-remote"* ]]; then
    if [[ -n "\${FAKE_REMOTE_REV:-}" ]]; then
        printf '%s\\trefs/heads/main\\n' "\${FAKE_REMOTE_REV}"
        exit 0
    fi
    exit 1
fi
if [[ "$*" == *"remote get-url"* ]]; then
    if [[ -n "\${FAKE_GIT_REMOTE:-}" && "\${!#}" == "\${FAKE_GIT_REMOTE}" ]]; then
        echo "\${FAKE_GIT_REMOTE_URL:-}"
        exit 0
    fi
    exit 1
fi
if [[ "$*" == *" remote" ]]; then
    if [[ -n "\${FAKE_GIT_REMOTE:-}" ]]; then
        echo "\${FAKE_GIT_REMOTE}"
    fi
    exit 0
fi
exit 1
`;
    const path = join(bin, "git");
    await writeFile(path, script);
    await chmod(path, 0o755);
}

/**
 * Write a fake curl that serves `<remote>/cli/<basename-of-url>` to the `-o`
 * destination, recording each requested URL in <bin>/curl.log. This mirrors the
 * raw.githubusercontent.com layout that `update` fetches from.
 */
async function fakeCurl(bin: string, remote: string): Promise<void> {
    const script = `#!/usr/bin/env bash
dest=""
url=""
while [[ $# -gt 0 ]]; do
    case "$1" in
        -o)
            dest="$2"
            shift 2
            ;;
        *)
            url="$1"
            shift
            ;;
    esac
done
printf '%s\\n' "\${url}" >> "${join(bin, "curl.log")}"
name="\${url##*/}"
src="${remote}/cli/\${name}"
if [[ ! -f "\${src}" ]]; then
    exit 1
fi
cp "\${src}" "\${dest}"
`;
    const path = join(bin, "curl");
    await writeFile(path, script);
    await chmod(path, 0o755);
}

/**
 * Install a launcher copy with a baked revision, exactly as cli/install.sh
 * writes it, so the revision-dependent `version` verdicts are testable.
 */
async function bakeLauncher(fixture: Fixture, rev: string): Promise<string> {
    const source = await readFile(LAUNCHER, "utf8");
    const baked = source.replace(
        /^LAUNCHER_REV=""$/mu,
        `LAUNCHER_REV="${rev}"`,
    );
    assert.notEqual(baked, source, "the LAUNCHER_REV slot must exist");
    const path = join(fixture.bin, "defined");
    await writeFile(path, baked);
    await chmod(path, 0o755);
    return path;
}

/**
 * Run the launcher against the fixture with fake engines + git on PATH.
 * When `barePath` is set, PATH contains ONLY the fixture bin dir (plus any
 * engine fakes added), isolating the launcher from host binaries.
 */
async function runLauncher({
    fixture,
    args,
    engines = ["podman"],
    env = {},
    barePath = false,
    launcher = LAUNCHER,
    cwd,
}: {
    fixture: Fixture;
    args: string[];
    engines?: string[];
    env?: Record<string, string>;
    barePath?: boolean;
    launcher?: string;
    cwd?: string;
}): Promise<LauncherRun> {
    for (const engine of engines) {
        await fakeEngine(fixture.bin, engine, env);
    }
    await fakeGit(fixture.bin, fixture.repo);
    await fakeCurl(fixture.bin, fixture.remote);
    await symlinkTools(fixture.bin);
    // Logs are appended by the fakes; truncate so each run is self-contained
    // (a fixture may be reused by a second runLauncher call).
    for (const engine of engines) {
        await rm(join(fixture.bin, `${engine}.log`), { force: true });
    }
    await rm(join(fixture.bin, "curl.log"), { force: true });
    await rm(join(fixture.bin, "observe.log"), { force: true });

    const path = barePath
        ? fixture.bin
        : [fixture.bin, process.env.PATH ?? ""].join(":");
    const result = spawnSync(launcher, args, {
        cwd: cwd ?? fixture.repo,
        encoding: "utf8",
        env: {
            ...(barePath ? {} : process.env),
            PATH: path,
            ...env,
        },
    });
    const log: string[] = [];
    for (const engine of engines) {
        try {
            const content = await readFile(
                join(fixture.bin, `${engine}.log`),
                "utf8",
            );
            log.push(...content.trim().split("\n").filter(Boolean));
        } catch {
            // engine not invoked
        }
    }
    const curlLog: string[] = [];
    try {
        const content = await readFile(join(fixture.bin, "curl.log"), "utf8");
        curlLog.push(...content.trim().split("\n").filter(Boolean));
    } catch {
        // downloader not invoked
    }
    const observed: string[] = [];
    try {
        const content = await readFile(
            join(fixture.bin, "observe.log"),
            "utf8",
        );
        observed.push(...content.trim().split("\n").filter(Boolean));
    } catch {
        // the engine was never asked to observe anything
    }
    return {
        status: result.status ?? 1,
        stdout: result.stdout ?? "",
        stderr: result.stderr ?? "",
        log,
        curlLog,
        observed,
    };
}

test("prefers podman over docker", async () => {
    // Arrange
    await withFixture("abc12345", async (fixture) => {
        // Act
        const r = await runLauncher({
            fixture,
            args: ["verify"],
            engines: ["podman", "docker"],
        });

        // Assert
        assert.equal(r.status, 0);
        const runs = r.log.filter((line) => line.startsWith("run --rm"));
        assert.equal(
            runs.length,
            1,
            "only podman runs, docker is never called",
        );
        assert.match(
            runs[0]!,
            new RegExp(`${escapeRegex(IMAGE_REPO)}:abc12345 verify$`),
        );
    });
});

test("warns when podman volume pressure approaches the num_locks ceiling", async () => {
    // Arrange
    await withFixture("abc12345", async (fixture) => {
        const volumes = join(fixture.bin, "volumes.txt");
        await writeFile(
            volumes,
            Array.from({ length: 2001 }, (_, index) => `volume-${index}`).join(
                "\n",
            ) + "\n",
        );

        // Act
        const r = await runLauncher({
            fixture,
            args: ["verify"],
            engines: ["podman"],
            env: { FAKE_VOLUMES_FILE: volumes },
        });

        // Assert
        assert.equal(r.status, 0);
        assert.match(r.stderr, /2001 podman volumes/u);
        assert.match(r.stderr, /num_locks ceiling is 2048/u);
        assert.match(r.stderr, /prune/u);
    });
});

test("does not warn at the volume pressure boundary", async () => {
    // Arrange
    await withFixture("abc12345", async (fixture) => {
        const volumes = join(fixture.bin, "volumes.txt");
        await writeFile(
            volumes,
            Array.from({ length: 2000 }, (_, index) => `volume-${index}`).join(
                "\n",
            ) + "\n",
        );

        // Act
        const r = await runLauncher({
            fixture,
            args: ["verify"],
            engines: ["podman"],
            env: { FAKE_VOLUMES_FILE: volumes },
        });

        // Assert
        assert.equal(r.status, 0);
        assert.doesNotMatch(r.stderr, /num_locks ceiling/u);
    });
});

test("fails loudly when no engine is available", async () => {
    // Arrange
    await withFixture("abc12345", async (fixture) => {
        // Act
        const r = await runLauncher({
            fixture,
            args: ["verify"],
            engines: [],
            barePath: true,
        });

        // Assert
        assert.equal(r.status, 1);
        assert.match(r.stderr, /no container engine found/u);
        assert.deepEqual(r.log, []);
    });
});

test("resolves the repo root via git and mounts it for comply", async () => {
    // Arrange
    await withFixture("abc12345", async (fixture) => {
        // Act — from a directory that is not the root, so a cwd-based answer
        // would mount the wrong path and fail the assertion.
        const r = await runLauncher({
            fixture,
            args: ["comply"],
            cwd: fixture.install,
        });

        // Assert
        assert.equal(r.status, 0);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.ok(run, "comply must invoke the engine");
        assert.match(
            run!,
            new RegExp(`-v ${escapeRegex(fixture.repo)}:/repo( |$)`),
        );
        assert.doesNotMatch(run!, /:ro/);
        assert.ok(run!.endsWith(`${IMAGE_REPO}:abc12345 comply`));
    });
});

test("forwards presentation flags through to the runtime", async () => {
    // Arrange
    await withFixture("abc12345", async (fixture) => {
        // Act
        const r = await runLauncher({ fixture, args: ["verify", "--min"] });

        // Assert
        assert.equal(r.status, 0);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.ok(run, "verify must invoke the engine");
        assert.ok(
            run!.endsWith(`${IMAGE_REPO}:abc12345 verify --min`),
            `presentation flag must reach the container, got: ${run}`,
        );
    });
});

test("mounts the repo read-only for verify", async () => {
    // Arrange
    await withFixture("abc12345", async (fixture) => {
        // Act
        const r = await runLauncher({ fixture, args: ["verify"] });

        // Assert
        assert.equal(r.status, 0);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.ok(run, "verify must invoke the engine");
        assert.match(
            run!,
            new RegExp(`-v ${escapeRegex(fixture.repo)}:/repo:ro`),
        );
        assert.ok(run!.endsWith(`${IMAGE_REPO}:abc12345 verify`));
    });
});

test("mounts the repo read-only and keeps the cache for scan", async () => {
    // Arrange
    await withFixture("abc12345", async (fixture) => {
        // Act
        const r = await runLauncher({ fixture, args: ["scan", "--full"] });

        // Assert
        assert.equal(r.status, 0);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.ok(run, "scan must invoke the engine");
        assert.match(
            run!,
            new RegExp(`-v ${escapeRegex(fixture.repo)}:/repo:ro`),
        );
        // The content cache lives outside /repo, so a read-only scan can use it.
        assert.match(
            run!,
            /-v defined-cache-abc12345-[0-9a-f]{12}:\/home\/node\/\.cache\/defined( |$)/u,
        );
        assert.ok(run!.endsWith(`${IMAGE_REPO}:abc12345 scan --full`));
    });
});

test("mounts read-only with no cache volumes for explain", async () => {
    // Arrange
    await withFixture("abc12345", async (fixture) => {
        // Act
        const r = await runLauncher({ fixture, args: ["explain", "shell"] });

        // Assert
        assert.equal(r.status, 0);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.ok(run, "explain must invoke the engine");
        assert.match(
            run!,
            new RegExp(`-v ${escapeRegex(fixture.repo)}:/repo:ro`),
        );
        assert.doesNotMatch(run!, /defined-node-/, "explain writes nothing");
        assert.doesNotMatch(run!, /defined-cache-/, "explain writes nothing");
        assert.ok(
            run!.endsWith(`${IMAGE_REPO}:abc12345 explain shell`),
            `the topic must reach the container, got: ${run}`,
        );
    });
});

test("mounts read-only with no cache volumes for audit", async () => {
    // Arrange
    await withFixture("abc12345", async (fixture) => {
        // Act
        const r = await runLauncher({
            fixture,
            args: ["audit", "--diff", "--base", "main"],
        });

        // Assert
        assert.equal(r.status, 0);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.ok(run, "audit must invoke the engine");
        assert.match(
            run!,
            new RegExp(`-v ${escapeRegex(fixture.repo)}:/repo:ro`),
        );
        assert.doesNotMatch(run!, /defined-node-/, "audit writes nothing");
        assert.doesNotMatch(run!, /defined-cache-/, "audit writes nothing");
        assert.ok(
            run!.endsWith(`${IMAGE_REPO}:abc12345 audit --diff --base main`),
            `the audit flags must reach the container, got: ${run}`,
        );
    });
});

test("mounts the repo read-only with the content cache only for reflect", async () => {
    // Arrange
    await withFixture("abc12345", async (fixture) => {
        // Act
        const r = await runLauncher({
            fixture,
            args: ["reflect", "--effort", "reflect-verb", "--base", "main"],
        });

        // Assert
        assert.equal(r.status, 0);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.ok(run, "reflect must invoke the engine");
        assert.match(
            run!,
            new RegExp(`-v ${escapeRegex(fixture.repo)}:/repo:ro`),
        );
        assert.match(
            run!,
            /-v defined-cache-abc12345-[0-9a-f]{12}:\/home\/node\/\.cache\/defined:ro( |$)/u,
        );
        assert.doesNotMatch(run!, /defined-node-/, "reflect mounts no deps");
        assert.doesNotMatch(
            run!,
            /defined-npm:/,
            "reflect mounts no npm store",
        );
        assert.doesNotMatch(run!, /defined-nuget:/, "reflect mounts no nuget");
        assert.match(run!, /-e DEFINED_REPO_NAME=repo( |$)/);
        assert.ok(
            run!.endsWith(
                `${IMAGE_REPO}:abc12345 reflect --effort reflect-verb --base main`,
            ),
            `the reflect flags must reach the container, got: ${run}`,
        );
    });
});

test("creates no mount point for reflect, which mounts no deps volume", async () => {
    await withFixture("abc12345", async (fixture) => {
        // Arrange
        const deps = join(fixture.repo, "node_modules");

        // Act
        const r = await runLauncher({
            fixture,
            args: ["reflect", "--effort", "e"],
            env: { FAKE_RUN_OBSERVE: deps },
        });

        // Assert
        assert.equal(r.status, 0);
        assert.deepEqual(r.observed, ["absent:0:0"]);
        await assert.rejects(stat(deps));
    });
});

test("forwards the baked launcher revision for the report gate pin", async () => {
    // Arrange
    await withFixture("abc12345", async (fixture) => {
        const rev = "0123456789abcdef0123456789abcdef01234567";
        const launcher = await bakeLauncher(fixture, rev);

        // Act
        const r = await runLauncher({
            fixture,
            args: ["reflect", "--effort", "e"],
            launcher,
        });

        // Assert
        assert.equal(r.status, 0);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.ok(run, "reflect must invoke the engine");
        assert.match(
            run!,
            new RegExp(`-e DEFINED_LAUNCHER_REV=${escapeRegex(rev)}( |$)`),
        );
    });
});

test("mounts the content cache volume outside the read-only checkout", async () => {
    // Arrange
    await withFixture("abc12345", async (fixture) => {
        // Act
        const r = await runLauncher({ fixture, args: ["verify"] });

        // Assert
        assert.equal(r.status, 0);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.ok(run, "verify must invoke the engine");
        // Keyed by pin + repo: a pin change gets a fresh identity, and two
        // checkouts of one repo share it. Outside /repo, so :ro verify can write.
        assert.match(
            run!,
            /-v defined-cache-abc12345-[0-9a-f]{12}:\/home\/node\/\.cache\/defined( |$)/u,
        );
    });
});

test("creates the deps mount point as the host user, then removes it", async () => {
    await withFixture("abc12345", async (fixture) => {
        // Arrange — inside the bind-mounted repo, so an engine left to create
        // it would own it as the namespace root (rootless podman:
        // 100000:100000), a path the host user can no longer write.
        const deps = join(fixture.repo, "node_modules");

        // Act
        const r = await runLauncher({
            fixture,
            args: ["comply"],
            env: { FAKE_RUN_OBSERVE: deps },
        });

        // Assert
        assert.equal(r.status, 0);
        assert.deepEqual(r.observed, [`present:${hostUid()}:0`]);
        await assert.rejects(
            stat(deps),
            "the launcher's own mount point must not persist",
        );
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.match(
            run!,
            /-v defined-node-abc12345-[0-9a-f]{12}:\/repo\/node_modules( |$)/u,
        );
    });
});

test("forwards DEFINED_BASE_REF to the engine when the caller names one", async () => {
    await withFixture("abc12345", async (fixture) => {
        // Arrange
        const env = { DEFINED_BASE_REF: "abc1234" };

        // Act
        const r = await runLauncher({ fixture, args: ["verify"], env });

        // Assert
        assert.equal(r.status, 0);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.match(run!, /-e DEFINED_BASE_REF=abc1234( |$)/u);
    });
});

test("forwards no base env when the caller names none", async () => {
    await withFixture("abc12345", async (fixture) => {
        // Arrange
        const env = { DEFINED_BASE_REF: "" };

        // Act
        const r = await runLauncher({ fixture, args: ["verify"], env });

        // Assert
        assert.equal(r.status, 0);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.doesNotMatch(run!, /DEFINED_BASE_REF/u);
    });
});

test("forwards DEFINED_CONCURRENCY to the engine when the caller names one", async () => {
    await withFixture("abc12345", async (fixture) => {
        // Arrange
        const env = { DEFINED_CONCURRENCY: "8" };

        // Act
        const r = await runLauncher({ fixture, args: ["verify"], env });

        // Assert
        assert.equal(r.status, 0);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.match(run!, /-e DEFINED_CONCURRENCY=8( |$)/u);
    });
});

test("forwards no concurrency env when the caller names none", async () => {
    await withFixture("abc12345", async (fixture) => {
        // Arrange
        const env = { DEFINED_CONCURRENCY: "" };

        // Act
        const r = await runLauncher({ fixture, args: ["verify"], env });

        // Assert
        assert.equal(r.status, 0);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.doesNotMatch(run!, /DEFINED_CONCURRENCY/u);
    });
});

test("forwards DOTNET_TEST_RUNNER to the engine when the caller names one", async () => {
    await withFixture("abc12345", async (fixture) => {
        // Arrange
        const env = { DOTNET_TEST_RUNNER: "Microsoft.Testing.Platform" };

        // Act
        const r = await runLauncher({ fixture, args: ["verify"], env });

        // Assert
        assert.equal(r.status, 0);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.match(
            run!,
            /-e DOTNET_TEST_RUNNER=Microsoft\.Testing\.Platform( |$)/u,
        );
    });
});

test("forwards no DOTNET_TEST_RUNNER env when the caller names none", async () => {
    await withFixture("abc12345", async (fixture) => {
        // Arrange
        const env = { DOTNET_TEST_RUNNER: "" };

        // Act
        const r = await runLauncher({ fixture, args: ["verify"], env });

        // Assert
        assert.equal(r.status, 0);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.doesNotMatch(run!, /DOTNET_TEST_RUNNER/u);
    });
});

test("forwards the host machine name as DEFINED_HOST for timings identity", async () => {
    await withFixture("abc12345", async (fixture) => {
        // Arrange
        const env = { HOSTNAME: "workstation", DEFINED_HOST: "" };

        // Act
        const r = await runLauncher({ fixture, args: ["verify"], env });

        // Assert
        assert.equal(r.status, 0);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.match(run!, /-e DEFINED_HOST=workstation( |$)/u);
    });
});

test("lets DEFINED_HOST override the shell host name", async () => {
    await withFixture("abc12345", async (fixture) => {
        // Arrange
        const env = { HOSTNAME: "workstation", DEFINED_HOST: "pinned-host" };

        // Act
        const r = await runLauncher({ fixture, args: ["verify"], env });

        // Assert
        assert.equal(r.status, 0);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.match(run!, /-e DEFINED_HOST=pinned-host( |$)/u);
    });
});

test("leaves a host node_modules and its contents in place", async () => {
    await withFixture("abc12345", async (fixture) => {
        // Arrange
        const deps = join(fixture.repo, "node_modules");
        await mkdir(deps);
        await writeFile(join(deps, "keep.txt"), "host install\n");

        // Act
        const r = await runLauncher({
            fixture,
            args: ["comply"],
            env: { FAKE_RUN_OBSERVE: deps },
        });

        // Assert
        assert.equal(r.status, 0);
        assert.deepEqual(r.observed, [`present:${hostUid()}:1`]);
        assert.equal(
            await readFile(join(deps, "keep.txt"), "utf8"),
            "host install\n",
        );
    });
});

test("leaves no mount point behind after a read-only verify run", async () => {
    await withFixture("abc12345", async (fixture) => {
        // Arrange
        const deps = join(fixture.repo, "node_modules");

        // Act
        const r = await runLauncher({
            fixture,
            args: ["verify"],
            env: { FAKE_RUN_OBSERVE: deps },
        });

        // Assert — verify still mounts the deps volume, so the mount point is
        // needed, but a read-only run must not leave anything in the checkout.
        assert.equal(r.status, 0);
        assert.deepEqual(r.observed, [`present:${hostUid()}:0`]);
        await assert.rejects(
            stat(deps),
            "verify must leave the tree untouched",
        );
    });
});

test("creates no mount point for explain, which mounts no deps volume", async () => {
    await withFixture("abc12345", async (fixture) => {
        // Arrange
        const deps = join(fixture.repo, "node_modules");

        // Act
        const r = await runLauncher({
            fixture,
            args: ["explain", "shell"],
            env: { FAKE_RUN_OBSERVE: deps },
        });

        // Assert
        assert.equal(r.status, 0);
        assert.deepEqual(r.observed, ["absent:0:0"]);
        await assert.rejects(stat(deps));
    });
});

test("puts the mount point at the git root, not the working directory", async () => {
    await withFixture("abc12345", async (fixture) => {
        // Arrange — the fake git resolves every invocation to fixture.repo, so
        // running from a different cwd proves the path comes from the root.
        const deps = join(fixture.repo, "node_modules");

        // Act
        const r = await runLauncher({
            fixture,
            args: ["comply"],
            cwd: fixture.install,
            env: { FAKE_RUN_OBSERVE: deps },
        });

        // Assert
        assert.deepEqual(r.observed, [`present:${hostUid()}:0`]);
        await assert.rejects(
            stat(join(fixture.install, "node_modules")),
            "never created relative to the cwd",
        );
    });
});

test("runs the engine when it cannot create the mount point", async (t) => {
    if (process.getuid?.() === 0) {
        t.skip(
            "root writes through any mode, so the condition cannot be built",
        );
        return;
    }
    await withFixture("abc12345", async (fixture) => {
        // Arrange — a checkout whose root only its owner cannot write; making
        // the mount point is best effort, so it must not block the run.
        const deps = join(fixture.repo, "node_modules");
        await chmod(fixture.repo, 0o555);
        try {
            // Act
            const r = await runLauncher({
                fixture,
                args: ["comply"],
                env: { FAKE_RUN_OBSERVE: deps },
            });

            // Assert
            assert.equal(r.status, 0);
            assert.ok(
                r.log.some((line) => line.startsWith("run --rm")),
                "the gate still runs",
            );
            assert.deepEqual(r.observed, ["absent:0:0"]);
        } finally {
            await chmod(fixture.repo, 0o755);
        }
    });
});

test("leaves the mount point when the run put something in it", async () => {
    await withFixture("abc12345", async (fixture) => {
        // Arrange — a mount point we created, with content arriving in it
        // (a failed volume mount leaves the container writing to the host dir).
        const deps = join(fixture.repo, "node_modules");

        // Act
        const r = await runLauncher({
            fixture,
            args: ["comply"],
            env: { FAKE_RUN_OBSERVE: deps, FAKE_RUN_LEAVE: "leftover.txt" },
        });

        // Assert — `rmdir` refuses a non-empty dir, so nothing is deleted.
        assert.equal(r.status, 0);
        assert.equal(await readFile(join(deps, "leftover.txt"), "utf8"), "x\n");
    });
});

test("propagates the engine's exit status", async () => {
    await withFixture("abc12345", async (fixture) => {
        // Arrange
        const env = { FAKE_RUN_EXIT: "7" };

        // Act
        const r = await runLauncher({ fixture, args: ["comply"], env });

        // Assert
        assert.equal(r.status, 7);
    });
});

test("removes its mount point even when the run fails", async () => {
    await withFixture("abc12345", async (fixture) => {
        // Arrange
        const deps = join(fixture.repo, "node_modules");

        // Act
        const r = await runLauncher({
            fixture,
            args: ["comply"],
            env: { FAKE_RUN_OBSERVE: deps, FAKE_RUN_EXIT: "7" },
        });

        // Assert
        assert.equal(r.status, 7);
        await assert.rejects(
            stat(deps),
            "cleanup must not depend on the run succeeding",
        );
    });
});

test("warns when an existing deps mount point is not writable", async (t) => {
    if (process.getuid?.() === 0) {
        t.skip(
            "root writes through any mode, so the condition cannot be built",
        );
        return;
    }
    await withFixture("abc12345", async (fixture) => {
        // Arrange
        const deps = join(fixture.repo, "node_modules");
        await mkdir(deps);
        await chmod(deps, 0o555);
        try {
            // Act
            const r = await runLauncher({ fixture, args: ["comply"] });

            // Assert
            assert.equal(r.status, 0);
            assert.match(r.stderr, /not writable/u, "say which path and why");
            assert.match(r.stderr, /node_modules/u);
            // Not ours to remove: the run leaves it exactly as it found it.
            assert.equal((await stat(deps)).isDirectory(), true);
        } finally {
            await chmod(deps, 0o755);
        }
    });
});

test("says nothing when the deps mount point is already writable", async () => {
    await withFixture("abc12345", async (fixture) => {
        // Arrange
        await mkdir(join(fixture.repo, "node_modules"));

        // Act
        const r = await runLauncher({ fixture, args: ["comply"] });

        // Assert
        assert.equal(r.status, 0);
        assert.doesNotMatch(r.stderr, /node_modules/u, "no warning noise");
    });
});

test("pulls the exact pinned image when it is not present locally", async () => {
    // Arrange
    await withFixture("feedface", async (fixture) => {
        // Act
        const r = await runLauncher({
            fixture,
            args: ["verify"],
            env: { FAKE_INSPECT_FAIL: "1" },
        });

        // Assert
        assert.equal(r.status, 0);
        assert.ok(
            r.log.some((line) =>
                line.startsWith(`image inspect ${IMAGE_REPO}:feedface`),
            ),
        );
        assert.ok(
            r.log.some((line) =>
                line.startsWith(`pull ${IMAGE_REPO}:feedface`),
            ),
        );
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.ok(run!.includes(`${IMAGE_REPO}:feedface`));
    });
});

test("does not pull when the image is already present", async () => {
    // Arrange
    await withFixture("feedface", async (fixture) => {
        // Act
        const r = await runLauncher({ fixture, args: ["verify"] });

        // Assert
        assert.equal(r.status, 0);
        assert.ok(
            r.log.some((line) =>
                line.startsWith(`image inspect ${IMAGE_REPO}:feedface`),
            ),
        );
        assert.ok(
            !r.log.some((line) => line.startsWith("pull")),
            "no pull when the image is present",
        );
    });
});

test("refreshes a mutable latest tag even when it is present locally", async () => {
    // Arrange
    await withFixture(undefined, async (fixture) => {
        // Act
        const r = await runLauncher({ fixture, args: ["verify"] });

        // Assert
        assert.equal(r.status, 0);
        assert.ok(
            r.log.some((line) => line.startsWith(`pull ${IMAGE_REPO}:latest`)),
            "a mutable tag must be re-fetched, never trusted from the cache",
        );
    });
});

test("offline uses a present mutable tag but warns it may be stale", async () => {
    // Arrange
    await withFixture(undefined, async (fixture) => {
        // Act
        const r = await runLauncher({
            fixture,
            args: ["verify"],
            env: { DEFINED_OFFLINE: "1" },
        });

        // Assert
        assert.equal(r.status, 0);
        assert.ok(!r.log.some((line) => line.startsWith("pull")));
        assert.match(r.stderr, /mutable tag|may be stale/u);
    });
});

test("fails when the pinned image cannot be pulled", async () => {
    // Arrange
    await withFixture("feedface", async (fixture) => {
        // Act
        const r = await runLauncher({
            fixture,
            args: ["verify"],
            env: { FAKE_INSPECT_FAIL: "1", FAKE_PULL_FAIL: "1" },
        });

        // Assert
        assert.equal(r.status, 1);
        assert.match(r.stderr, /unavailable/u);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.ok(!run, "no run when the image cannot be fetched");
    });
});

// Why use assertion-in-loop here: every pin is one row of the same rejection
// table, and each failure message names the rejected pin.
test("rejects mutable and malformed pins", async () => {
    // Arrange — one fixture per rejected pin.
    for (const pin of ["latest", "main", "dead-beef", "DEADBEEF", "v1.2.3"]) {
        await withFixture(pin, async (fixture) => {
            // Act
            const r = await runLauncher({ fixture, args: ["verify"] });

            // Assert
            assert.equal(r.status, 1, `pin '${pin}' must be rejected`);
            assert.match(
                r.stderr,
                /immutable|invalid pin/u,
                `pin '${pin}' must report the rejection`,
            );
            assert.deepEqual(r.log, [], `no engine run for a bad pin '${pin}'`);
        });
    }
});

test("defaults to the latest image when config is missing, empty or versionless", async () => {
    // Arrange — one config shape per run.
    // Missing .defined.json → default latest, no error.
    await withFixture(undefined, async (missing) => {
        // Act
        const r = await runLauncher({ fixture: missing, args: ["verify"] });

        // Assert
        assert.equal(r.status, 0);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.ok(run, "default must still run the engine");
        assert.ok(run!.endsWith(`${IMAGE_REPO}:latest verify`));
    });

    // Empty/whitespace-only file → no version extracted → default latest.
    await withFixture("abc12345", async (blank) => {
        // Arrange
        await writeFile(join(blank.repo, ".defined.json"), "\n  \n");

        // Act
        const r = await runLauncher({ fixture: blank, args: ["verify"] });

        // Assert
        assert.equal(r.status, 0);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.ok(run!.endsWith(`${IMAGE_REPO}:latest verify`));
    });

    // Versionless config (coverage only) → default latest, coverage preserved.
    await withFixture({ coverage: {} }, async (noVersion) => {
        // Act
        const r = await runLauncher({ fixture: noVersion, args: ["verify"] });

        // Assert
        assert.equal(r.status, 0);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.ok(run!.endsWith(`${IMAGE_REPO}:latest verify`));
    });
});

test("reports an unknown revision for a hand-installed launcher", async () => {
    // Arrange
    await withFixture("abc12345", async (fixture) => {
        // Act
        const r = await runLauncher({
            fixture,
            args: ["--version"],
            engines: [],
        });

        // Assert
        assert.equal(r.status, 0);
        assert.equal(r.stdout, "defined unknown\n");
        assert.deepEqual(r.log, [], "no engine is needed to report a version");
    });
});

test("usage lists the audit verb", async () => {
    // Arrange
    await withFixture("abc12345", async (fixture) => {
        // Act
        const r = await runLauncher({ fixture, args: ["--help"] });

        // Assert
        assert.equal(r.status, 0);
        assert.match(
            r.stderr,
            /audit \[--diff \[--base <ref>\]\] \[--files <paths…>\] \[--min\|--full\]/u,
        );
    });
});

test("forwards unknown verbs to usage and exits non-zero", async () => {
    // Arrange
    await withFixture("abc12345", async (fixture) => {
        // Act
        const r = await runLauncher({ fixture, args: ["setup"] });

        // Assert
        assert.equal(r.status, 2);
        assert.match(r.stderr, /usage/u);
        assert.deepEqual(r.log, []);
    });
});

test("honours DEFINED_ENGINE override", async () => {
    // Arrange
    await withFixture("abc12345", async (fixture) => {
        // Act
        const r = await runLauncher({
            fixture,
            args: ["verify"],
            engines: ["podman", "docker"],
            env: { DEFINED_ENGINE: "docker" },
        });

        // Assert
        assert.equal(r.status, 0);
        const runs = r.log.filter((line) => line.startsWith("run --rm"));
        assert.equal(runs.length, 1);
        // The override picks docker, whose log lives in docker.log.
        const dockerLog = await readFile(
            join(fixture.bin, "docker.log"),
            "utf8",
        );
        assert.ok(dockerLog.includes("run --rm"));
    });
});

test("offline mode runs the container with no network", async () => {
    // Arrange
    await withFixture("abc12345", async (fixture) => {
        // Act
        const r = await runLauncher({
            fixture,
            args: ["comply"],
            env: { DEFINED_OFFLINE: "1" },
        });

        // Assert
        assert.equal(r.status, 0);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.ok(run, "offline comply must still invoke the engine");
        assert.match(run!, /--network=none/);
    });
});

test("DEFINED_NETWORK forwards the engine's network mode", async () => {
    // Arrange
    await withFixture("abc12345", async (fixture) => {
        // Act
        const r = await runLauncher({
            fixture,
            args: ["comply"],
            env: { DEFINED_NETWORK: "host" },
        });

        // Assert
        assert.equal(r.status, 0, r.stderr);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.ok(run, "the gate must still invoke the engine");
        assert.match(run!, /--network=host /u);
        assert.doesNotMatch(run!, /--network=none/u);
    });
});

test("DEFINED_OFFLINE and DEFINED_NETWORK may not disagree", async () => {
    // Arrange — `none` is the one mode that agrees with offline.
    await withFixture("abc12345", async (fixture) => {
        const cases = ["host", "none"];

        // Act
        const seen: Array<[number, number, boolean]> = [];
        for (const mode of cases) {
            const r = await runLauncher({
                fixture,
                args: ["comply"],
                env: { DEFINED_OFFLINE: "1", DEFINED_NETWORK: mode },
            });
            seen.push([
                r.status,
                r.log.filter((line) => line.startsWith("run --rm")).length,
                /DEFINED_OFFLINE and DEFINED_NETWORK/.test(r.stderr),
            ]);
        }

        // Assert
        assert.deepEqual(seen, [
            [1, 0, true],
            [0, 1, false],
        ]);
    });
});

for (const row of [
    { label: "explain", args: ["explain", "shell"] },
    { label: "reflect", args: ["reflect", "--effort", "e"] },
    { label: "audit", args: ["audit", "--diff"] },
]) {
    test(`${row.label} defaults to no container network`, async () => {
        // Arrange
        await withFixture("abc12345", async (fixture) => {
            // Act
            const r = await runLauncher({
                fixture,
                args: row.args,
                env: { DEFINED_NETWORK: "", DEFINED_OFFLINE: "" },
            });

            // Assert
            assert.equal(r.status, 0, r.stderr);
            const run = r.log.find((line) => line.startsWith("run --rm"));
            assert.ok(run, `${row.label} must invoke the engine`);
            assert.match(run!, /--network=none /u);
        });
    });

    test(`${row.label} honours DEFINED_NETWORK over the offline default`, async () => {
        // Arrange
        await withFixture("abc12345", async (fixture) => {
            // Act
            const r = await runLauncher({
                fixture,
                args: row.args,
                env: { DEFINED_NETWORK: "host" },
            });

            // Assert
            assert.equal(r.status, 0, r.stderr);
            const run = r.log.find((line) => line.startsWith("run --rm"));
            assert.ok(run, `${row.label} must invoke the engine`);
            assert.match(run!, /--network=host /u);
            assert.doesNotMatch(run!, /--network=none/u);
        });
    });
}

test("a pasta tun failure keeps engine output and appends a network hint", async () => {
    // Arrange
    await withFixture("abc12345", async (fixture) => {
        const tunError =
            "Error: pasta failed with exit code 1: Failed to open() /dev/net/tun: No such device";

        // Act
        const r = await runLauncher({
            fixture,
            args: ["explain", "shell"],
            env: {
                DEFINED_NETWORK: "host",
                FAKE_RUN_STDOUT: "engine-stdout",
                FAKE_RUN_STDERR: tunError,
                FAKE_RUN_EXIT: "1",
            },
        });

        // Assert
        assert.equal(r.status, 1);
        assert.match(r.stdout, /engine-stdout/u);
        assert.match(r.stderr, new RegExp(escapeRegex(tunError), "u"));
        assert.match(r.stderr, /DEFINED_NETWORK=host/u);
        assert.match(r.stderr, /DEFINED_OFFLINE=1/u);
    });
});

test("tun text on engine stdout does not trigger the network hint", async () => {
    // Arrange
    await withFixture("abc12345", async (fixture) => {
        const gateResult =
            "{'status':'not_compliant','errors':[{'message':'Error: pasta failed: /dev/net/tun'}]}";

        // Act
        const r = await runLauncher({
            fixture,
            args: ["comply"],
            env: {
                DEFINED_NETWORK: "host",
                FAKE_RUN_STDOUT: gateResult,
                FAKE_RUN_EXIT: "1",
            },
        });

        // Assert
        assert.equal(r.status, 1);
        assert.match(r.stdout, /not_compliant/u);
        assert.doesNotMatch(r.stderr, /DEFINED_NETWORK=host/u);
        assert.doesNotMatch(r.stderr, /DEFINED_OFFLINE=1/u);
    });
});

test("a non-tun engine failure keeps output without a network hint", async () => {
    // Arrange
    await withFixture("abc12345", async (fixture) => {
        // Act
        const r = await runLauncher({
            fixture,
            args: ["explain", "shell"],
            env: {
                FAKE_RUN_STDERR: "Error: image entrypoint failed",
                FAKE_RUN_EXIT: "1",
            },
        });

        // Assert
        assert.equal(r.status, 1);
        assert.match(r.stderr, /image entrypoint failed/u);
        assert.doesNotMatch(r.stderr, /DEFINED_NETWORK=host/u);
        assert.doesNotMatch(r.stderr, /DEFINED_OFFLINE=1/u);
    });
});

test("offline mode never pulls: a missing image fails loudly", async () => {
    // Arrange
    await withFixture("abc12345", async (fixture) => {
        // Act
        const r = await runLauncher({
            fixture,
            args: ["verify"],
            env: { DEFINED_OFFLINE: "1", FAKE_INSPECT_FAIL: "1" },
        });

        // Assert
        assert.equal(r.status, 1);
        assert.match(r.stderr, /not present locally/u);
        assert.ok(
            !r.log.some((line) => line.startsWith("pull")),
            "offline mode must not attempt a network pull",
        );
        assert.ok(
            !r.log.some((line) => line.startsWith("run --rm")),
            "no run when the image is missing offline",
        );
    });
});

test("version reports launcher, pin, image, engine and drift", async () => {
    await withFixture(PIN, async (fixture) => {
        // Arrange
        const launcher = await bakeLauncher(fixture, REMOTE_REV);

        // Act
        const r = await runLauncher({
            fixture,
            args: ["version"],
            launcher,
            env: {
                FAKE_REMOTE_REV: REMOTE_REV,
                FAKE_DIGEST: "sha256:aa11bb22cc33dd44ee55",
            },
        });

        // Assert
        assert.equal(r.status, 0);
        assert.ok(
            hasLine(r.stdout, "launcher", launcher, `rev ${LAUNCHER_SHORT}`),
        );
        assert.ok(hasLine(r.stdout, "pin", `.defined.json -> ${PIN}`));
        assert.ok(hasLine(r.stdout, "image", `${IMAGE_REPO}:${PIN}`));
        assert.ok(hasLine(r.stdout, "local", "present sha256:aa11bb22cc33…"));
        assert.ok(hasLine(r.stdout, "remote", "present"));
        assert.ok(hasLine(r.stdout, "engine", "podman version 9.9.9"));
        assert.ok(hasLine(r.stdout, "status", "launcher current; pin current"));
    });
});

test("version marks a stale launcher and pin as behind", async () => {
    await withFixture(STALE_REV.slice(0, 12), async (fixture) => {
        // Arrange
        const launcher = await bakeLauncher(fixture, STALE_REV);

        // Act
        const r = await runLauncher({
            fixture,
            args: ["version"],
            launcher,
            env: { FAKE_REMOTE_REV: REMOTE_REV },
        });

        // Assert
        assert.equal(r.status, 0);
        assert.ok(hasLine(r.stdout, "status", "launcher behind; pin behind"));
    });
});

test("version degrades the remote state to unknown offline", async () => {
    await withFixture(PIN, async (fixture) => {
        // Arrange
        const launcher = await bakeLauncher(fixture, REMOTE_REV);

        // Act
        const r = await runLauncher({
            fixture,
            args: ["version"],
            launcher,
            env: { FAKE_REMOTE_REV: REMOTE_REV, DEFINED_OFFLINE: "1" },
        });

        // Assert
        assert.equal(r.status, 0);
        assert.ok(hasLine(r.stdout, "remote", "unknown"));
        assert.ok(hasLine(r.stdout, "status", "launcher unknown; pin unknown"));
    });
});

test("version reports an absent tag as absent", async () => {
    await withFixture(PIN, async (fixture) => {
        // Arrange
        const launcher = await bakeLauncher(fixture, REMOTE_REV);

        // Act
        const absent = await runLauncher({
            fixture,
            args: ["version"],
            launcher,
            env: {
                FAKE_REMOTE_REV: REMOTE_REV,
                FAKE_MANIFEST_FAIL: "1",
                FAKE_MANIFEST_ERROR: "manifest unknown",
            },
        });

        // Assert
        assert.ok(hasLine(absent.stdout, "remote", "absent"));
    });
});

test("version reports an unreachable registry as unknown", async () => {
    await withFixture(PIN, async (fixture) => {
        // Arrange
        const launcher = await bakeLauncher(fixture, REMOTE_REV);

        // Act
        const unreachable = await runLauncher({
            fixture,
            args: ["version"],
            launcher,
            env: {
                FAKE_REMOTE_REV: REMOTE_REV,
                FAKE_MANIFEST_FAIL: "1",
                FAKE_MANIFEST_ERROR: "dial tcp: connection refused",
            },
        });

        // Assert
        assert.ok(hasLine(unreachable.stdout, "remote", "unknown"));
    });
});

test("version reports an invalid pin without failing", async () => {
    // Arrange
    await withFixture("main", async (fixture) => {
        // Act
        const r = await runLauncher({ fixture, args: ["version"] });

        // Assert
        assert.equal(r.status, 0);
        assert.ok(hasLine(r.stdout, "pin", "(invalid pin 'main')"));
        assert.ok(hasLine(r.stdout, "image", "n/a"));
        assert.ok(hasLine(r.stdout, "status", "launcher unknown; pin invalid"));
    });
});

test("version works outside a repository", async () => {
    await withFixture(PIN, async (fixture) => {
        // Arrange
        const launcher = await bakeLauncher(fixture, REMOTE_REV);

        // Act
        const r = await runLauncher({
            fixture,
            args: ["version"],
            launcher,
            cwd: fixture.root,
            env: { FAKE_REMOTE_REV: REMOTE_REV, FAKE_GIT_NO_REPO: "1" },
        });

        // Assert
        assert.equal(r.status, 0);
        assert.ok(hasLine(r.stdout, "pin", "(no repository)"));
        assert.ok(hasLine(r.stdout, "image", "n/a"));
        assert.ok(hasLine(r.stdout, "status", "launcher current; pin n/a"));
    });
});

test("version reports no engine without failing", async () => {
    await withFixture(PIN, async (fixture) => {
        // Arrange
        const launcher = await bakeLauncher(fixture, REMOTE_REV);

        // Act
        const r = await runLauncher({
            fixture,
            args: ["version"],
            launcher,
            engines: [],
            barePath: true,
            env: { FAKE_REMOTE_REV: REMOTE_REV },
        });

        // Assert
        assert.equal(r.status, 0);
        assert.ok(hasLine(r.stdout, "engine", "none"));
        assert.ok(hasLine(r.stdout, "local", "unknown"));
        assert.ok(hasLine(r.stdout, "remote", "unknown"));
    });
});

// Why use process-spawn here: the test runs the installed launcher because
// executing the installed binary is how its baked revision is verified.
test("update resolves latest and moves pin, launcher and image together", async () => {
    // Arrange
    await withFixture({ coverage: { node: {} } }, async (fixture) => {
        // Act
        const r = await runLauncher({
            fixture,
            args: ["update"],
            env: {
                FAKE_REMOTE_REV: REMOTE_REV,
                FAKE_GIT_REMOTE: "origin",
                FAKE_GIT_REMOTE_URL: "https://github.com/me/app.git",
                FAKE_INSPECT_FAIL: "1",
                DEFINED_BIN_DIR: fixture.install,
            },
        });

        // Assert
        assert.equal(r.status, 0);

        const config = JSON.parse(
            await readFile(join(fixture.repo, ".defined.json"), "utf8"),
        );
        assert.equal(config.version, PIN);
        assert.deepEqual(config.coverage, { node: {} });

        const installed = join(fixture.install, "defined");
        const version = spawnSync(installed, ["--version"], {
            encoding: "utf8",
        });
        assert.equal(version.status, 0);
        assert.equal(version.stdout.trim(), `defined ${LAUNCHER_SHORT}`);

        assert.ok(r.log.some((line) => line === `pull ${IMAGE_REPO}:${PIN}`));
        assert.ok(
            r.curlLog.some((url) =>
                url.endsWith(`/${REMOTE_REV}/cli/install.sh`),
            ),
            "install.sh is fetched at the resolved revision",
        );
        assert.ok(
            r.curlLog.some((url) => url.endsWith(`/${REMOTE_REV}/cli/defined`)),
            "the installer fetches the launcher at the same revision",
        );
        assert.ok(hasLine(r.stdout, "update:", "working-tree change"));
    });
});

test("update prints the new image's recent changes offline", async () => {
    // Arrange
    await withFixture("olddeadbeef0", async (fixture) => {
        // Act
        const r = await runLauncher({
            fixture,
            args: ["update", PIN],
            env: {
                FAKE_GIT_REMOTE: "origin",
                FAKE_GIT_REMOTE_URL: "https://github.com/me/app.git",
                FAKE_RECENT_CHANGES: "abc1234 adds one\nbeef567 adds two",
                DEFINED_BIN_DIR: fixture.install,
            },
        });

        // Assert
        assert.equal(r.status, 0);
        assert.match(r.stdout, /update: recent changes in /u);
        assert.ok(r.stdout.includes("abc1234 adds one"));
        assert.ok(r.stdout.includes("beef567 adds two"));
        assert.ok(
            r.log.some((line) =>
                /run --rm --entrypoint cat .*RECENT_CHANGES\.txt/u.test(line),
            ),
            "the changelog comes from the pulled image, not the network",
        );
    });
});

test("update stays quiet when the new image carries no recent changes", async () => {
    // Arrange
    await withFixture("olddeadbeef0", async (fixture) => {
        // Act
        const r = await runLauncher({
            fixture,
            args: ["update", PIN],
            env: {
                FAKE_GIT_REMOTE: "origin",
                FAKE_GIT_REMOTE_URL: "https://github.com/me/app.git",
                DEFINED_BIN_DIR: fixture.install,
            },
        });

        // Assert
        assert.equal(r.status, 0);
        assert.doesNotMatch(r.stdout, /recent changes/u);
    });
});

test("update accepts an explicit short SHA and replaces the pin", async () => {
    // Arrange
    await withFixture("olddeadbeef0", async (fixture) => {
        // Act
        const r = await runLauncher({
            fixture,
            args: ["update", PIN],
            env: {
                FAKE_GIT_REMOTE: "origin",
                FAKE_GIT_REMOTE_URL: "https://github.com/me/app.git",
                DEFINED_BIN_DIR: fixture.install,
            },
        });

        // Assert
        assert.equal(r.status, 0);
        const config = JSON.parse(
            await readFile(join(fixture.repo, ".defined.json"), "utf8"),
        );
        assert.equal(config.version, PIN);
        assert.ok(
            r.curlLog.some((url) => url.endsWith(`/${PIN}/cli/install.sh`)),
        );
    });
});

test("update is a no-op when everything is already current", async () => {
    await withFixture({ coverage: {} }, async (fixture) => {
        // Arrange
        const baseEnv = {
            FAKE_REMOTE_REV: REMOTE_REV,
            FAKE_GIT_REMOTE: "origin",
            FAKE_GIT_REMOTE_URL: "https://github.com/me/app.git",
            DEFINED_BIN_DIR: fixture.install,
        };

        // Act
        const first = await runLauncher({
            fixture,
            args: ["update"],
            env: { ...baseEnv, FAKE_INSPECT_FAIL: "1" },
        });

        // Assert
        assert.equal(first.status, 0);
        assert.ok(
            first.log.some((line) => line === `pull ${IMAGE_REPO}:${PIN}`),
        );

        // Arrange — the config the second, already-current run must leave alone.
        const before = await readFile(
            join(fixture.repo, ".defined.json"),
            "utf8",
        );

        // Act
        const second = await runLauncher({
            fixture,
            args: ["update"],
            env: baseEnv,
        });

        // Assert
        assert.equal(second.status, 0);
        assert.ok(hasLine(second.stdout, "launcher already current"));
        assert.ok(
            !second.log.some((line) => line.startsWith("pull")),
            "the image is already present on the second run",
        );
        assert.equal(
            await readFile(join(fixture.repo, ".defined.json"), "utf8"),
            before,
        );
    });
});

test("update prunes the previous pin's per-repo volumes", async () => {
    // Arrange — a distinct 12-char hex pin, so the volume key is readable.
    const oldPin = "abcdef123456";
    await withFixture(oldPin, async (fixture) => {
        // Act
        const r = await runLauncher({
            fixture,
            args: ["update", PIN],
            env: {
                FAKE_GIT_REMOTE: "origin",
                FAKE_GIT_REMOTE_URL: "https://github.com/me/app.git",
                DEFINED_BIN_DIR: fixture.install,
            },
        });

        // Assert
        assert.equal(r.status, 0);
        assert.ok(
            r.log.some((line) =>
                new RegExp(
                    `^volume rm -f defined-node-${escapeRegex(oldPin)}-[0-9a-f]{12}$`,
                    "u",
                ).test(line),
            ),
            "the replaced pin's dependency volume is removed",
        );
        assert.ok(
            r.log.some((line) =>
                new RegExp(
                    `^volume rm -f defined-cache-${escapeRegex(oldPin)}-[0-9a-f]{12}$`,
                    "u",
                ).test(line),
            ),
            "the replaced pin's content cache is removed",
        );
        assert.ok(
            !r.log.some((line) => line.includes("defined-npm-")),
            "the repo-scoped npm cache survives the pin bump",
        );
        assert.ok(
            !r.log.some((line) => line.includes("defined-nuget-")),
            "the repo-scoped nuget cache survives the pin bump",
        );
        assert.ok(
            !r.log.some((line) => line.startsWith("image rm")),
            "images are shared across repos and are not a per-repo prune",
        );
    });
});

test("update from a versionless config prunes no volumes", async () => {
    // Arrange
    await withFixture({ coverage: {} }, async (fixture) => {
        // Act
        const r = await runLauncher({
            fixture,
            args: ["update"],
            env: {
                FAKE_REMOTE_REV: REMOTE_REV,
                FAKE_GIT_REMOTE: "origin",
                FAKE_GIT_REMOTE_URL: "https://github.com/me/app.git",
                FAKE_INSPECT_FAIL: "1",
                DEFINED_BIN_DIR: fixture.install,
            },
        });

        // Assert
        assert.equal(r.status, 0);
        assert.ok(
            !r.log.some((line) => line.startsWith("volume rm")),
            "there is no previous pin to prune",
        );
    });
});

test("update at the current pin prunes nothing", async () => {
    // Arrange
    await withFixture(PIN, async (fixture) => {
        // Act
        const r = await runLauncher({
            fixture,
            args: ["update", PIN],
            env: {
                FAKE_GIT_REMOTE: "origin",
                FAKE_GIT_REMOTE_URL: "https://github.com/me/app.git",
                DEFINED_BIN_DIR: fixture.install,
            },
        });

        // Assert
        assert.equal(r.status, 0);
        assert.ok(
            !r.log.some((line) => line.startsWith("volume rm")),
            "an unchanged pin orphans nothing",
        );
    });
});

test("update still succeeds when pruning the old volumes fails", async () => {
    // Arrange
    const oldPin = "abcdef123456";
    await withFixture(oldPin, async (fixture) => {
        // Act
        const r = await runLauncher({
            fixture,
            args: ["update", PIN],
            env: {
                FAKE_GIT_REMOTE: "origin",
                FAKE_GIT_REMOTE_URL: "https://github.com/me/app.git",
                FAKE_VOLUME_FAIL: "1",
                DEFINED_BIN_DIR: fixture.install,
            },
        });

        // Assert
        assert.equal(r.status, 0, "a failed prune must not fail the update");
        assert.match(
            r.stderr,
            /could not prune/u,
            "the failed prune is reported, not swallowed",
        );
        const config = JSON.parse(
            await readFile(join(fixture.repo, ".defined.json"), "utf8"),
        );
        assert.equal(config.version, PIN);
        assert.ok(
            r.log.some((line) => line.startsWith("volume rm")),
            "the prune was attempted",
        );
    });
});

test("update refuses to pin a revision whose image is not published", async () => {
    // Arrange
    await withFixture("olddeadbeef0", async (fixture) => {
        // Act
        const r = await runLauncher({
            fixture,
            args: ["update", PIN],
            env: {
                FAKE_GIT_REMOTE: "origin",
                FAKE_GIT_REMOTE_URL: "https://github.com/me/app.git",
                FAKE_INSPECT_FAIL: "1",
                FAKE_MANIFEST_FAIL: "1",
                FAKE_MANIFEST_ERROR: "manifest unknown",
                DEFINED_BIN_DIR: fixture.install,
            },
        });

        // Assert
        assert.equal(r.status, 1);
        assert.match(r.stderr, /no published image/u);
        const config = JSON.parse(
            await readFile(join(fixture.repo, ".defined.json"), "utf8"),
        );
        assert.equal(
            config.version,
            "olddeadbeef0",
            "the pin must not be written when the image is missing",
        );
        assert.ok(!r.log.some((line) => line.startsWith("pull")));
    });
});

test("update fails when the registry cannot confirm the image", async () => {
    // Arrange
    await withFixture("olddeadbeef0", async (fixture) => {
        // Act
        const r = await runLauncher({
            fixture,
            args: ["update", PIN],
            env: {
                FAKE_GIT_REMOTE: "origin",
                FAKE_GIT_REMOTE_URL: "https://github.com/me/app.git",
                FAKE_INSPECT_FAIL: "1",
                FAKE_MANIFEST_FAIL: "1",
                FAKE_MANIFEST_ERROR: "dial tcp: connection refused",
                DEFINED_BIN_DIR: fixture.install,
            },
        });

        // Assert
        assert.equal(r.status, 1);
        assert.match(r.stderr, /cannot confirm/u);
    });
});

test("update skips the registry when the image is already present locally", async () => {
    // Arrange
    await withFixture("olddeadbeef0", async (fixture) => {
        // Act
        const r = await runLauncher({
            fixture,
            args: ["update", PIN],
            env: {
                FAKE_GIT_REMOTE: "origin",
                FAKE_GIT_REMOTE_URL: "https://github.com/me/app.git",
                FAKE_DIGEST: "sha256:aa11bb22cc33dd44",
                FAKE_MANIFEST_FAIL: "1",
                FAKE_MANIFEST_ERROR: "manifest unknown",
                DEFINED_BIN_DIR: fixture.install,
            },
        });

        // Assert
        assert.equal(r.status, 0);
        assert.ok(
            !r.log.some((line) => line.startsWith("manifest")),
            "a locally present image needs no registry lookup",
        );
    });
});

test("update refuses the defined source repository", async () => {
    // Arrange
    await withFixture(PIN, async (fixture) => {
        // Act
        const r = await runLauncher({
            fixture,
            args: ["update"],
            env: {
                FAKE_REMOTE_REV: REMOTE_REV,
                // A non-`origin` remote name proves the guard scans every
                // remote, not just `origin`.
                FAKE_GIT_REMOTE: "upstream",
                FAKE_GIT_REMOTE_URL: "git@github.com:markstanden/defined.git",
            },
        });

        // Assert
        assert.equal(r.status, 1);
        assert.match(r.stderr, /source repo/u);
        assert.ok(!r.log.some((line) => line.startsWith("pull")));
    });
});

test("runs the local runtime for comply and verify in the source repo", async () => {
    await withFixture(PIN, async (fixture) => {
        // Arrange
        const shimDir = join(fixture.repo, "runtime");
        await mkdir(shimDir, { recursive: true });
        const shim = join(shimDir, "comply.sh");
        await writeFile(
            shim,
            "#!/usr/bin/env bash\nprintf 'shim:%s\\n' \"$*\"\n",
        );
        await chmod(shim, 0o755);

        // A non-`origin` remote name proves every remote is scanned.
        const source = {
            FAKE_GIT_REMOTE: "upstream",
            FAKE_GIT_REMOTE_URL: "git@github.com:markstanden/defined.git",
        };

        // Act
        const comply = await runLauncher({
            fixture,
            args: ["comply"],
            env: source,
        });

        // Assert
        assert.equal(comply.status, 0);
        assert.match(comply.stderr, /source repo/u);
        assert.equal(comply.stdout.trim(), "shim:");
        assert.deepEqual(comply.log, [], "no engine runs in the source repo");

        // Act
        const verify = await runLauncher({
            fixture,
            args: ["verify"],
            env: source,
        });

        // Assert
        assert.equal(verify.status, 0);
        assert.equal(verify.stdout.trim(), "shim:--check-only");
        assert.deepEqual(verify.log, [], "no engine runs in the source repo");

        // Act
        const flagged = await runLauncher({
            fixture,
            args: ["comply", "--min"],
            env: source,
        });

        // Assert
        assert.equal(flagged.status, 0);
        assert.equal(flagged.stdout.trim(), "shim:--min");

        // Act
        const explain = await runLauncher({
            fixture,
            args: ["explain", "shell"],
            env: source,
        });

        // Assert
        assert.equal(explain.status, 0);
        assert.equal(explain.stdout.trim(), "shim:explain shell");
        assert.deepEqual(explain.log, []);

        // Act
        const scan = await runLauncher({
            fixture,
            args: ["scan", "--full"],
            env: source,
        });

        // Assert
        assert.equal(scan.status, 0);
        assert.equal(scan.stdout.trim(), "shim:scan --full");
        assert.deepEqual(scan.log, [], "no engine runs in the source repo");
    });
});

test("runs the local runtime for audit in the source repo", async () => {
    await withFixture(PIN, async (fixture) => {
        // Arrange
        const shimDir = join(fixture.repo, "runtime");
        await mkdir(shimDir, { recursive: true });
        const shim = join(shimDir, "comply.sh");
        await writeFile(
            shim,
            "#!/usr/bin/env bash\nprintf 'shim:%s\\n' \"$*\"\n",
        );
        await chmod(shim, 0o755);

        // Act
        const audit = await runLauncher({
            fixture,
            args: ["audit", "--diff", "--base", "main"],
            env: {
                FAKE_GIT_REMOTE: "origin",
                FAKE_GIT_REMOTE_URL: "git@github.com:markstanden/defined.git",
            },
        });

        // Assert
        assert.equal(audit.status, 0);
        assert.match(audit.stderr, /source repo/u);
        assert.equal(audit.stdout.trim(), "shim:audit --diff --base main");
        assert.deepEqual(audit.log, [], "no engine runs in the source repo");
    });
});

test("runs the local runtime for reflect in the source repo", async () => {
    await withFixture(PIN, async (fixture) => {
        // Arrange
        const shimDir = join(fixture.repo, "runtime");
        await mkdir(shimDir, { recursive: true });
        const shim = join(shimDir, "comply.sh");
        await writeFile(
            shim,
            "#!/usr/bin/env bash\nprintf 'shim:%s\\n' \"$*\"\n",
        );
        await chmod(shim, 0o755);

        // Act
        const reflect = await runLauncher({
            fixture,
            args: ["reflect", "--effort", "e", "--base", "main"],
            env: {
                FAKE_GIT_REMOTE: "origin",
                FAKE_GIT_REMOTE_URL: "git@github.com:markstanden/defined.git",
            },
        });

        // Assert
        assert.equal(reflect.status, 0);
        assert.match(reflect.stderr, /source repo/u);
        assert.equal(
            reflect.stdout.trim(),
            "shim:reflect --effort e --base main",
        );
        assert.deepEqual(reflect.log, [], "no engine runs in the source repo");
    });
});

test("fails loudly in the source repo when the local runtime is absent", async () => {
    // Arrange
    await withFixture(PIN, async (fixture) => {
        // Act
        const r = await runLauncher({
            fixture,
            args: ["comply"],
            env: {
                FAKE_GIT_REMOTE: "upstream",
                FAKE_GIT_REMOTE_URL: "git@github.com:markstanden/defined.git",
            },
        });

        // Assert
        assert.equal(r.status, 1);
        assert.match(r.stderr, /runtime\/comply\.sh/u);
    });
});

test("update fails loudly offline", async () => {
    // Arrange
    await withFixture(PIN, async (fixture) => {
        // Act
        const r = await runLauncher({
            fixture,
            args: ["update"],
            env: { DEFINED_OFFLINE: "1", FAKE_REMOTE_REV: REMOTE_REV },
        });

        // Assert
        assert.equal(r.status, 1);
        assert.match(r.stderr, /needs the network/u);
    });
});

test("update rejects a malformed revision", async () => {
    await withFixture(PIN, async (fixture) => {
        // Arrange
        const env = {
            FAKE_GIT_REMOTE: "origin",
            FAKE_GIT_REMOTE_URL: "https://github.com/me/app.git",
        };

        // Act
        const malformed = await runLauncher({
            fixture,
            args: ["update", "not-a-sha"],
            env,
        });

        // Assert
        assert.equal(malformed.status, 1);
        assert.match(malformed.stderr, /invalid revision/u);
    });
});

test("update rejects a too-short revision", async () => {
    await withFixture(PIN, async (fixture) => {
        // Arrange
        const env = {
            FAKE_GIT_REMOTE: "origin",
            FAKE_GIT_REMOTE_URL: "https://github.com/me/app.git",
        };

        // Act
        const tooShort = await runLauncher({
            fixture,
            args: ["update", "abc1234"],
            env,
        });

        // Assert
        assert.equal(tooShort.status, 1);
        assert.match(tooShort.stderr, /too short/u);
    });
});

// Why use process-spawn here: the test runs bash to source the launcher because
// the shell predicate under that spawn is the behaviour under test.
test("is_windows_mounted flags only Windows-drive (/mnt) launcher paths", () => {
    // Arrange
    // Sourcing the launcher must not execute main (the BASH_SOURCE == $0
    // guard), so the predicate is probeable without a real /mnt path — which
    // only root could create.
    const paths = [
        "/mnt/c/Users/me/.local/bin/defined",
        "/home/me/.local/bin/defined",
        "/c/Users/me/bin/defined",
        "bin/defined",
    ];
    const script = `source "${LAUNCHER}"; for p in ${paths
        .map((p) => `'${p}'`)
        .join(
            " ",
        )}; do if is_windows_mounted "$p"; then echo "yes $p"; else echo "no $p"; fi; done`;

    // Act
    const r = spawnSync("bash", ["-c", script], { encoding: "utf8" });

    // Assert
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(
        r.stdout.trim().split("\n"),
        paths.map((p, i) => `${i === 0 ? "yes" : "no"} ${p}`),
    );
});

/**
 * Call one launcher predicate after sourcing it. `main` is guarded at the
 * bottom of cli/defined, so sourcing exposes the functions without executing a
 * verb. `$1` carries the launcher path so quoting never reaches the script.
 */
function sourceCall(
    command: string,
    args: string[] = [],
    env: Record<string, string> = {},
): string {
    const r = spawnSync(
        "bash",
        ["-c", `source "$1"; shift; ${command} "$@"`, "_", LAUNCHER, ...args],
        { encoding: "utf8", env: { ...process.env, ...env } },
    );
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
}

/** The launcher's repo key: sha256 of the resolved toplevel, first 12 chars. */
function estateHash(path: string): string {
    return createHash("sha256")
        .update(realpathSync(path))
        .digest("hex")
        .slice(0, 12);
}

// Why use assertion-in-loop here: one behaviour (the class matrix), and each
// row is a boundary the rule must keep straight; a failure names its row.
test("volume_class classifies the liveness matrix", () => {
    // Arrange
    const cases: Array<{
        name: string;
        args: [string, string, string, string, string];
        expected: string;
    }> = [
        {
            name: "live path on its current pin",
            args: ["node", "abc123def456", "/alive", "abc123def456", "0"],
            expected: "LIVE",
        },
        {
            name: "live path on a superseded pin",
            args: ["cache", "abc123def456", "/alive", "deadbeef1234", "0"],
            expected: "ORPHAN-PIN",
        },
        {
            name: "repo path gone",
            args: ["node", "abc123def456", "", "", "0"],
            expected: "DEAD-PATH",
        },
        {
            name: "versionless path keeps every pin (the shim's tool-versions key)",
            args: ["node", "4792f94b4ef0", "/alive", "latest", "0"],
            expected: "LIVE",
        },
        {
            name: "versionless path keeps a latest-keyed volume",
            args: ["node", "latest", "/alive", "latest", "0"],
            expected: "LIVE",
        },
        {
            name: "unreadable pin is kept",
            args: ["node", "abc123def456", "/alive", "", "0"],
            expected: "LIVE",
        },
        {
            name: "invalid pin is kept",
            args: ["node", "abc123def456", "/alive", "invalid:latest", "0"],
            expected: "LIVE",
        },
        {
            name: "legacy repo-scoped cache with the global store present",
            args: ["npm", "", "/alive", "latest", "1"],
            expected: "LEGACY",
        },
        {
            name: "legacy nuget cache before the global store exists",
            args: ["nuget", "", "/alive", "latest", "0"],
            expected: "LIVE",
        },
        {
            name: "legacy cache on a dead path",
            args: ["npm", "", "", "", "1"],
            expected: "DEAD-PATH",
        },
    ];
    for (const c of cases) {
        // Act
        const out = sourceCall("volume_class", c.args);

        // Assert
        assert.equal(out, c.expected, c.name);
    }
});

test("current_pin reads a concrete pin and keeps versionless as latest", async () => {
    // Arrange
    const root = await mkdtemp(join(tmpdir(), "quality-pin-"));
    try {
        await mkdir(join(root, "pinned"));
        await writeFile(
            join(root, "pinned", ".defined.json"),
            JSON.stringify({ version: "abc123def456" }),
        );
        await mkdir(join(root, "versionless"));
        await writeFile(
            join(root, "versionless", ".defined.json"),
            JSON.stringify({ coverage: {} }),
        );
        await mkdir(join(root, "invalid"));
        await writeFile(
            join(root, "invalid", ".defined.json"),
            JSON.stringify({ version: "latest" }),
        );
        // Act — one call per config shape, in one act statement.
        const tokens = ["pinned", "versionless", "invalid"].map((dir) =>
            sourceCall("current_pin", [join(root, dir)]),
        );

        // Assert
        assert.deepEqual(tokens, ["abc123def456", "latest", "invalid:latest"]);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("estate_hashes hashes every git entry's realpath under the roots", async () => {
    // Arrange — a checkout, a symlink to it, and a worktree (.git is a file).
    const root = await mkdtemp(join(tmpdir(), "quality-estate-"));
    try {
        const checkout = join(root, "checkout");
        await mkdir(join(checkout, ".git"), { recursive: true });
        const worktree = join(root, "worktree");
        await mkdir(worktree);
        await writeFile(join(worktree, ".git"), "gitdir: /elsewhere\n");
        await symlink(checkout, join(root, "alias"));
        const notARepo = join(root, "not-a-repo");
        await mkdir(notARepo);

        // Act
        const out = sourceCall("estate_hashes", [], {
            DEFINED_ESTATE_ROOTS: root,
        });

        // Assert
        const hashes = out
            .split("\n")
            .map((line) => line.split("\t")[0])
            .sort();
        assert.deepEqual(
            hashes,
            [estateHash(checkout), estateHash(worktree)].sort(),
            "only .git entries are hashed; the symlink resolves to its target",
        );
        assert.ok(
            !hashes.includes(estateHash(notARepo)),
            "a directory without .git is not an estate member",
        );
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("estate_hashes skips a checkout reachable only through a symlinked directory", async () => {
    // Arrange — the named root reaches the checkout only through a symlink,
    // which the walk does not follow: a ruled ceiling, not an accident.
    const root = await mkdtemp(join(tmpdir(), "quality-estate-link-"));
    try {
        await mkdir(join(root, "data", "repos", "checkout", ".git"), {
            recursive: true,
        });
        await mkdir(join(root, "home"));
        await symlink(join(root, "data", "repos"), join(root, "home", "repos"));

        // Act
        const out = sourceCall("estate_hashes", [], {
            DEFINED_ESTATE_ROOTS: join(root, "home"),
        });

        // Assert
        assert.equal(out, "", "find never descends a symlinked directory");
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("DEFINED_ESTATE_ROOTS reaches the checkout when its real root is named", async () => {
    // Arrange — the same layout, with the real root added.
    const root = await mkdtemp(join(tmpdir(), "quality-estate-real-"));
    try {
        const checkout = join(root, "data", "repos", "checkout");
        await mkdir(join(checkout, ".git"), { recursive: true });
        await mkdir(join(root, "home"));
        await symlink(join(root, "data", "repos"), join(root, "home", "repos"));

        // Act
        const out = sourceCall("estate_hashes", [], {
            DEFINED_ESTATE_ROOTS: `${join(root, "home")}:${join(root, "data")}`,
        });

        // Assert
        assert.equal(out, `${estateHash(checkout)}\t${checkout}`);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("estate_hashes stops at a checkout's .git instead of walking its internals", async () => {
    // Arrange — a nested .git under .git/objects must never be hashed.
    const root = await mkdtemp(join(tmpdir(), "quality-estate-git-"));
    try {
        const checkout = join(root, "checkout");
        await mkdir(join(checkout, ".git", "objects", "nested", ".git"), {
            recursive: true,
        });

        // Act
        const out = sourceCall("estate_hashes", [], {
            DEFINED_ESTATE_ROOTS: root,
        });

        // Assert
        assert.equal(out, `${estateHash(checkout)}\t${checkout}`);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

/** Script the fake engine's volume list and its name → path labels. */
async function writeVolumes(
    fixture: Fixture,
    names: string[],
    labels: Array<[string, string]> = [],
): Promise<{ volumes: string; labels: string }> {
    const volumes = join(fixture.bin, "volumes.txt");
    const labelFile = join(fixture.bin, "labels.tsv");
    await writeFile(volumes, names.map((name) => `${name}\n`).join(""));
    await writeFile(
        labelFile,
        labels.map(([name, path]) => `${name}\t${path}\n`).join(""),
    );
    return { volumes, labels: labelFile };
}

/** A checkout under an estate root: `.git` plus an optional config pin. */
async function makeCheckout(dir: string, pin?: string): Promise<void> {
    await mkdir(join(dir, ".git"), { recursive: true });
    if (pin !== undefined) {
        await writeFile(
            join(dir, ".defined.json"),
            `${JSON.stringify({ version: pin })}\n`,
        );
    }
}

/** The `prune` invocation shared by the lifecycle tests. */
async function runPrune(
    fixture: Fixture,
    env: Record<string, string>,
    args: string[] = ["prune"],
): Promise<LauncherRun> {
    return runLauncher({
        fixture,
        args,
        env,
        cwd: fixture.root,
    });
}

test("prune removes dead-path and orphan-pin volumes, keeping live ones", async () => {
    // Arrange — one live checkout on its current pin; every other class is
    // represented by a volume name the rule must sort.
    await withFixture(undefined, async (fixture) => {
        const estate = join(fixture.root, "estate");
        const live = join(estate, "live");
        await makeCheckout(live, "abc123def456");
        const liveHash = estateHash(live);
        const deadHash = "0123456789ab";
        assert.notEqual(deadHash, liveHash, "fixture hashes must differ");
        const volumes = await writeVolumes(fixture, [
            `defined-node-abc123def456-${liveHash}`,
            `defined-cache-deadbeef1234-${liveHash}`,
            `defined-npm-${deadHash}`,
            `defined-npm-${liveHash}`,
        ]);

        // Act
        const r = await runPrune(fixture, {
            DEFINED_ESTATE_ROOTS: estate,
            FAKE_VOLUMES_FILE: volumes.volumes,
            FAKE_LABELS_FILE: volumes.labels,
        });

        // Assert — two removals, the two live caches untouched name-for-name.
        assert.equal(r.status, 0, r.stderr);
        assert.ok(
            r.log.includes(
                `volume rm -f defined-cache-deadbeef1234-${liveHash}`,
            ),
            "the superseded pin is removed",
        );
        assert.ok(
            r.log.includes(`volume rm -f defined-npm-${deadHash}`),
            "the dead path's repo-scoped cache is removed",
        );
        assert.ok(
            !r.log.includes(
                `volume rm -f defined-node-abc123def456-${liveHash}`,
            ),
            "the current pin's dependency cache survives",
        );
        assert.ok(
            !r.log.includes(`volume rm -f defined-npm-${liveHash}`),
            "a live path's repo-scoped cache survives",
        );
        assert.equal(r.stdout.trim().split("\n").length, 1, "one JSON line");
        assert.deepEqual(JSON.parse(r.stdout), {
            status: "compliant",
            removed: 2,
        });
    });
});

test("prune keeps every pin-keyed volume for a versionless checkout", async () => {
    // Arrange — the source shim keys by tool-versions, not an image pin.
    await withFixture(undefined, async (fixture) => {
        const estate = join(fixture.root, "estate");
        const live = join(estate, "live");
        await makeCheckout(live);
        const liveHash = estateHash(live);
        const volumes = await writeVolumes(fixture, [
            `defined-node-4792f94b4ef0-${liveHash}`,
            `defined-node-latest-${liveHash}`,
            `defined-cache-latest-${liveHash}`,
        ]);

        // Act
        const r = await runPrune(fixture, {
            DEFINED_ESTATE_ROOTS: estate,
            FAKE_VOLUMES_FILE: volumes.volumes,
            FAKE_LABELS_FILE: volumes.labels,
        });

        // Assert
        assert.equal(r.status, 0, r.stderr);
        assert.deepEqual(
            r.log.filter((line) => line.startsWith("volume rm")),
            [],
            "no versionless pin is treated as stale",
        );
        assert.deepEqual(JSON.parse(r.stdout), {
            status: "compliant",
            removed: 0,
        });
    });
});

test("prune reaps a legacy repo-scoped cache once its global store exists", async () => {
    // Arrange — npm's global exists, nuget's does not; both have a legacy
    // repo-scoped cache on a live path.
    await withFixture(undefined, async (fixture) => {
        const estate = join(fixture.root, "estate");
        const live = join(estate, "live");
        await makeCheckout(live, "abc123def456");
        const liveHash = estateHash(live);
        const volumes = await writeVolumes(fixture, [
            "defined-npm",
            `defined-npm-${liveHash}`,
            `defined-nuget-${liveHash}`,
        ]);

        // Act
        const r = await runPrune(fixture, {
            DEFINED_ESTATE_ROOTS: estate,
            FAKE_VOLUMES_FILE: volumes.volumes,
            FAKE_LABELS_FILE: volumes.labels,
        });

        // Assert — one removal, name for name: the legacy npm cache goes with
        // its global replacement; the nuget legacy cache and both global
        // stores stay.
        assert.equal(r.status, 0, r.stderr);
        assert.deepEqual(
            r.log.filter((line) => line.startsWith("volume rm")),
            [`volume rm -f defined-npm-${liveHash}`],
            "only the legacy npm cache goes; neither global store nor the nuget legacy cache",
        );
    });
});

test("prune trusts a path label over the estate hash", async () => {
    // Arrange — a volume whose label path is gone, and a live labelled volume
    // whose hash the estate does not contain.
    await withFixture(undefined, async (fixture) => {
        const estate = join(fixture.root, "estate");
        const live = join(estate, "live");
        await makeCheckout(live, "abc123def456");
        const liveHash = estateHash(live);
        const elsewhere = join(fixture.root, "never-existed");
        const volumes = await writeVolumes(
            fixture,
            [
                `defined-node-abc123def456-${liveHash}`,
                "defined-cache-abc123def456-ffffffffffff",
            ],
            [
                [`defined-node-abc123def456-${liveHash}`, elsewhere],
                ["defined-cache-abc123def456-ffffffffffff", live],
            ],
        );

        // Act
        const r = await runPrune(fixture, {
            DEFINED_ESTATE_ROOTS: estate,
            FAKE_VOLUMES_FILE: volumes.volumes,
            FAKE_LABELS_FILE: volumes.labels,
        });

        // Assert
        assert.equal(r.status, 0, r.stderr);
        assert.ok(
            r.log.includes(
                `volume rm -f defined-node-abc123def456-${liveHash}`,
            ),
            "a labelled volume whose path is gone is dead despite its hash",
        );
        assert.ok(
            !r.log.includes(
                "volume rm -f defined-cache-abc123def456-ffffffffffff",
            ),
            "a live labelled volume is kept even when the estate cannot see it",
        );
    });
});

test("prune joins labelled volumes by estate hash when labels cannot be read", async () => {
    // Arrange — both labels are unreadable: one volume's hash is a live
    // checkout, the other's is gone.
    await withFixture(undefined, async (fixture) => {
        const estate = join(fixture.root, "estate");
        const live = join(estate, "live");
        await makeCheckout(live, "abc123def456");
        const liveHash = estateHash(live);
        const elsewhere = join(fixture.root, "never-existed");
        const liveVolume = `defined-cache-abc123def456-${liveHash}`;
        const deadVolume = "defined-cache-abc123def456-ffffffffffff";
        const volumes = await writeVolumes(
            fixture,
            [liveVolume, deadVolume],
            [
                [liveVolume, elsewhere],
                [deadVolume, elsewhere],
            ],
        );

        // Act
        const r = await runPrune(fixture, {
            DEFINED_ESTATE_ROOTS: estate,
            FAKE_VOLUMES_FILE: volumes.volumes,
            FAKE_LABELS_FILE: volumes.labels,
            FAKE_VOLUME_INSPECT_FAIL: "1",
        });

        // Assert
        assert.equal(r.status, 0, r.stderr);
        assert.deepEqual(
            r.log.filter((line) => line.startsWith("volume rm")),
            [`volume rm -f ${deadVolume}`],
            "without labels the estate hash decides: the live checkout's volume stays",
        );
    });
});

test("prune reports an engine refusal without failing", async () => {
    // Arrange
    await withFixture(undefined, async (fixture) => {
        const volumes = await writeVolumes(fixture, [
            "defined-npm-0123456789ab",
        ]);

        // Act
        const r = await runPrune(fixture, {
            DEFINED_ESTATE_ROOTS: join(fixture.root, "empty-estate"),
            FAKE_VOLUMES_FILE: volumes.volumes,
            FAKE_LABELS_FILE: volumes.labels,
            FAKE_VOLUME_FAIL: "1",
        });

        // Assert
        assert.equal(r.status, 0, "a refusal is reported, not fatal");
        assert.deepEqual(JSON.parse(r.stdout), {
            status: "compliant",
            removed: 0,
            failed: ["defined-npm-0123456789ab"],
        });
    });
});

test("prune fails loudly with no engine", async () => {
    // Arrange
    await withFixture(undefined, async (fixture) => {
        // Act
        const r = await runLauncher({
            fixture,
            args: ["prune"],
            engines: [],
            barePath: true,
        });

        // Assert
        assert.equal(r.status, 1);
        assert.match(r.stderr, /no container engine found/u);
        assert.equal(r.stdout, "");
    });
});

test("prune --dry-run lists without removing", async () => {
    // Arrange
    await withFixture(undefined, async (fixture) => {
        const estate = join(fixture.root, "estate");
        const live = join(estate, "live");
        await makeCheckout(live, "abc123def456");
        const liveHash = estateHash(live);
        const dead = "defined-npm-0123456789ab";
        const orphan = `defined-cache-deadbeef1234-${liveHash}`;
        const volumes = await writeVolumes(fixture, [dead, orphan]);

        // Act
        const r = await runPrune(
            fixture,
            {
                DEFINED_ESTATE_ROOTS: estate,
                FAKE_VOLUMES_FILE: volumes.volumes,
                FAKE_LABELS_FILE: volumes.labels,
            },
            ["prune", "--dry-run"],
        );

        // Assert
        assert.equal(r.status, 0, r.stderr);
        assert.deepEqual(
            r.log.filter((line) => line.startsWith("volume rm")),
            [],
            "a dry run removes nothing",
        );
        assert.equal(r.stdout.trim().split("\n").length, 1, "one JSON line");
        const report = JSON.parse(r.stdout);
        assert.equal(report.status, "compliant");
        assert.deepEqual(report.wouldRemove.sort(), [dead, orphan].sort());
        assert.equal(report.removed, undefined);
    });
});

test("prune ignores names outside the volume scheme", async () => {
    // Arrange — one valid dead volume plus names that must not be touched.
    await withFixture(undefined, async (fixture) => {
        const volumes = await writeVolumes(fixture, [
            "some-other-volume",
            "defined-node-nothex-0123456789ab",
            "defined-node-abc123def456-0123456789ab0",
            "defined-nugetx-0123456789ab",
            "defined-cache-abcdef-0123456789ab",
            "defined-cache-abcdef0-0123456789ab",
            "defined-npm-0123456789ab",
        ]);

        // Act
        const r = await runPrune(fixture, {
            DEFINED_ESTATE_ROOTS: join(fixture.root, "empty-estate"),
            FAKE_VOLUMES_FILE: volumes.volumes,
            FAKE_LABELS_FILE: volumes.labels,
        });

        // Assert
        assert.equal(r.status, 0, r.stderr);
        assert.deepEqual(
            r.log.filter((line) => line.startsWith("volume rm")),
            [
                "volume rm -f defined-cache-abcdef0-0123456789ab",
                "volume rm -f defined-npm-0123456789ab",
            ],
            "only parsed names are classified and removed; a 7-hex pin is the boundary",
        );
    });
});

test("prune rejects a malformed invocation with usage and no action", async () => {
    // Arrange — a refused engine, so a run that slipped through would fail
    // loudly instead of looking like a clean store.
    await withFixture(undefined, async (fixture) => {
        const cases = [
            ["prune", "bogus"],
            ["prune", "--dry-run", "extra"],
        ];

        // Act
        const seen: Array<[number, string, number, boolean]> = [];
        for (const args of cases) {
            const r = await runPrune(
                fixture,
                { FAKE_VOLUME_LS_FAIL: "1" },
                args,
            );
            seen.push([
                r.status,
                r.stdout,
                r.log.length,
                r.stderr.startsWith("usage: defined "),
            ]);
        }

        // Assert
        assert.deepEqual(seen, [
            [2, "", 0, true],
            [2, "", 0, true],
        ]);
    });
});

test("update sweeps a labelled stale volume for another live repo", async () => {
    // Arrange — another checkout's superseded pin, labelled with its path.
    const oldPin = "abcdef123456";
    await withFixture(oldPin, async (fixture) => {
        const estate = join(fixture.root, "estate");
        const other = join(estate, "other");
        await makeCheckout(other, "abc123def456");
        const stale = `defined-node-deadbeef1234-${estateHash(other)}`;
        const volumes = await writeVolumes(fixture, [stale], [[stale, other]]);

        // Act
        const r = await runLauncher({
            fixture,
            args: ["update", PIN],
            env: {
                FAKE_GIT_REMOTE: "origin",
                FAKE_GIT_REMOTE_URL: "https://github.com/me/app.git",
                FAKE_VOLUMES_FILE: volumes.volumes,
                FAKE_LABELS_FILE: volumes.labels,
                DEFINED_BIN_DIR: fixture.install,
            },
        });

        // Assert
        assert.equal(r.status, 0, r.stderr);
        assert.ok(
            r.log.includes(`volume rm -f ${stale}`),
            "a labelled superseded pin is reclaimed estate-wide",
        );
        assert.ok(
            hasLine(r.stdout, "pruned 1 estate volume(s)"),
            "the sweep reports what it removed",
        );
    });
});

test("update's sweep leaves unlabelled volumes to prune", async () => {
    // Arrange — an unlabelled dead volume; only `prune` may join it to the
    // estate, and the sweep must not spend that scan on every update.
    const oldPin = "abcdef123456";
    await withFixture(oldPin, async (fixture) => {
        const volumes = await writeVolumes(fixture, [
            "defined-npm-0123456789ab",
        ]);

        // Act
        const r = await runLauncher({
            fixture,
            args: ["update", PIN],
            env: {
                FAKE_GIT_REMOTE: "origin",
                FAKE_GIT_REMOTE_URL: "https://github.com/me/app.git",
                FAKE_VOLUMES_FILE: volumes.volumes,
                FAKE_LABELS_FILE: volumes.labels,
                DEFINED_BIN_DIR: fixture.install,
            },
        });

        // Assert
        assert.equal(r.status, 0, r.stderr);
        assert.ok(
            !r.log.includes("volume rm -f defined-npm-0123456789ab"),
            "an unlabelled volume is not swept",
        );
        assert.ok(!hasLine(r.stdout, "estate volume(s)"));
    });
});

test("update's sweep removes nothing when labels cannot be read", async () => {
    // Arrange — a superseded pin whose label the engine will not return; only
    // prune's estate join could judge it, and the sweep must not spend that.
    const oldPin = "abcdef123456";
    await withFixture(oldPin, async (fixture) => {
        const estate = join(fixture.root, "estate");
        const other = join(estate, "other");
        await makeCheckout(other, "abc123def456");
        const stale = `defined-node-deadbeef1234-${estateHash(other)}`;
        const volumes = await writeVolumes(fixture, [stale], [[stale, other]]);

        // Act
        const r = await runLauncher({
            fixture,
            args: ["update", PIN],
            env: {
                FAKE_GIT_REMOTE: "origin",
                FAKE_GIT_REMOTE_URL: "https://github.com/me/app.git",
                FAKE_VOLUMES_FILE: volumes.volumes,
                FAKE_LABELS_FILE: volumes.labels,
                FAKE_VOLUME_INSPECT_FAIL: "1",
                DEFINED_BIN_DIR: fixture.install,
            },
        });

        // Assert
        assert.equal(r.status, 0, r.stderr);
        assert.ok(
            !r.log.includes(`volume rm -f ${stale}`),
            "an unreadable label leaves the volume to prune",
        );
        assert.ok(!hasLine(r.stdout, "estate volume(s)"));
    });
});

test("update reports a refused sweep without failing", async () => {
    // Arrange
    const oldPin = "abcdef123456";
    await withFixture(oldPin, async (fixture) => {
        const estate = join(fixture.root, "estate");
        const other = join(estate, "other");
        await makeCheckout(other, "abc123def456");
        const stale = `defined-node-deadbeef1234-${estateHash(other)}`;
        const volumes = await writeVolumes(fixture, [stale], [[stale, other]]);

        // Act
        const r = await runLauncher({
            fixture,
            args: ["update", PIN],
            env: {
                FAKE_GIT_REMOTE: "origin",
                FAKE_GIT_REMOTE_URL: "https://github.com/me/app.git",
                FAKE_VOLUMES_FILE: volumes.volumes,
                FAKE_LABELS_FILE: volumes.labels,
                FAKE_VOLUME_FAIL: "1",
                DEFINED_BIN_DIR: fixture.install,
            },
        });

        // Assert
        assert.equal(r.status, 0, "a refused sweep must not fail the update");
        assert.match(
            r.stderr,
            /could not prune defined-node-deadbeef1234-[0-9a-f]{12} — continuing/u,
        );
    });
});

test("comply labels the pin-keyed volumes before the run", async () => {
    // Arrange
    await withFixture("abc12345", async (fixture) => {
        const repoHash = estateHash(fixture.repo);

        // Act
        const r = await runLauncher({ fixture, args: ["comply"] });

        // Assert
        assert.equal(r.status, 0, r.stderr);
        const runIndex = r.log.findIndex((line) => line.startsWith("run --rm"));
        const nodeCreate = `defined-node-abc12345-${repoHash}`;
        const cacheCreate = `defined-cache-abc12345-${repoHash}`;
        const node = r.log.find((line) => line.includes(nodeCreate));
        const cache = r.log.find((line) => line.includes(cacheCreate));
        assert.equal(
            node,
            `volume create --label defined.repo.path=${fixture.repo} ${nodeCreate}`,
        );
        assert.equal(
            cache,
            `volume create --label defined.repo.path=${fixture.repo} ${cacheCreate}`,
        );
        assert.ok(
            r.log.indexOf(node!) < runIndex,
            "the dependency label is applied before the run mounts the volume",
        );
        assert.ok(
            r.log.indexOf(cache!) < runIndex,
            "the content label is applied before the run mounts the volume",
        );
    });
});

test("a failed label creation does not fail the gate", async () => {
    // Arrange — an engine that refuses `volume create` still auto-creates
    // the volume on the run's `-v` mount.
    await withFixture("abc12345", async (fixture) => {
        // Act
        const r = await runLauncher({
            fixture,
            args: ["comply"],
            env: { FAKE_VOLUME_CREATE_FAIL: "1" },
        });

        // Assert
        assert.equal(r.status, 0, r.stderr);
        assert.ok(r.log.some((line) => line.startsWith("run --rm")));
    });
});

test("mounts the machine-global npm and nuget stores", async () => {
    // Arrange
    await withFixture("abc12345", async (fixture) => {
        // Act
        const r = await runLauncher({ fixture, args: ["comply"] });

        // Assert
        assert.equal(r.status, 0, r.stderr);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.ok(run, "comply must invoke the engine");
        assert.match(run!, /-v defined-npm:\/home\/node\/\.npm( |$)/u);
        assert.match(
            run!,
            /-v defined-nuget:\/home\/node\/\.nuget\/packages( |$)/u,
        );
        assert.doesNotMatch(run!, /defined-npm-/u, "no per-repo npm store");
        assert.doesNotMatch(run!, /defined-nuget-/u, "no per-repo nuget store");
    });
});

test("prune fails loudly when the engine cannot list volumes", async () => {
    // Arrange — an engine that answers but cannot enumerate (daemon down).
    await withFixture(undefined, async (fixture) => {
        // Act
        const r = await runPrune(fixture, {
            FAKE_VOLUME_LS_FAIL: "1",
            DEFINED_ESTATE_ROOTS: join(fixture.root, "empty-estate"),
        });

        // Assert
        assert.equal(r.status, 1);
        assert.match(r.stderr, /cannot list .* volumes/u);
        assert.equal(r.stdout, "", "no result line may claim a clean store");
    });
});
