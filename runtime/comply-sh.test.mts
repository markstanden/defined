// Tests for runtime/comply.sh: the source-development shim behind
// `cli/defined`'s source-repo delegation. Like the launcher suite, a fake
// engine and a fake git are injected on PATH, so no container, image, network
// or real repository is needed.
// Run: node --test runtime/comply-sh.test.mts

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { fixtureGitEnv } from "../lib/proc.mts";
import { escapeRegex } from "./core/regex-escape.mts";
import { nodeEnv } from "./lib/adapters/env.mts";

const SHIM = resolve(import.meta.dirname, "comply.sh");

interface ShimRun {
    status: number;
    stdout: string;
    stderr: string;
    log: string[];
    /** What the fake engine saw at FAKE_RUN_OBSERVE when `run` was invoked. */
    observed: string[];
}

interface Fixture {
    root: string;
    bin: string;
    repo: string;
}

/** The launching user's uid, as the fake engine reports a mount point. */
function hostUid(): string {
    const uid = process.getuid?.();
    assert.ok(uid !== undefined, "the shim is POSIX-only");
    return String(uid);
}

/**
 * Write the fake engine: `image inspect` reports the image present (so the shim
 * never builds), and `run` records its argv, what it found at
 * FAKE_RUN_OBSERVE, then exits with FAKE_RUN_EXIT when that is set. With
 * FAKE_IMAGE_ABSENT set, `inspect` fails until a `build` writes
 * FAKE_BUILD_MARKER, and the build sleeps FAKE_BUILD_SLEEP — the cold-tag race.
 */
async function fakeEngine(bin: string, env: Record<string, string> = {}): Promise<void> {
    const envAssign = Object.entries(env)
        .map(([k, v]) => `export ${k}="${v}"`)
        .join("\n");
    const script = `#!/usr/bin/env bash
${envAssign}
printf '%s\\n' "$*" >> "${join(bin, "podman.log")}"
if [[ "$1" == "image" && "$2" == "inspect" ]]; then
    if [[ -n "\${FAKE_IMAGE_ABSENT:-}" && ! -e "\${FAKE_BUILD_MARKER:-}" ]]; then
        exit 1
    fi
    exit 0
fi
if [[ "$1" == "build" ]]; then
    # With FAKE_WAIT_FOR_INSPECTS set, hold the build until that many shims
    # have inspected: the overlap is the race, so the test cannot pass by
    # running the two shims one after the other.
    for _ in $(seq 1 250); do
        if [[ -z "\${FAKE_WAIT_FOR_INSPECTS:-}" ]]; then
            break
        fi
        if [[ "$(grep -c '^image inspect' "${join(bin, "podman.log")}")" -ge "\${FAKE_WAIT_FOR_INSPECTS}" ]]; then
            break
        fi
        sleep 0.02
    done
    sleep "\${FAKE_BUILD_SLEEP:-0}"
    if [[ -n "\${FAKE_BUILD_MARKER:-}" ]]; then
        : > "\${FAKE_BUILD_MARKER}"
    fi
    exit 0
fi
if [[ "$1" == "run" ]]; then
    if [[ -n "\${FAKE_RUN_STDOUT:-}" ]]; then
        printf '%s\\n' "\${FAKE_RUN_STDOUT}"
    fi
    if [[ -n "\${FAKE_RUN_STDERR:-}" ]]; then
        printf '%s\\n' "\${FAKE_RUN_STDERR}" >&2
    fi
    if [[ -n "\${FAKE_RUN_OBSERVE:-}" ]]; then
        if [[ -d "\${FAKE_RUN_OBSERVE}" ]]; then
            printf 'present:%s:%s\\n' "$(stat -c %u "\${FAKE_RUN_OBSERVE}")" "$(ls -A "\${FAKE_RUN_OBSERVE}" | wc -l)" >> "${join(bin, "observe.log")}"
        else
            printf 'absent:0:0\\n' >> "${join(bin, "observe.log")}"
        fi
    fi
    if [[ -n "\${FAKE_RUN_EXIT:-}" ]]; then
        exit "\${FAKE_RUN_EXIT}"
    fi
fi
exit 0
`;
    const path = join(bin, "podman");
    await writeFile(path, script);
    await chmod(path, 0o755);
}

