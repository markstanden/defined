// steps/dotnet.mts — .NET projects: restore, format, build, test via dotnet CLI.
//
// Tools:    dotnet SDK (restore, format, build, test)
// Config:   .editorconfig and Directory.Build.props, installed when the repo
//           opts into seed; projects may add stricter rules via .defined.json
// Fix:      dotnet format rewrites, then step re-verifies — a fix that
//           leaves diffs can never read as success
// Restore:  always runs first into the container-shadowed NuGet cache
//           (decision #3) — build/test use --no-restore so a failed restore
//           fails here, loudly, before anything builds.
//
// Detection is sync and data-driven: activation = at least one tracked
// *.csproj, *.sln, or *.slnx file, unless `.defined.json` sets
// "dotnet": { "disable": true }. Workspace discovery follows
// dev-tools' pattern: explicit flag/env → single slnx/sln at root → repo root.
// The runner is injected so tests need no host binaries.
//
// Read-only verify (local `defined verify` and CI) cannot write obj/bin into
// the repo, so no-fix mode runs against a scratch copy of the git scope under
// /tmp (lib/scratch.mts, finding #10); the repo mount stays untouched. Fix
// mode runs in the repo as before.

import {
    failed,
    passed,
    skipped,
    type StepResult,
} from "../core/step-result.mts";
import { changedPaths } from "../core/tree-snapshot.mts";
import { ensureScratch, snapshotFiles, type Scratch } from "../lib/scratch.mts";
import { run, type CommandResult } from "../../lib/proc.mts";
import { failureDetail } from "../../lib/proc-result.mts";
import { loadConfig, type DefinedConfig } from "../lib/config.mts";
import { nodeEnv, type Environment } from "../lib/adapters/env.mts";
import { nodeFs, type FileSystem } from "../lib/adapters/fs.mts";
import { join } from "node:path";

export interface DotNetRunContext {
    /** Repair (fix) or authoritative verification (no-fix) — see comply #65. */
    mode: "fix" | "no-fix";
    /** Repo root the checkout was mounted at; scratch copies hang off it. */
    repoRoot: string;
    /** Shared scratch box (no-fix): one copy serves the dotnet + coverage steps. */
    scratch?: Scratch;
    /** Write-capable invocation: no-fix verifies in the repo (comply). */
    repoWritable?: boolean;
}

type Runner = typeof run;

/** Which `dotnet test` CLI mode the workspace opts into. */
export type TestPlatform = "vstest" | "mtp";

/** Where the resolved test platform came from. */
export type TestPlatformSource = "env" | "global.json";

/** The resolved mode and the selector that chose it. */
export interface TestPlatformChoice {
    /** Resolved `dotnet test` CLI mode. */
    platform: TestPlatform;
    /** Selector that won: `DOTNET_TEST_RUNNER` or `global.json`. */
    source: TestPlatformSource;
}

/** The platform a recognised `DOTNET_TEST_RUNNER` value selects, or null. */
function runnerOverride({
    env,
}: {
    env: Pick<Environment, "read">;
}): TestPlatform | null {
    const override = env
        .read({ name: "DOTNET_TEST_RUNNER" })
        ?.trim()
        .toLowerCase();
    if (override === "microsoft.testing.platform") {
        return "mtp";
    }
    if (override === "vstest") {
        return "vstest";
    }
    return null;
}

/** Parse a workspace global.json document, or null when absent/invalid. */
function readGlobalJson({
    fs,
    workspaceRoot,
}: {
    fs: Pick<FileSystem, "existsSync" | "readTextSync">;
    workspaceRoot: string;
}): unknown {
    const path = join(workspaceRoot, "global.json");
    if (!fs.existsSync({ path })) {
        return null;
    }
    try {
        return JSON.parse(fs.readTextSync({ path }));
    } catch {
        return null;
    }
}

/** Root object of a global.json document, or null when not an object. */
function globalJsonRecord({ document }: { document: unknown }): unknown {
    return document !== null && typeof document === "object" ? document : null;
}

/**
 * The major version of the SDK `dotnet` resolves in `workspaceRoot`, where the
 * SDK applies `global.json` itself — pins and `rollForward` included — or null
 * when `dotnet --version` fails or prints no version.
 *
 * @param input The command runner and the directory `dotnet` runs in.
 * @param input.runner Command runner; injectable for tests.
 * @param input.workspaceRoot The directory `dotnet` runs in.
 * @returns The resolved SDK major, or null when it cannot be read.
 */
