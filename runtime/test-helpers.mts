// test-helpers.mts — shared scaffolding for the gate's own tests.
//
// Every step test used to carry its own byte-identical fakeRunner, baseCtx and
// temp-dir/cleanup block; SonarQube kept flagging the duplication on the PR
// gate. Single source of truth now: step/config tests import from here.
// Not a lib/ module — it is test-only and must never be imported by gate code.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
    existsSync,
    readdirSync,
    readFileSync,
    realpathSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { fixtureGitEnv, run, type CommandResult } from "../lib/proc.mts";
import { nodeEnv } from "./lib/adapters/env.mts";
import { nodeFs, type FileSystem } from "./lib/adapters/fs.mts";
import type { ProcessHost } from "./lib/adapters/process.mts";
import { cleanupScratch } from "./lib/scratch.mts";

type RunResult = { status: number; stdout?: string; stderr?: string };

/** One recorded runner invocation, including the cwd/env a step supplied. */
export interface RunnerCall {
    /** The spawn binary the step asked for (`sh` for shell composed commands). */
    cmd: string;
    /** Argument vector, `args[1]` being the composed script when cmd is `sh`. */
    args: string[];
    /** Working directory the step supplied; undefined inherits the process. */
    cwd?: string;
    /** Full child environment; undefined inherits the parent's. */
    env?: NodeJS.ProcessEnv;
}

/**
 * Recording fake runner: keeps every full invocation (cmd, args, cwd, env) and
 * maps a command to a canned result. For `sh -c` invocations the key is the
 * shell command (`args[1]`); for a direct binary it is the binary name — so
 * one outcome map drives both install commands and direct tool calls. Shared by
 * the node-family step tests, which all need to assert working directories and
 * PATH.
 */
export function recordingRunner(outcomes: Record<string, RunResult> = {}): {
    runner: typeof import("../lib/proc.mts").run;
    calls: RunnerCall[];
} {
    const calls: RunnerCall[] = [];
    const runner = (async (input: RunnerCall) => {
        calls.push(input);
        const command =
            input.cmd === "sh" ? (input.args[1] ?? "sh") : input.cmd;
        const o = outcomes[command] ?? { status: 0 };
        return {
            status: o.status,
            stdout: o.stdout ?? "",
            stderr: o.stderr ?? "",
            signal: null,
            timedOut: false,
            cancelled: false,
            truncated: false,
        } satisfies CommandResult;
    }) as typeof import("../lib/proc.mts").run;
    return { runner, calls };
}

type StepArgs = {
    ctx: {
        mode: "fix" | "no-fix";
        repoRoot: string;
        scratch?: { dir: string | null };
        repoWritable?: boolean;
    };
    trackedFiles: string[];
    runner: typeof import("../lib/proc.mts").run;
    fs?: FileSystem;
    process?: Pick<ProcessHost, "writeStderrLine">;
};
type StepFn<T> = (args: StepArgs) => Promise<T>;

/** A valid immutable image pin used across the gate's own tests. */
export const TEST_SHA = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";

/**
 * Create a temp dir and register it for auto-cleanup. Coverage/config tests
 * that used to each carry their own tempDirs[]/afterEach block now get it
 * free — one source of truth.
 */
export async function makeTempDir(prefix = "quality-test-"): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
}

const tempDirs: string[] = [];

/** Remove every temp dir registered since the last call. */
export async function cleanupTempDirs(): Promise<void> {
    await Promise.all(
        tempDirs
            .splice(0)
            .map((dir) => rm(dir, { recursive: true, force: true })),
    );
}

/**
 * Write a .defined.json into root and (optionally) a coverage report file at a
 * nested path. Filters remove the boilerplate the coverage tests all shared.
 */
export async function setupCoverageRepo({
    root,
    config,
    reportPath,
    reportContent,
}: {
    root: string;
    config: Record<string, unknown>;
    reportPath?: string;
    reportContent?: string;
}): Promise<void> {
    await writeFile(join(root, ".defined.json"), `${JSON.stringify(config)}\n`);
    if (reportPath !== undefined && reportContent !== undefined) {
        await mkdir(join(root, reportPath.split("/").slice(0, -1).join("/")), {
            recursive: true,
        });
        await writeFile(join(root, reportPath), reportContent);
    }
}