/** Write a fake git that always reports `repo` as the top-level. */
async function fakeGit(bin: string, repo: string): Promise<void> {
    const script = `#!/usr/bin/env bash
if [[ "$*" == *"rev-parse --show-toplevel"* ]]; then
    echo "${repo}"
    exit 0
fi
if [[ "$*" == *"rev-parse HEAD"* ]]; then
    echo "0123456789abcdef0123456789abcdef01234567"
    exit 0
fi
exit 1
`;
    const path = join(bin, "git");
    await writeFile(path, script);
    await chmod(path, 0o755);
}

/** Write a fake git that cannot resolve a top-level, as outside a checkout. */
async function fakeGitRefusing(bin: string): Promise<void> {
    const script = `#!/usr/bin/env bash
exit 1
`;
    const path = join(bin, "git");
    await writeFile(path, script);
    await chmod(path, 0o755);
}

/** Run the shim against a fresh fixture, always cleaning up. */
/**
 * Run a test body against a fresh fixture (fake bin + repo + fake git), always
 * cleaning up. The fake engine is written by each test, since its env carries
 * paths that only exist once the fixture root is known.
 */
async function withFixture(fn: (fixture: Fixture) => Promise<void>): Promise<void> {
    const root = await mkdtemp(join(tmpdir(), "defined-shim-"));
    const bin = join(root, "bin");
    const repo = join(root, "repo");
    await mkdir(bin);
    await mkdir(repo);
    await fakeGit(bin, repo);
    try {
        await fn({ root, bin, repo });
    } finally {
        await rm(root, { recursive: true, force: true });
    }
}

/** Invoke the shim with the fakes ahead of the real PATH. */
async function runShim(
    fixture: Fixture,
    args: string[],
    env: Record<string, string> = {},
): Promise<ShimRun> {
    const result = spawnSync(SHIM, args, {
        cwd: fixture.repo,
        encoding: "utf8",
        env: {
            ...fixtureGitEnv({ env: nodeEnv.all() }),
            PATH: [fixture.bin, process.env.PATH ?? ""].join(":"),
            ...env,
        },
    });
    const read = async (name: string): Promise<string[]> => {
        try {
            const content = await readFile(join(fixture.bin, name), "utf8");
            return content.trim().split("\n").filter(Boolean);
        } catch {
            return [];
        }
    };
    return {
        status: result.status ?? 1,
        stdout: result.stdout ?? "",
        stderr: result.stderr ?? "",
        log: await read("podman.log"),
        observed: await read("observe.log"),
    };
}

/** The repo hash the shim keys its named volumes by. */
function repoHash(repo: string): string {
    return createHash("sha256").update(repo).digest("hex").slice(0, 12);
}

/** The image pin the shim keys its named volumes by. */
function pinHash(): string {
    return createHash("sha256")
        .update(readFileSync(resolve(import.meta.dirname, "tool-versions.env")))
        .digest("hex")
        .slice(0, 12);
}

test("writes one JSON error line when run outside a git repository", async () => {
    await withFixture(async (fixture) => {
        // Arrange — a git that cannot resolve a top level, as outside a checkout.
        await fakeGitRefusing(fixture.bin);

        // Act
        const r = await runShim(fixture, []);

        // Assert — the stdout contract holds even when there is no repo.
        assert.equal(r.status, 1);
        const parsed = JSON.parse(r.stdout) as {
            status: string;
            errors?: { check?: string; message?: string }[];
        };
        assert.equal(parsed.status, "error");
        assert.equal(parsed.errors?.[0]?.check, "git");
        assert.match(r.stderr, /not inside a git repository/u);
    });
});