async function resolvedSdkMajor({
    runner,
    workspaceRoot,
}: {
    runner: Runner;
    workspaceRoot: string;
}): Promise<number | null> {
    const result = await runDotNetCommand(runner, ["--version"], workspaceRoot);
    const match = /^(\d+)\.\d+\.\d+/mu.exec(result.stdout.trim());
    return result.status === 0 && match !== null ? Number(match[1]) : null;
}

/** The platform global.json selects, defaulting to VSTest. */
function globalJsonPlatform({ document }: { document: unknown }): TestPlatform {
    const record = globalJsonRecord({ document }) as {
        test?: unknown;
    } | null;
    const test = record?.test;
    if (test === null || typeof test !== "object") {
        return "vstest";
    }
    return (test as { runner?: unknown }).runner ===
        "Microsoft.Testing.Platform"
        ? "mtp"
        : "vstest";
}

/**
 * Decide which `dotnet test` CLI mode a workspace uses.
 *
 * A recognised `DOTNET_TEST_RUNNER` value (trimmed, case-insensitive; SDK 11
 * semantics) overrides `global.json` only when the SDK that will run reads the
 * variable — .NET 11 or later, as `dotnet --version` reports it in
 * `workspaceRoot`, so a pin's `rollForward` counts exactly as the SDK applies
 * it. A version that cannot be read counts as unpinned. The SDK is asked only
 * when a recognised value makes the answer matter. Otherwise `global.json` in
 * `workspaceRoot` decides; an absent, unparseable or non-MTP document keeps
 * VSTest.
 *
 * @param input the filesystem, environment, command runner and working root to inspect
 * @param input.fs filesystem port; injectable for tests
 * @param input.env environment port; injectable for tests
 * @param input.runner command runner; injectable for tests
 * @param input.workspaceRoot the directory `dotnet` runs in
 * @returns the resolved platform and its selector
 */
export async function resolveTestPlatform({
    fs,
    workspaceRoot,
    env = nodeEnv,
    runner,
}: {
    fs: Pick<FileSystem, "existsSync" | "readTextSync">;
    workspaceRoot: string;
    env?: Pick<Environment, "read">;
    runner: Runner;
}): Promise<TestPlatformChoice> {
    const document = readGlobalJson({ fs, workspaceRoot });
    const override = runnerOverride({ env });
    if (override !== null) {
        const major = await resolvedSdkMajor({ runner, workspaceRoot });
        if (major === null || major >= 11) {
            return { platform: override, source: "env" };
        }
    }
    return {
        platform: globalJsonPlatform({ document }),
        source: "global.json",
    };
}

/** The MTP option naming a workspace file, or null for a directory. */
function mtpTargetOption(workspace: string): "--solution" | "--project" | null {
    if (/\.slnx?$/u.test(workspace)) {
        return "--solution";
    }
    if (workspace.endsWith(".csproj")) {
        return "--project";
    }
    return null;
}

/**
 * Build the `dotnet test` arguments for one workspace.
 *
 * @param input workspace path and resolved test platform
 * @param input.workspace solution or project path
 * @param input.platform CLI mode from {@link resolveTestPlatform}
 * @returns arguments after `dotnet`
 * @throws when MTP mode is asked to run a directory
 */
export function testArgs({
    workspace,
    platform,
}: {
    workspace: string;
    platform: TestPlatform;
}): string[] {
    if (platform === "vstest") {
        return ["test", workspace, "--no-build", "--no-restore"];
    }
    const option = mtpTargetOption(workspace);
    if (option === null) {
        throw new Error(
            `MTP requires a .sln, .slnx or .csproj workspace, got ${workspace}`,
        );
    }
    return ["test", option, workspace, "--no-build", "--no-restore"];
}

/**
 * The .NET-relevant subset of the tracked file list: manifests and solutions.
 * Detection is data-driven (no filesystem) so callers can decide cheaply.
 *
 * @param root0 the parameter object
 * @param root0.files the gate's git-scoped file list, repo-relative
 * @returns the tracked .csproj/.sln/.slnx paths, in order
 */
export function filterDotNetFiles({ files }: { files: string[] }): string[] {
    return files.filter((file) => /\.(csproj|sln|slnx)$/u.test(file));
}