/**
 * Run a coverage step against a temp repo with an injected fake runner,
 * returning the step result, the recorded runner calls and the stderr lines
 * the step reported. Removes the identical invocation tail every coverage
 * test used to repeat.
 */
export async function runCoverageScenario<T>({
    step,
    repoRoot,
    mode = "no-fix",
    trackedFiles,
    runnerOutcomes = {},
    scratchDir,
    repoWritable = false,
    refreshReports = false,
}: {
    step: StepFn<T>;
    repoRoot: string;
    mode?: "fix" | "no-fix";
    trackedFiles: string[];
    runnerOutcomes?: Record<string, RunResult>;
    /** Fix the no-fix working root (e.g. to the repo) instead of a fresh /tmp. */
    scratchDir?: string;
    /** Write-capable invocation: no-fix keeps reports in the repo. */
    repoWritable?: boolean;
    /** Simulate the command rewriting every Cobertura report under cwd. */
    refreshReports?: boolean;
}): Promise<{ result: T; calls: string[][]; notes: string[] }> {
    const base = fakeRunner(runnerOutcomes);
    const calls = base.calls;
    const runner = refreshReports
        ? ((async (
              options: Parameters<typeof base.runner>[0],
              spawnFn?: Parameters<typeof base.runner>[1],
          ) => {
              const result = await base.runner(options, spawnFn);
              if (options.cmd === "sh" && result.status === 0) {
                  refreshCoberturaReports(options.cwd);
              }
              return result;
          }) as typeof base.runner)
        : base.runner;
    const scratch = { dir: scratchDir ?? null };
    const notes: string[] = [];
    const process: Pick<ProcessHost, "writeStderrLine"> = {
        writeStderrLine: ({ line }) => {
            notes.push(line);
        },
    };
    try {
        const result = await step({
            ctx: { mode, repoRoot, scratch, repoWritable },
            trackedFiles,
            runner,
            fs: nodeFs,
            process,
        });
        return { result, calls, notes };
    } finally {
        // Never remove a caller-supplied dir (it is the test's repo, cleaned up
        // by cleanupTempDirs); only a scratch this helper created.
        if (scratchDir === undefined) {
            cleanupScratch(scratch);
        }
    }
}

/** Append a byte to each Cobertura XML under root, faking a fresh rewrite. */
function refreshCoberturaReports(root: string | undefined): void {
    if (root === undefined || !existsSync(root)) {
        return;
    }
    for (const name of readdirSync(root)) {
        const full = join(root, name);
        if (statSync(full).isDirectory()) {
            refreshCoberturaReports(full);
        } else if (name.endsWith(".xml")) {
            writeFileSync(full, `${readFileSync(full, "utf8")} `);
        }
    }
}

/** First declared outcome for the given keys, or a clean pass. */
function outcomeFor(
    outcomes: Record<string, RunResult>,
    keys: string[],
): RunResult {
    for (const key of keys) {
        const o = outcomes[key];
        if (o !== undefined) {
            return o;
        }
    }
    return { status: 0 };
}

function toResult({ status, stdout, stderr }: RunResult): CommandResult {
    return {
        status,
        stdout: stdout ?? "",
        stderr: stderr ?? "",
        signal: null,
        timedOut: false,
        cancelled: false,
        truncated: false,
    };
}

/**
 * Scriptable fake runner: maps command name (or "cmd subcommand") to canned
 * results and records every call as [cmd, ...args] (plus trailing cwd when
 * present). `withCwd` selects the cwd-aware variant used by steps whose
 * commands take a working directory.
 */