test("creates the deps mount point as the host user, then removes it", async () => {
    await withFixture(async (fixture) => {
        // Arrange
        const deps = join(fixture.repo, "node_modules");
        await fakeEngine(fixture.bin, { FAKE_RUN_OBSERVE: deps });

        // Act
        const r = await runShim(fixture, []);

        // Assert
        assert.equal(r.status, 0, r.stderr);
        assert.deepEqual(r.observed, [`present:${hostUid()}:0`]);
        await assert.rejects(stat(deps), "the shim's own mount point must not persist");
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.match(
            run!,
            new RegExp(
                `-v defined-node-[0-9a-f]{12}-${escapeRegex(repoHash(fixture.repo))}:/repo/node_modules( |$)`,
                "u",
            ),
        );
    });
});

test("mounts the machine-global npm and nuget stores", async () => {
    await withFixture(async (fixture) => {
        // Arrange — the engine reports the image present, so nothing builds.
        await fakeEngine(fixture.bin);

        // Act
        const r = await runShim(fixture, []);

        // Assert — the shim and the launcher must agree on the store scheme.
        assert.equal(r.status, 0, r.stderr);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.ok(run, "the shim must invoke the engine");
        assert.match(run!, /-v defined-npm:\/home\/node\/\.npm( |$)/u);
        assert.match(run!, /-v defined-nuget:\/home\/node\/\.nuget\/packages( |$)/u);
        assert.doesNotMatch(run!, /defined-npm-/u, "no per-repo npm store");
        assert.doesNotMatch(run!, /defined-nuget-/u, "no per-repo nuget store");
    });
});

test("labels the per-repo volumes with the checkout path", async () => {
    await withFixture(async (fixture) => {
        // Arrange — the engine reports the image present, so nothing builds.
        await fakeEngine(fixture.bin);

        // Act
        const r = await runShim(fixture, []);

        // Assert — `defined prune` joins the label path back to the checkout.
        assert.equal(r.status, 0, r.stderr);
        const creates = r.log.filter((line) => line.startsWith("volume create"));
        assert.deepEqual(creates, [
            `volume create --label defined.repo.path=${fixture.repo} defined-node-${pinHash()}-${repoHash(fixture.repo)}`,
            `volume create --label defined.repo.path=${fixture.repo} defined-cache-${pinHash()}-${repoHash(fixture.repo)}`,
        ]);
    });
});

test("mounts no deps volume and creates no mount point for explain", async () => {
    await withFixture(async (fixture) => {
        // Arrange
        const deps = join(fixture.repo, "node_modules");
        await fakeEngine(fixture.bin, { FAKE_RUN_OBSERVE: deps });

        // Act
        const r = await runShim(fixture, ["explain", "shell"]);

        // Assert
        assert.equal(r.status, 0, r.stderr);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.ok(run, "explain must invoke the engine");
        assert.doesNotMatch(run!, /defined-node-/u, "explain writes nothing");
        assert.ok(
            !r.log.some((line) => line.startsWith("volume create")),
            "explain creates no volumes",
        );
        assert.deepEqual(r.observed, ["absent:0:0"]);
        await assert.rejects(stat(deps));
    });
});

test("mounts no deps volume and creates no mount point for audit", async () => {
    await withFixture(async (fixture) => {
        // Arrange
        const deps = join(fixture.repo, "node_modules");
        await fakeEngine(fixture.bin, { FAKE_RUN_OBSERVE: deps });

        // Act
        const r = await runShim(fixture, ["audit", "--diff"]);

        // Assert
        assert.equal(r.status, 0, r.stderr);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.ok(run, "audit must invoke the engine");
        assert.match(run!, new RegExp(`-v ${escapeRegex(fixture.repo)}:/repo:ro`));
        assert.doesNotMatch(run!, /defined-node-/u, "audit writes nothing");
        assert.doesNotMatch(run!, /defined-cache-/u, "audit writes nothing");
        assert.match(run!, / audit --diff$/u);
        assert.ok(
            !r.log.some((line) => line.startsWith("volume create")),
            "audit creates no volumes",
        );
        assert.deepEqual(r.observed, ["absent:0:0"]);
        await assert.rejects(stat(deps));
    });
});