export interface DiscoverWorkspaceInput {
    /** The (scratch or repo) root the workspace resolution is relative to. */
    repoRoot: string;
    /** Explicit workspace path from TOOL_WORKSPACE; wins over every file. */
    workspaceEnv?: string;
    /** Tracked .slnx files at any depth. */
    slnxFiles: string[];
    /** Tracked .sln files at any depth. */
    slnFiles: string[];
    /** Tracked .csproj files at any depth. */
    csprojFiles: string[];
}

/**
 * A bounded name list for an error message: the first five paths, then the
 * number left out, so a repository with dozens of projects still reads.
 */
function boundedList(paths: readonly string[]): string {
    const head = paths.slice(0, 5).join(", ");
    const rest = paths.length - 5;
    return rest > 0 ? `${head} and ${rest} more` : head;
}

/**
 * Discover the .NET workspace to operate on.
 * Priority: explicit env → single .slnx → single .sln → single .csproj →
 * repo root. The csproj resolution matters: the CLI cannot operate on a bare
 * directory that merely *contains* a project, so a lone nested project must be
 * passed by path. Solutions are collected at any depth, not only at the root.
 * Throws on multiple solutions, or multiple projects with no solution, without
 * explicit selection; the message lists the first few paths and a count.
 */
export function discoverWorkspace({
    repoRoot,
    workspaceEnv,
    slnxFiles,
    slnFiles,
    csprojFiles,
}: DiscoverWorkspaceInput): string {
    if (workspaceEnv && workspaceEnv.length > 0) {
        return workspaceEnv;
    }
    if (slnxFiles.length === 1 && slnFiles.length === 0) {
        return `${repoRoot}/${slnxFiles[0]!}`;
    }
    if (slnFiles.length === 1 && slnxFiles.length === 0) {
        return `${repoRoot}/${slnFiles[0]!}`;
    }
    if (slnxFiles.length + slnFiles.length > 1) {
        throw new Error(
            `Multiple solution files found in the repository; use --workspace or TOOL_WORKSPACE: ${boundedList(
                [...slnxFiles, ...slnFiles],
            )}`,
        );
    }
    if (csprojFiles.length === 1) {
        return `${repoRoot}/${csprojFiles[0]!}`;
    }
    if (csprojFiles.length > 1) {
        throw new Error(
            `Multiple .csproj files with no solution; use --workspace or TOOL_WORKSPACE: ${boundedList(
                csprojFiles,
            )}`,
        );
    }
    return repoRoot;
}

function runDotNetCommand(
    runner: Runner,
    args: string[],
    cwd: string,
): Promise<CommandResult> {
    return runner({ cmd: "dotnet", args, cwd });
}

/**
 * `dotnet format` defaults to warning-and-above: without `info`, suggestion
 * diagnostics from `.editorconfig` and the analyzers are neither fixed nor
 * reported. The gate owns both sides — comply fixes what has a fixer, verify
 * flags what remains.
 */
const FORMAT_SEVERITY = ["--severity", "info"] as const;

/**
 * The repair phase: restore (a prerequisite for formatting) then `dotnet
 * format` (the mutation). Verification — `format --verify-no-changes`, build,
 * test — never runs here: the orchestrator's single authoritative no-fix pass
 * owns it (#65). Returns the failed result (with no changed files) or the
 * files the format mutation changed in fix mode.
 */
async function runRestoreAndFormat({
    runner,
    workspace,
    workspaceRoot,
    mode,
    label = "",
    csFiles,
}: {
    runner: Runner;
    workspace: string;
    workspaceRoot: string;
    mode: DotNetRunContext["mode"];
    /** Suffix naming the workspace when several are gated at once. */
    label?: string;
    /** Tracked .cs files whose stat changes are reported after formatting. */
    csFiles: readonly string[];
}): Promise<{ failure: StepResult | null; changed: readonly string[] }> {
    // Restore inside the container into the shadowed NuGet cache; later
    // --no-restore phases assume this succeeded.
    const restore = await runDotNetCommand(
        runner,
        ["restore", workspace],
        workspaceRoot,
    );
    if (restore.status !== 0) {
        return {
            failure: failed({
                notice: `dotnet: restore failed${label}: ${failureDetail({ result: restore })}`,
            }),
            changed: [],
        };
    }
    // Fix mode: format writes. No-fix runs no mutation; verification below does
    // the whole check.
    if (mode === "fix") {
        const before = snapshotFiles({ root: workspaceRoot, files: csFiles });
        const formatWrite = await runDotNetCommand(
            runner,
            ["format", workspace, ...FORMAT_SEVERITY, "--no-restore"],
            workspaceRoot,
        );
        if (formatWrite.status !== 0) {
            return {
                failure: failed({
                    notice: `dotnet: format failed${label}: ${failureDetail({
                        result: formatWrite,
                    })}`,
                }),
                changed: [],
            };
        }
        return {
            failure: null,
            changed: changedPaths({
                before,
                after: snapshotFiles({ root: workspaceRoot, files: csFiles }),
            }),
        };
    }
    return { failure: null, changed: [] };
}