export function fakeRunner(
    outcomes: Record<string, RunResult>,
    withCwd = false,
): { runner: typeof import("../lib/proc.mts").run; calls: string[][] } {
    const calls: string[][] = [];
    const runner = (async ({
        cmd,
        args,
        cwd,
    }: {
        cmd: string;
        args: string[];
        cwd?: string;
    }) => {
        calls.push(withCwd ? [cmd, ...args, cwd ?? ""] : [cmd, ...args]);
        const key = withCwd ? `${cmd} ${args[0] ?? ""}`.trim() : cmd;
        return toResult(outcomeFor(outcomes, withCwd ? [key, cmd] : [cmd]));
    }) as typeof import("../lib/proc.mts").run;
    return { runner, calls };
}

/** Default step context: check-only, repo at /repo. */
export const baseCtx = {
    mode: "no-fix" as const,
    repoRoot: "/repo",
};

/** True when a container engine and the gate shim are usable on this host. */
export function hasContainerEngine(): boolean {
    if (process.env.ACT === "true") {
        return false;
    }
    return existsSync("/usr/bin/podman") || existsSync("/usr/bin/docker");
}

/** The local gate shim every container fixture drives. */
export function gateShim(): string {
    return resolve(import.meta.dirname, "comply.sh");
}

/** One diagnostic line from the gate's JSON result. */
export interface GateError {
    /** The step that produced the finding. */
    check: string;
    /** The kind of diagnostic (`finding`, `execution`, …). */
    kind: string;
    /** Repo-relative file, when the diagnostic is locatable. */
    file?: string;
    /** 1-based source line, when known. */
    line?: number;
    /** 1-based source column, when known. */
    column?: number;
    /** The tool's rule id, when the diagnostic came from one. */
    rule?: string;
    /** The human-readable finding. */
    message: string;
}

/** The single JSON result line a gate run prints. */
export interface GateResult {
    /** The overall verdict (`compliant`, `not_compliant`, …). */
    status: string;
    /** Per-step verdicts keyed by step id. */
    results: Record<string, string>;
    /** Diagnostics, present when a step found or failed something. */
    errors?: GateError[];
    /** Advisory notices, present when a check raised one. */
    notices?: Array<{ kind: string; message: string; file?: string }>;
}

/** Parse the last non-empty stdout line as the gate result. */
export function parseGate(stdout: string): GateResult {
    const line = stdout.trim().split("\n").filter(Boolean).at(-1);
    assert.ok(line, "the gate must print a JSON result line");
    return JSON.parse(line!) as GateResult;
}

/** A committed fixture repository, plus the tooling a base-ref test needs. */
export interface GitFixture {
    /** The fixture root (registered for `cleanupTempDirs`). */
    dir: string;
    /** The fixture commit's SHA. */
    commit: string;
    /**
     * Run git in the fixture with identity and signing pinned.
     *
     * @param args Git arguments.
     * @returns Trimmed stdout.
     */
    git(args: string[]): Promise<string>;
}

/**
 * Write a fixture tree into a fresh temp dir and commit it as `main`.
 * Identity and signing are pinned repo-locally: an expired gpg-agent on the
 * host otherwise turns the fixture's commit into a pinentry prompt and a 60s
 * timeout. With `originHead`, a symbolic `refs/remotes/origin/HEAD` is set so
 * the `origin/HEAD` fallback resolves without a remote.
 *
 * @param input The fixture's files and its prefix.
 * @param input.files Repo-relative path → content, written before the commit.
 * @param input.prefix Temp-dir prefix, so fixtures stay identifiable.
 * @param input.originHead Publish `origin/HEAD` → `main` in the fixture.
 * @returns The root, the commit SHA and a pinned git runner.
 */