test("mounts the repo read-only with the content cache only for reflect", async () => {
    await withFixture(async (fixture) => {
        // Arrange
        await fakeEngine(fixture.bin, {});

        // Act
        const r = await runShim(fixture, ["reflect", "--effort", "e"]);

        // Assert
        assert.equal(r.status, 0, r.stderr);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.ok(run, "reflect must invoke the engine");
        assert.match(run!, new RegExp(`-v ${escapeRegex(fixture.repo)}:/repo:ro`));
        assert.match(
            run!,
            new RegExp(
                `-v defined-cache-${escapeRegex(pinHash())}-${escapeRegex(repoHash(fixture.repo))}:/home/node/\\.cache/defined:ro`,
            ),
        );
        assert.doesNotMatch(run!, /defined-node-/u, "reflect mounts no deps");
        assert.doesNotMatch(run!, /defined-npm:/u, "reflect mounts no npm store");
        assert.doesNotMatch(run!, /defined-nuget:/u, "reflect mounts no nuget");
        assert.match(run!, /reflect --effort e$/u);
        assert.ok(
            !r.log.some((line) => line.startsWith("volume create")),
            "reflect creates no volumes",
        );
    });
});

test("forwards local runtime and launcher revision for reflect", async () => {
    await withFixture(async (fixture) => {
        // Arrange
        await fakeEngine(fixture.bin, {});

        // Act
        const r = await runShim(fixture, ["reflect", "--effort", "e"]);

        // Assert
        assert.equal(r.status, 0, r.stderr);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.ok(run, "reflect must invoke the engine");
        assert.match(run!, /-e DEFINED_LOCAL_RUNTIME=1( |$)/u);
        assert.match(run!, /-e DEFINED_REPO_NAME=repo( |$)/u);
        assert.match(
            run!,
            /-e DEFINED_LAUNCHER_REV=0123456789abcdef0123456789abcdef01234567( |$)/u,
        );
    });
});

test("creates no mount point for reflect", async () => {
    await withFixture(async (fixture) => {
        // Arrange
        const deps = join(fixture.repo, "node_modules");
        await fakeEngine(fixture.bin, { FAKE_RUN_OBSERVE: deps });

        // Act
        const r = await runShim(fixture, ["reflect", "--effort", "e"]);

        // Assert
        assert.equal(r.status, 0, r.stderr);
        assert.deepEqual(r.observed, ["absent:0:0"]);
        await assert.rejects(stat(deps));
    });
});

test("passes the scan verb through to the gate with its flags", async () => {
    await withFixture(async (fixture) => {
        // Arrange
        await fakeEngine(fixture.bin, {});

        // Act
        const r = await runShim(fixture, ["scan", "--full"]);

        // Assert
        assert.equal(r.status, 0, r.stderr);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.ok(run, "scan must invoke the engine");
        assert.match(run!, /scan --full$/u);
        assert.doesNotMatch(run!, /--check-only/u, "scan is verbatim, not a check-only alias");
    });
});

test("propagates the gate's exit status", async () => {
    await withFixture(async (fixture) => {
        // Arrange
        await fakeEngine(fixture.bin, { FAKE_RUN_EXIT: "4" });

        // Act
        const r = await runShim(fixture, []);

        // Assert
        assert.equal(r.status, 4);
    });
});