/**
 * The single verification phase: formatting is clean, then build (no restore),
 * then test (no build, no restore). Runs once in the authoritative no-fix pass
 * (#65), never during repair. Returns the failed result, or null when clean.
 */
async function runVerifyPhase({
    runner,
    workspace,
    workspaceRoot,
    platform,
    label = "",
}: {
    runner: Runner;
    workspace: string;
    workspaceRoot: string;
    platform: TestPlatform;
    /** Suffix naming the workspace when several are gated at once. */
    label?: string;
}): Promise<StepResult | null> {
    const formatCheck = await runDotNetCommand(
        runner,
        [
            "format",
            "--verify-no-changes",
            workspace,
            ...FORMAT_SEVERITY,
            "--no-restore",
        ],
        workspaceRoot,
    );
    if (formatCheck.status !== 0) {
        return failed({
            notice: `dotnet: format findings${label}: ${failureDetail({ result: formatCheck })}`,
        });
    }

    const build = await runDotNetCommand(
        runner,
        ["build", workspace, "--no-restore"],
        workspaceRoot,
    );
    if (build.status !== 0) {
        return failed({
            notice: `dotnet: build failed${label}: ${failureDetail({ result: build })}`,
        });
    }

    const test = await runDotNetCommand(
        runner,
        testArgs({ workspace, platform }),
        workspaceRoot,
    );
    if (test.status !== 0) {
        return failed({
            notice: `dotnet: test failed${label}: ${failureDetail({ result: test })}`,
        });
    }
    return null;
}

/**
 * Resolve the workspaces to gate: the declared list when `.defined.json` names
 * one, otherwise the single discovered solution or project.
 *
 * A declared workspace must be part of the git inventory — the scratch copy is
 * materialised from that list, so anything outside it cannot be restored or
 * built. Returns the failure step result rather than throwing: a stale entry is
 * the operator's config error, reported like any other finding.
 */
function resolveWorkspaces({
    configured,
    trackedFiles,
    workspaceRoot,
}: {
    configured: string[];
    trackedFiles: string[];
    workspaceRoot: string;
}): { workspaces: string[] } | { failure: StepResult } {
    const tracked = new Set(trackedFiles);
    const missing = configured.filter((workspace) => !tracked.has(workspace));
    if (missing.length > 0) {
        return {
            failure: failed({
                notice: `dotnet: declared workspace not in the git scope: ${missing.join(", ")}`,
            }),
        };
    }
    return {
        workspaces: configured.map((workspace) =>
            join(workspaceRoot, workspace),
        ),
    };
}

/**
 * Run the repair phase over every workspace: restore, then format. Returns the
 * first failure, naming its workspace when more than one is gated.
 */
async function runSetupPhases({
    runner,
    workspaces,
    workspaceRoot,
    mode,
    csFiles,
}: {
    runner: Runner;
    workspaces: string[];
    workspaceRoot: string;
    mode: DotNetRunContext["mode"];
    csFiles: readonly string[];
}): Promise<{ failure: StepResult | null; changed: string[] }> {
    const named = workspaces.length > 1;
    const changed = new Set<string>();
    for (const workspace of workspaces) {
        const outcome = await runRestoreAndFormat({
            runner,
            workspace,
            workspaceRoot,
            mode,
            label: workspaceLabel({ workspace, workspaceRoot, named }),
            csFiles,
        });
        if (outcome.failure !== null) {
            return { failure: outcome.failure, changed: [...changed] };
        }
        for (const file of outcome.changed) {
            changed.add(file);
        }
    }
    return { failure: null, changed: [...changed] };
}