export async function makeGitFixture({
    files,
    prefix,
    originHead = false,
}: {
    files: Record<string, string>;
    prefix: string;
    originHead?: boolean;
}): Promise<GitFixture> {
    const root = await makeTempDir(prefix);
    for (const [path, content] of Object.entries(files)) {
        const parent = path.split("/").slice(0, -1).join("/");
        if (parent !== "") {
            await mkdir(join(root, parent), { recursive: true });
        }
        await writeFile(join(root, path), content);
    }
    const git = async (args: string[]): Promise<string> => {
        const result = await run({
            cmd: "git",
            args: [
                "-c",
                "user.name=Gate Test",
                "-c",
                "user.email=gate@example.com",
                "-c",
                "commit.gpgsign=false",
                ...args,
            ],
            cwd: root,
            env: fixtureGitEnv({ env: nodeEnv.all() }),
        });
        assert.equal(
            result.status,
            0,
            `git ${args.join(" ")}: ${result.stderr}`,
        );
        return result.stdout.trim();
    };
    await git(["init", "-q", "-b", "main"]);
    await git(["config", "maintenance.auto", "false"]);
    await git(["config", "gc.auto", "0"]);
    await git(["add", "-A"]);
    await git(["commit", "-qm", "fixture"]);
    const commit = await git(["rev-parse", "HEAD"]);
    if (originHead) {
        await git([
            "symbolic-ref",
            "refs/remotes/origin/HEAD",
            "refs/heads/main",
        ]);
    }
    return { dir: root, commit, git };
}

/** The gate image pin key: the first twelve hex of tool-versions.env's hash. */
function toolPin(): string {
    const env = readFileSync(resolve(import.meta.dirname, "tool-versions.env"));
    return createHash("sha256").update(env).digest("hex").slice(0, 12);
}

/**
 * The two named volumes `runtime/comply.sh` mounts for a checkout: the
 * dependency tree and the gate cache, keyed by the image pin and the repo
 * path's hash. A fixture's temp path is the repo the shim sees, so the same
 * derivation removes exactly what that run created.
 *
 * @param dir The checkout's absolute path.
 * @returns The `defined-node` then `defined-cache` volume names.
 */
export function gateVolumeNames(dir: string): [string, string] {
    const repoHash = createHash("sha256")
        .update(realpathSync(dir))
        .digest("hex")
        .slice(0, 12);
    const pin = toolPin();
    return [
        `defined-node-${pin}-${repoHash}`,
        `defined-cache-${pin}-${repoHash}`,
    ];
}

/** The engine the shim would pick (podman, then docker), or undefined. */
function engineCommand(): string | undefined {
    for (const engine of ["podman", "docker"]) {
        for (const dir of (process.env.PATH ?? "").split(":")) {
            if (dir !== "" && existsSync(join(dir, engine))) {
                return join(dir, engine);
            }
        }
    }
    return undefined;
}

/**
 * Remove the gate's per-repo volumes for a fixture checkout. Best effort: a
 * cleanup must never fail the suite, and a missing engine leaves nothing to
 * remove.
 *
 * @param dir The checkout's absolute path.
 * @param engine The engine command; defaults to the shim's own selection.
 */
export function removeGateVolumes(
    dir: string,
    engine: string | undefined = engineCommand(),
): void {
    if (engine === undefined) {
        return;
    }
    spawnSync(engine, ["volume", "rm", "-f", ...gateVolumeNames(dir)], {
        stdio: "ignore",
        // A wedged engine must not hang the fixture's cleanup: the volume is a
        // cache and `defined prune` can still claim it by label.
        timeout: 30_000,
    });
}

/**
 * Remove a fixture checkout and the gate volumes its shim run left behind.
 *
 * @param root The fixture repository path.
 */
export async function removeFixtureRepo(root: string): Promise<void> {
    try {
        removeGateVolumes(root);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
}

/**
 * Write a fixture tree into a fresh temp dir and commit it, returning the root.
 * The prefix keeps each fixture's temp dirs identifiable while they run.
 */
export async function makeGitRepo({
    files,
    prefix,
}: {
    files: Record<string, string>;
    prefix: string;
}): Promise<string> {
    // Fixtures stand in for real checkouts, which have a remote: publishing
    // origin/HEAD gives the gate a base revision to resolve (the fixture
    // commit), so a run without a committed .defined.json is first adoption
    // rather than a blocked run.
    const fixture = await makeGitFixture({ files, prefix, originHead: true });
    return fixture.dir;
}