for (const row of [
    { label: "explain", args: ["explain", "shell"] },
    { label: "reflect", args: ["reflect", "--effort", "e"] },
    { label: "audit", args: ["audit", "--diff"] },
]) {
    test(`${row.label} defaults to no container network`, async () => {
        await withFixture(async (fixture) => {
            // Arrange
            await fakeEngine(fixture.bin, {});

            // Act
            const r = await runShim(fixture, row.args, {
                DEFINED_NETWORK: "",
                DEFINED_OFFLINE: "",
            });

            // Assert
            assert.equal(r.status, 0, r.stderr);
            const run = r.log.find((line) => line.startsWith("run --rm"));
            assert.ok(run, `${row.label} must invoke the engine`);
            assert.match(run!, /--network=none /u);
        });
    });

    test(`${row.label} honours DEFINED_NETWORK over the offline default`, async () => {
        await withFixture(async (fixture) => {
            // Arrange
            await fakeEngine(fixture.bin, {});

            // Act
            const r = await runShim(fixture, row.args, {
                DEFINED_NETWORK: "host",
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
    await withFixture(async (fixture) => {
        // Arrange
        const tunError =
            "Error: pasta failed with exit code 1: Failed to open() /dev/net/tun: No such device";
        await fakeEngine(fixture.bin, {});

        // Act
        const r = await runShim(fixture, ["explain", "shell"], {
            DEFINED_NETWORK: "host",
            FAKE_RUN_STDOUT: "engine-stdout",
            FAKE_RUN_STDERR: tunError,
            FAKE_RUN_EXIT: "1",
        });

        // Assert
        assert.equal(r.status, 1);
        assert.match(r.stdout, /engine-stdout/u);
        assert.match(r.stderr, new RegExp(escapeRegex(tunError), "u"));
        assert.match(r.stderr, /DEFINED_NETWORK=host/u);
        assert.match(r.stderr, /DEFINED_OFFLINE=1/u);
    });
});

test("refuses disagreeing offline and host network settings before the engine runs", async () => {
    await withFixture(async (fixture) => {
        // Arrange
        await fakeEngine(fixture.bin, {});

        // Act
        const r = await runShim(fixture, [], {
            DEFINED_OFFLINE: "1",
            DEFINED_NETWORK: "host",
        });

        // Assert
        assert.equal(r.status, 1);
        assert.match(r.stderr, /DEFINED_OFFLINE and DEFINED_NETWORK/u);
        assert.deepEqual(r.log, []);
    });
});

test("tun text on engine stdout does not trigger the network hint", async () => {
    await withFixture(async (fixture) => {
        // Arrange
        const gateResult =
            "{'status':'not_compliant','errors':[{'message':'Error: pasta failed: /dev/net/tun'}]}";
        await fakeEngine(fixture.bin, {});

        // Act
        const r = await runShim(fixture, ["comply"], {
            DEFINED_NETWORK: "host",
            FAKE_RUN_STDOUT: gateResult,
            FAKE_RUN_EXIT: "1",
        });

        // Assert
        assert.equal(r.status, 1);
        assert.match(r.stdout, /not_compliant/u);
        assert.doesNotMatch(r.stderr, /DEFINED_NETWORK=host/u);
        assert.doesNotMatch(r.stderr, /DEFINED_OFFLINE=1/u);
    });
});

test("a non-tun engine failure keeps output without a network hint", async () => {
    await withFixture(async (fixture) => {
        // Arrange
        await fakeEngine(fixture.bin, {});

        // Act
        const r = await runShim(fixture, ["explain", "shell"], {
            FAKE_RUN_STDERR: "Error: image entrypoint failed",
            FAKE_RUN_EXIT: "1",
        });

        // Assert
        assert.equal(r.status, 1);
        assert.match(r.stderr, /image entrypoint failed/u);
        assert.doesNotMatch(r.stderr, /DEFINED_NETWORK=host/u);
        assert.doesNotMatch(r.stderr, /DEFINED_OFFLINE=1/u);
    });
});

/** Start the shim without waiting, so two runs can overlap. */
function runShimAsync(
    fixture: Fixture,
    args: string[],
    env: Record<string, string> = {},
): Promise<number> {
    return new Promise((resolve, reject) => {
        const child = spawn(SHIM, args, {
            cwd: fixture.repo,
            stdio: "ignore",
            env: {
                ...fixtureGitEnv({ env: nodeEnv.all() }),
                PATH: [fixture.bin, process.env.PATH ?? ""].join(":"),
                ...env,
            },
        });
        child.on("error", reject);
        child.on("close", (code) => resolve(code ?? 1));
    });
}

test("builds a cold image once when concurrent runs race for it", async () => {
    await withFixture(async (fixture) => {
        // Arrange — the tag is absent until a build writes its marker, and the
        // build waits for both shims to inspect, so the overlap is guaranteed
        // rather than timing-dependent.
        await fakeEngine(fixture.bin, {
            FAKE_IMAGE_ABSENT: "1",
            FAKE_BUILD_MARKER: join(fixture.bin, "built"),
            FAKE_BUILD_SLEEP: "0.3",
            FAKE_WAIT_FOR_INSPECTS: "2",
        });

        // Act
        const [first, second] = await Promise.all([
            runShimAsync(fixture, []),
            runShimAsync(fixture, []),
        ]);

        // Assert — one builder; the other waits, re-inspects and reuses it.
        assert.equal(first, 0);
        assert.equal(second, 0);
        const builds = (await readFile(join(fixture.bin, "podman.log"), "utf8"))
            .split("\n")
            .filter((line) => line.startsWith("build "));
        assert.equal(builds.length, 1);
    });
});

test("removes its mount point even when the run fails", async () => {
    await withFixture(async (fixture) => {
        // Arrange
        const deps = join(fixture.repo, "node_modules");
        await fakeEngine(fixture.bin, {
            FAKE_RUN_OBSERVE: deps,
            FAKE_RUN_EXIT: "4",
        });

        // Act
        const r = await runShim(fixture, []);

        // Assert
        assert.equal(r.status, 4);
        await assert.rejects(stat(deps), "cleanup must not depend on the run succeeding");
    });
});

test("warns when an existing deps mount point is not writable", async (t) => {
    if (process.getuid?.() === 0) {
        t.skip("root writes through any mode, so the condition cannot be built");
        return;
    }
    await withFixture(async (fixture) => {
        // Arrange
        const deps = join(fixture.repo, "node_modules");
        await fakeEngine(fixture.bin, {});
        await mkdir(deps);
        await chmod(deps, 0o555);
        try {
            // Act
            const r = await runShim(fixture, []);

            // Assert
            assert.equal(r.status, 0, r.stderr);
            assert.match(r.stderr, /not writable/u);
            assert.match(r.stderr, /node_modules/u);
            // Not ours to remove: the run leaves it exactly as it found it.
            assert.equal((await stat(deps)).isDirectory(), true);
        } finally {
            await chmod(deps, 0o755);
        }
    });
});

test("forwards DEFINED_BASE_REF to the engine when the caller names one", async () => {
    await withFixture(async (fixture) => {
        // Arrange
        await fakeEngine(fixture.bin);

        // Act
        const r = await runShim(fixture, [], { DEFINED_BASE_REF: "abc1234" });

        // Assert
        assert.equal(r.status, 0, r.stderr);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.match(run!, /-e DEFINED_BASE_REF=abc1234( |$)/u);
    });
});

test("forwards no base env when the caller names none", async () => {
    await withFixture(async (fixture) => {
        // Arrange
        await fakeEngine(fixture.bin);

        // Act
        const r = await runShim(fixture, [], { DEFINED_BASE_REF: "" });

        // Assert
        assert.equal(r.status, 0, r.stderr);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.doesNotMatch(run!, /DEFINED_BASE_REF/u);
    });
});

test("forwards DEFINED_CONCURRENCY to the engine when the caller names one", async () => {
    await withFixture(async (fixture) => {
        // Arrange
        await fakeEngine(fixture.bin);

        // Act
        const r = await runShim(fixture, [], { DEFINED_CONCURRENCY: "8" });

        // Assert
        assert.equal(r.status, 0, r.stderr);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.match(run!, /-e DEFINED_CONCURRENCY=8( |$)/u);
    });
});

test("forwards no concurrency env when the caller names none", async () => {
    await withFixture(async (fixture) => {
        // Arrange
        await fakeEngine(fixture.bin);

        // Act
        const r = await runShim(fixture, [], { DEFINED_CONCURRENCY: "" });

        // Assert
        assert.equal(r.status, 0, r.stderr);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.doesNotMatch(run!, /DEFINED_CONCURRENCY/u);
    });
});

test("forwards DOTNET_TEST_RUNNER to the engine when the caller names one", async () => {
    await withFixture(async (fixture) => {
        // Arrange
        await fakeEngine(fixture.bin);

        // Act
        const r = await runShim(fixture, [], {
            DOTNET_TEST_RUNNER: "Microsoft.Testing.Platform",
        });

        // Assert
        assert.equal(r.status, 0, r.stderr);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.match(run!, /-e DOTNET_TEST_RUNNER=Microsoft\.Testing\.Platform( |$)/u);
    });
});

test("forwards no DOTNET_TEST_RUNNER env when the caller names none", async () => {
    await withFixture(async (fixture) => {
        // Arrange
        await fakeEngine(fixture.bin);

        // Act
        const r = await runShim(fixture, [], { DOTNET_TEST_RUNNER: "" });

        // Assert
        assert.equal(r.status, 0, r.stderr);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.doesNotMatch(run!, /DOTNET_TEST_RUNNER/u);
    });
});

test("forwards TOOL_WORKSPACE to the engine when the caller names one", async () => {
    await withFixture(async (fixture) => {
        // Arrange
        await fakeEngine(fixture.bin);

        // Act
        const r = await runShim(fixture, [], {
            TOOL_WORKSPACE: "/repo/tools/app.sln",
        });

        // Assert
        assert.equal(r.status, 0, r.stderr);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.match(run!, /-e TOOL_WORKSPACE=\/repo\/tools\/app\.sln( |$)/u);
    });
});

test("forwards no TOOL_WORKSPACE env when the caller names none", async () => {
    await withFixture(async (fixture) => {
        // Arrange
        await fakeEngine(fixture.bin);

        // Act
        const r = await runShim(fixture, [], { TOOL_WORKSPACE: "" });

        // Assert
        assert.equal(r.status, 0, r.stderr);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.doesNotMatch(run!, /TOOL_WORKSPACE/u);
    });
});

test("forwards the host machine name as DEFINED_HOST for timings identity", async () => {
    await withFixture(async (fixture) => {
        // Arrange
        await fakeEngine(fixture.bin);

        // Act
        const r = await runShim(fixture, [], {
            HOSTNAME: "workstation",
            DEFINED_HOST: "",
        });

        // Assert
        assert.equal(r.status, 0, r.stderr);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.match(run!, /-e DEFINED_HOST=workstation( |$)/u);
    });
});

test("lets DEFINED_HOST override the shell host name", async () => {
    await withFixture(async (fixture) => {
        // Arrange
        await fakeEngine(fixture.bin);

        // Act
        const r = await runShim(fixture, [], {
            HOSTNAME: "workstation",
            DEFINED_HOST: "pinned-host",
        });

        // Assert
        assert.equal(r.status, 0, r.stderr);
        const run = r.log.find((line) => line.startsWith("run --rm"));
        assert.match(run!, /-e DEFINED_HOST=pinned-host( |$)/u);
    });
});