/** Run the authoritative verification over every workspace. */
async function runVerifyPhases({
    runner,
    workspaces,
    workspaceRoot,
    platform,
}: {
    runner: Runner;
    workspaces: string[];
    workspaceRoot: string;
    platform: TestPlatform;
}): Promise<StepResult | null> {
    const named = workspaces.length > 1;
    for (const workspace of workspaces) {
        const failure = await runVerifyPhase({
            runner,
            workspace,
            workspaceRoot,
            platform,
            label: workspaceLabel({ workspace, workspaceRoot, named }),
        });
        if (failure !== null) {
            return failure;
        }
    }
    return null;
}

/** The workspace's repo-relative path as a notice suffix, when worth naming. */
function workspaceLabel({
    workspace,
    workspaceRoot,
    named,
}: {
    workspace: string;
    workspaceRoot: string;
    named: boolean;
}): string {
    return named ? ` [${workspace.slice(workspaceRoot.length + 1)}]` : "";
}

/** What the pass covered: the discovered projects or the declared workspaces. */
function passSummary({
    configured,
    projectCount,
    workspaceCount,
}: {
    configured: string[] | undefined;
    projectCount: number;
    workspaceCount: number;
}): string {
    return configured === undefined
        ? `${projectCount} project(s)`
        : `${workspaceCount} workspace(s)`;
}

/** Skip reasons that apply before any workspace resolution. */
function dotnetSkip({
    config,
    configured,
    projectCount,
}: {
    config: DefinedConfig;
    configured: string[] | undefined;
    projectCount: number;
}): StepResult | null {
    if (config.dotnet?.disable === true) {
        return skipped({ notice: "dotnet: disabled by .defined.json" });
    }
    if (configured === undefined && projectCount === 0) {
        return skipped({
            notice: "dotnet: no tracked *.csproj/*.sln/*.slnx files",
        });
    }
    return null;
}

/**
 * The writable root the workspace commands run in: the repo for a write-capable
 * invocation, the shared scratch copy for a read-only no-fix pass. Restore,
 * build and test write obj/bin/TestResults, which a read-only /repo mount
 * cannot; the scratch is shared with the coverage step via ctx.scratch
 * (lib/scratch.mts) and materialised from the whole inventory, so a narrowed
 * content scope never starves a build.
 */
function resolveWorkspaceRoot({
    ctx,
    scratchFiles,
}: {
    ctx: DotNetRunContext;
    scratchFiles: string[];
}): string {
    if (ctx.mode !== "no-fix" || ctx.repoWritable === true) {
        return ctx.repoRoot;
    }
    return ensureScratch({
        scratch: ctx.scratch,
        repoRoot: ctx.repoRoot,
        files: scratchFiles,
    });
}

/** The declared workspaces, or the single discovered one. */
function resolveWorkspaceList({
    configured,
    trackedFiles,
    workspaceRoot,
    env,
}: {
    configured: string[] | undefined;
    trackedFiles: string[];
    workspaceRoot: string;
    env: Pick<Environment, "read">;
}): { workspaces: string[] } | { failure: StepResult } {
    if (configured !== undefined) {
        return resolveWorkspaces({ configured, trackedFiles, workspaceRoot });
    }
    return {
        workspaces: [
            discoverWorkspace({
                repoRoot: workspaceRoot,
                workspaceEnv: env.read({ name: "TOOL_WORKSPACE" }),
                slnxFiles: trackedFiles.filter((f) => f.endsWith(".slnx")),
                slnFiles: trackedFiles.filter((f) => f.endsWith(".sln")),
                csprojFiles: trackedFiles.filter((f) => f.endsWith(".csproj")),
            }),
        ],
    };
}

/** The failure for an MTP directory workspace, or null when all are files. */
function unsupportedMtpWorkspace({
    platform,
    source,
    workspaces,
}: {
    platform: TestPlatform;
    source: TestPlatformSource;
    workspaces: string[];
}): StepResult | null {
    if (
        platform === "mtp" &&
        workspaces.some((workspace) => mtpTargetOption(workspace) === null)
    ) {
        const selector =
            source === "env" ? "DOTNET_TEST_RUNNER" : "global.json";
        return failed({
            notice: `dotnet: TOOL_WORKSPACE names a directory and ${selector} selects Microsoft.Testing.Platform — name the .sln, .slnx or .csproj file, or declare dotnet.workspaces`,
        });
    }
    return null;
}

/** Resolve the workspaces and reject an MTP directory workspace before setup. */
function resolveGateWorkspaces({
    configured,
    trackedFiles,
    workspaceRoot,
    env,
    platform,
    platformSource,
}: {
    configured: string[] | undefined;
    trackedFiles: string[];
    workspaceRoot: string;
    env: Pick<Environment, "read">;
    platform: TestPlatform;
    platformSource: TestPlatformSource;
}): { workspaces: string[] } | { failure: StepResult } {
    const resolved = resolveWorkspaceList({
        configured,
        trackedFiles,
        workspaceRoot,
        env,
    });
    if ("failure" in resolved) {
        return resolved;
    }
    const unsupported = unsupportedMtpWorkspace({
        platform,
        source: platformSource,
        workspaces: resolved.workspaces,
    });
    return unsupported === null
        ? { workspaces: resolved.workspaces }
        : { failure: unsupported };
}

/** Changed files listed in the repair notice before the count suffix. */
const MAX_FORMATTED_REPORTED = 5;

/** The repair notice, naming the formatted files capped for one line. */
function repairNotice({
    summary,
    changedFiles,
}: {
    summary: string;
    changedFiles: readonly string[];
}): string {
    const base = `dotnet: restored and formatted (${summary})`;
    if (changedFiles.length === 0) {
        return base;
    }
    const shown = changedFiles.slice(0, MAX_FORMATTED_REPORTED);
    const more = changedFiles.length - shown.length;
    const suffix = more > 0 ? ` (+${more} more)` : "";
    return `${base}; formatted: ${shown.join(", ")}${suffix}`;
}

/** Finish the step after setup: report repair, or run verify and report. */
async function finishDotNetStep({
    runner,
    workspaces,
    workspaceRoot,
    platform,
    mode,
    summary,
    changedFiles,
}: {
    runner: Runner;
    workspaces: string[];
    workspaceRoot: string;
    platform: TestPlatform;
    mode: DotNetRunContext["mode"];
    summary: string;
    changedFiles: readonly string[];
}): Promise<StepResult> {
    if (mode === "fix") {
        return passed({
            notice: repairNotice({ summary, changedFiles }),
        });
    }
    const verifyFailure = await runVerifyPhases({
        runner,
        workspaces,
        workspaceRoot,
        platform,
    });
    if (verifyFailure !== null) {
        return verifyFailure;
    }
    return passed({
        notice: `dotnet: format/build/test clean (${summary})`,
    });
}

/**
 * Run the .NET step over the discovered or declared workspaces. Repair (fix)
 * mode runs only restore + format; no-fix mode is the single authoritative
 * verification (format check, build, test) (#65). Returns skip when no .NET
 * files tracked; fail naming the failing phase and, when several workspaces are
 * gated, the workspace that failed.
 */
export async function runDotNetStep({
    ctx,
    trackedFiles,
    scratchFiles = trackedFiles,
    runner = run,
    env = nodeEnv,
    fs = nodeFs,
}: {
    ctx: DotNetRunContext;
    trackedFiles: string[];
    /** The whole git inventory the scratch copy is materialised from. */
    scratchFiles?: string[];
    runner?: Runner;
    env?: Pick<Environment, "read">;
    fs?: Pick<FileSystem, "existsSync" | "readTextSync">;
}): Promise<StepResult> {
    const config = await loadConfig({ repoRoot: ctx.repoRoot });
    const configured = config.dotnet?.workspaces;
    const dotnetFiles = filterDotNetFiles({ files: trackedFiles });
    const skip = dotnetSkip({
        config,
        configured,
        projectCount: dotnetFiles.length,
    });
    if (skip !== null) {
        return skip;
    }

    const workspaceRoot = resolveWorkspaceRoot({ ctx, scratchFiles });
    const { platform, source } = await resolveTestPlatform({
        fs,
        workspaceRoot,
        env,
        runner,
    });
    const resolved = resolveGateWorkspaces({
        configured,
        trackedFiles,
        workspaceRoot,
        env,
        platform,
        platformSource: source,
    });
    if ("failure" in resolved) {
        return resolved.failure;
    }
    const { workspaces } = resolved;
    const summary = passSummary({
        configured,
        projectCount: dotnetFiles.length,
        workspaceCount: workspaces.length,
    });

    const setup = await runSetupPhases({
        runner,
        workspaces,
        workspaceRoot,
        mode: ctx.mode,
        csFiles: trackedFiles.filter((file) => file.endsWith(".cs")),
    });
    if (setup.failure !== null) {
        return setup.failure;
    }
    return finishDotNetStep({
        runner,
        workspaces,
        workspaceRoot,
        platform,
        mode: ctx.mode,
        summary,
        changedFiles: setup.changed,
    });
}
