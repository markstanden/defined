#!/usr/bin/env node
// comply.mts — quality gate orchestrator (two-verb contract, decision #23).
//
// Public surface:
//   defined comply [--min|--full] [--timings]   bootstrap → repair (fix) pass
//                                   → fresh verify (no-fix) pass → JSON result.
//   defined verify [--min|--full] [--timings]   opted-in artefact check (never
//                                   writes) → complete no-fix pass → JSON result.
//   defined scan [--min|--full] [--timings]     static tier only: the checks
//                                   needing only file bytes and image tools;
//                                   read-only, never adopts, dynamic steps
//                                   report skip under one selection notice.
// `comply` holds a per-checkout lock for the whole flow, so a second invocation
// on the same checkout reports `busy` instead of racing the same files (#75);
// read-only `verify` and `scan` take no lock.
//
// Exit is 0 only when the canonical result is `compliant`, 1 otherwise; the
// exit code derives from the result, never from the rendered text. Output is a
// single JSON line (core/report.mts): `--min` (default) carries `status` and
// `errors` whenever any occurred; `--full` adds the per-check `results`.
// `--timings` is orthogonal: tested SHA and host identity metadata, cache
// metrics and monotonic phase/step durations on stderr (#71), never touching
// stdout.
//
// Named comply.mts because it owns the `comply` verb — the always-use loop;
// `verify` shares the orchestrator. Steps are named in fixed order (naming →
// node-deps → node → eslint → purity → architecture → node-checks → typecheck
// → node-coverage → dotnet → dotnet-coverage → shell → smoke → yaml → workflow
// → tofu). Repair runs strictly sequentially; verification runs with bounded
// concurrency over the declared dependency edges and shared-resource locks
// (#70) — results stay deterministic in step order, and a signal cancels
// pending and running work.

import { createRunContext, type RunContext, type ScanPath, type StepMode } from "./lib/ctx.mts";
import { parseCommand, type ParsedCommand, type ResultVerb } from "./core/argv.mts";
import { nodeClock } from "./lib/adapters/clock.mts";
import { nodeEnv, type Environment } from "./lib/adapters/env.mts";
import { nodeProcess, type ProcessHost } from "./lib/adapters/process.mts";
import { trackedFiles, absoluteGitDir } from "../lib/git.mts";
import { run } from "../lib/proc.mts";
import { resolveCacheDir } from "./lib/cache.mts";
import { checkSetup, driftedEslintSeedFiles, runSetup } from "./setup.mts";
import {
    buildResult,
    mergeRepairErrors,
    renderBusyResult,
    renderResult,
    BOOTSTRAP_CHECK,
    type GateResult,
    type Presentation,
    type ReportedStep,
} from "./core/report.mts";
import { runDotNetStep } from "./steps/dotnet.mts";
import { runDotNetCoverageStep } from "./steps/dotnet-coverage.mts";
import { runEslintStep } from "./steps/eslint.mts";
import { runNamingStep } from "./steps/naming.mts";
import { runNodeChecksStep } from "./steps/node-checks.mts";
import { runTypecheckStep } from "./steps/typecheck.mts";
import { runNodeDepsStep } from "./steps/node-deps.mts";
import { runNodeStep } from "./steps/node.mts";
import { runNodeCoverageStep } from "./steps/node-coverage.mts";
import { runArchitectureStep } from "./steps/architecture.mts";
import { runPurityStep } from "./steps/purity.mts";
import { runShellStep } from "./steps/shell.mts";
import { runTestHygieneStep } from "./steps/test-hygiene.mts";
import { runTofuStep } from "./steps/tofu.mts";
import { runWorkflowStep } from "./steps/workflow.mts";
import { runYamlStep } from "./steps/yaml.mts";
import {
    blocked,
    errored,
    failed,
    passed,
    skipped,
    type StepResult,
    type StepStatus,
} from "./core/step-result.mts";
import { cleanupScratch, scratchGitRunner, type Scratch } from "./lib/scratch.mts";
import { loadConfig, type NodeFormatter } from "./lib/config.mts";
import { openRatchet, type RatchetSession } from "./lib/ratchet-run.mts";
import { resolveScope } from "./core/scope.mts";
import { configDrift, type DriftNotice } from "./core/ownership-drift.mts";
import { acquireLock, type LockHandle } from "./lib/lock.mts";
import {
    createFormatterTally,
    createTimings,
    formatterId,
    measure,
    now,
    RESOLVED_FORMATTERS,
    type FormatterTally,
    type ResolvedFormatters,
    type Timings,
    type TimingIdentity,
} from "./lib/timings.mts";
import { resolveCommit, runGit } from "./core/base-tree-git.mts";
import { saveRunRecord } from "./lib/run-record.mts";
import { explainTopic } from "./lib/explain.mts";
import { isKnownTopic } from "./lib/explain-topics.mts";
import { reflectReport } from "./lib/reflect-wiring.mts";
import { gateOwnedTargets } from "./core/seeded-files.mts";
import { auditReport, type AuditOutcome, type AuditRequest } from "./lib/audit-wiring.mts";
import type { AuditMode } from "./core/audit.mts";
import { renderExplanation } from "./core/explain-render.mts";

/** Child-process runner a pass injects into its steps (lib/proc.mts). */
type Runner = typeof run;

/** Default number of steps allowed to run at once (#70). */
export const DEFAULT_CONCURRENCY = 4;

/** Env overlay for the concurrency bound; invalid values fall back to default. */
const CONCURRENCY_ENV = "DEFINED_CONCURRENCY";

/** Env variable the launcher sets to the host machine name for timings identity. */
const HOST_ENV = "DEFINED_HOST";

/** Honest fallback when identity metadata cannot be resolved. */
const UNKNOWN_IDENTITY = "unknown";

/** Node formatter used when `.defined.json` omits or cannot supply one. */
const DEFAULT_NODE_FORMATTER: NodeFormatter = "prettier";

/**
 * Shared mutable resources for arbitrary consumer commands (#70), split by
 * ecosystem so an independent ecosystem's steps can overlap: the node family
 * writes node_modules/build/coverage outputs, the dotnet family obj/bin/coverage
 * outputs, and tofu its own state. Steps inside one ecosystem share a resource
 * and stay serialised. The `naming` rules command is arbitrary, so it reserves
 * every ecosystem resource and keeps the old exclusive behaviour. Steps whose
 * writes are bounded and disjoint (node-deps installs node_modules;
 * node/eslint/shell/yaml/workflow read only) take no resource and overlap
 * freely.
 */
export const CONSUMER_COMMAND_RESOURCES = {
    node: "consumer-command:node",
    dotnet: "consumer-command:dotnet",
    tofu: "consumer-command:tofu",
} as const;

/** Every consumer-command ecosystem resource, as held by the arbitrary naming command. */
export const ALL_CONSUMER_COMMAND_RESOURCES = [
    CONSUMER_COMMAND_RESOURCES.node,
    CONSUMER_COMMAND_RESOURCES.dotnet,
    CONSUMER_COMMAND_RESOURCES.tofu,
] as const;

interface StepInput {
    mode: StepMode;
    repoRoot: string;
    /** Git-tracked files relative to repoRoot (lib/git.mts). */
    files: string[];
    /**
     * The files a content check may report on: the git inventory narrowed by
     * `.defined.json` `scope.include`, or, on a `scan --files` run, by the
     * resolved selection — named files plus the git-scope files beneath named
     * directories — replacing the configured scope for that run.
     * Everything that must see the whole tree (the scratch copy, config and
     * ignore discovery) uses `files` instead.
     */
    checkFiles: string[];
    /**
     * `scan --files` only: the named files, already validated against the git
     * inventory. Scoped steps receive them through `checkFiles`; the purity
     * step also reads this list to lint exactly the named files.
     */
    reviewFiles?: readonly string[];
    /** Shared scratch box: the write-capable steps (node/dotnet families, tofu) work in /tmp for no-fix (findings #10, #20; issue #43). */
    scratch?: Scratch;
    /**
     * True for a write-capable invocation (`comply`): a no-fix step that
     * produces a report the consumer keeps (coverage, for SonarQube/CI) works
     * in the repo rather than a scratch that is discarded. Read-only `verify`
     * leaves it false, so the repo mount is never written.
     */
    repoWritable?: boolean;
    /**
     * Child-process runner the pass injects — the cancellation-aware seam
     * (#70). Omitted for direct calls in tests, where a step's own
     * `runner = run` default applies.
     */
    runner?: Runner;
    /**
     * Content-cache root (#68); caching is a no-fix-only optimisation, so this
     * is only threaded into the verification pass. Steps ignore it when absent.
     */
    cacheDir?: string;
    /**
     * Opt-in metric sink (the `--timings` stderr channel). Steps report cache
     * hit/miss counts here; undefined keeps them silent.
     */
    notify?: (line: string) => void;
    /**
     * Read-only verify: the seeded eslintConfig files that differ from the gate
     * copy, so the ESLint step previews with the baked house config.
     */
    eslintSeedDriftFiles?: readonly string[];
    /** True for `scan`: run the static tier and skip every dynamic step. */
    staticTier?: boolean;
    /** Resolved node formatter from `.defined.json`; omitted means prettier. */
    formatter?: NodeFormatter;
    /** Opted-in gate-owned target paths; omitted means none. */
    gateOwnedFiles?: readonly string[];
}

/** Static steps run under `scan`; dynamic steps are skipped there. */
export type StepTier = "static" | "dynamic";

interface Step {
    id: string;
    /** Static steps run under `scan`; dynamic steps are skipped there. */
    tier?: StepTier;
    run: (input: StepInput) => Promise<StepResult>;
    /**
     * Prerequisite step ids. A prerequisite that did not pass (or was skipped
     * cleanly) blocks this step rather than letting it run on half-restored
     * state (#70).
     */
    needs?: readonly string[];
    /**
     * Named mutable resources, as mutual-exclusion keys. Two steps sharing one
     * never run concurrently; a resource is not a dependency edge (see `needs`).
     */
    uses?: readonly string[];
    /**
     * True when the step judges consumer content, so a content selection —
     * `.defined.json` `scope.include`, or a `scan --files` selection — narrows
     * the files it is handed (`StepInput.checkFiles`). Declared beside the
     * wiring that consumes `checkFiles`; `SCOPED_STEP_IDS` is derived from
     * these flags, so the two cannot drift apart.
     */
    scoped?: true;
}

/**
 * Prove end-to-end container execution by probing git's version. Uses a
 * fixed absolute path (/usr/bin/git — the image installs git via apt on
 * Debian slim), so no PATH lookup is involved and the probe is deterministic.
 * Verification-only: repair skips it (#65).
 */
export async function runSmoke({ mode, runner = run }: StepInput): Promise<StepResult> {
    if (mode === "fix") {
        return skipped({ notice: "smoke: deferred to verification" });
    }
    const probe = await runner({ cmd: "/usr/bin/git", args: ["--version"] });
    if (probe.status !== 0) {
        return failed({ notice: "git not available in container" });
    }
    return passed({ notice: `container exec ok (${probe.stdout.trim()})` });
}

const STEPS: readonly (Step & { tier: StepTier })[] = [
    {
        id: "naming",
        tier: "static",
        // Consumer naming rules are arbitrary: hold every ecosystem resource so
        // the custom command never overlaps any consumer command.
        uses: ALL_CONSUMER_COMMAND_RESOURCES,
        run: ({ mode, repoRoot, files, scratch, runner, staticTier }) =>
            runNamingStep({
                ctx: { mode, repoRoot, scratch, staticTier },
                trackedFiles: files,
                runner,
            }),
    },
    {
        // The install contract is to materialise node_modules — a path no other
        // step writes — and the node family waits on it (`needs`), so it takes
        // no shared resource and may overlap the dotnet family (#70). Restoring
        // dependencies is machinery, not a finding: it sees the whole inventory
        // whatever `scope.include` says (a config-declared plugin must resolve).
        id: "node-deps",
        tier: "static",
        run: ({ mode, repoRoot, files, scratch, runner, staticTier, repoWritable }) =>
            runNodeDepsStep({
                ctx: { mode, repoRoot, scratch, staticTier, repoWritable },
                trackedFiles: files,
                runner,
            }),
    },
    {
        id: "node",
        tier: "static",
        needs: ["node-deps"],
        scoped: true,
        run: ({
            mode,
            repoRoot,
            files,
            checkFiles,
            scratch,
            runner,
            cacheDir,
            notify,
            repoWritable,
            formatter,
            gateOwnedFiles,
        }) =>
            runNodeStep({
                ctx: {
                    mode,
                    repoRoot,
                    scratch,
                    cacheDir,
                    notify,
                    repoWritable,
                    ...(formatter === undefined ? {} : { formatter }),
                    ...(gateOwnedFiles === undefined ? {} : { gateOwnedFiles }),
                },
                trackedFiles: checkFiles,
                scratchFiles: files,
                runner,
            }),
    },
    {
        id: "eslint",
        tier: "static",
        needs: ["node-deps"],
        scoped: true,
        run: ({
            mode,
            repoRoot,
            files,
            checkFiles,
            scratch,
            runner,
            cacheDir,
            notify,
            eslintSeedDriftFiles,
            repoWritable,
        }) =>
            runEslintStep({
                ctx: {
                    mode,
                    repoRoot,
                    scratch,
                    cacheDir,
                    notify,
                    eslintSeedDriftFiles,
                    repoWritable,
                },
                trackedFiles: checkFiles,
                scratchFiles: files,
                runner,
            }),
    },
    {
        // Read-only and image-owned: no dependency on node-deps, no consumer
        // ESLint config, no cache. Fix mode skips it (a policy check is not a
        // repair), so comply's verification pass is the only judge.
        id: "purity",
        tier: "static",
        scoped: true,
        run: ({ mode, repoRoot, files, checkFiles, reviewFiles, runner, cacheDir, notify }) =>
            runPurityStep({
                ctx: { mode, repoRoot, cacheDir, notify },
                trackedFiles: checkFiles,
                scratchFiles: files,
                ...reviewFilesInput(reviewFiles),
                runner,
            }),
    },
    {
        // Read-only and image-owned: the TypeScript parser travels with the
        // image, so no dependency on node-deps, no consumer config and no
        // cache. Default-on: there is no `.defined.json` key to opt in, only
        // `scope.include` or a `scan --files` selection to narrow it. Fix mode
        // skips it, so comply's verification pass is the only judge.
        id: "architecture",
        tier: "static",
        scoped: true,
        run: ({ mode, repoRoot, files, checkFiles }) =>
            runArchitectureStep({
                ctx: { mode, repoRoot },
                trackedFiles: checkFiles,
                inventoryFiles: files,
            }),
    },
    {
        // Read-only and image-owned: the rules travel with the image, so no
        // dependency on node-deps, no consumer config and no cache. Fix mode
        // skips it (there is nothing to repair), so comply's verification pass
        // is the only judge.
        id: "test-hygiene",
        tier: "static",
        scoped: true,
        run: ({ mode, repoRoot, files, checkFiles }) =>
            runTestHygieneStep({
                ctx: { mode, repoRoot },
                trackedFiles: checkFiles,
                inventoryFiles: files,
            }),
    },
    {
        id: "node-checks",
        tier: "dynamic",
        needs: ["node-deps"],
        uses: [CONSUMER_COMMAND_RESOURCES.node],
        run: ({ mode, repoRoot, files, scratch, runner, repoWritable }) =>
            runNodeChecksStep({
                ctx: { mode, repoRoot, scratch, repoWritable },
                trackedFiles: files,
                runner,
            }),
    },
    {
        // Read-only for the repo: --noEmit and no incremental build info, and
        // the step runs in the no-fix scratch root (a composite project's
        // tsbuildinfo lands there, never in the checkout), so it needs no
        // shared resource. It waits on node-deps because the restored
        // dependencies supply the types the program resolves.
        id: "typecheck",
        tier: "dynamic",
        needs: ["node-deps"],
        run: ({ mode, repoRoot, files, scratch, runner, repoWritable }) =>
            runTypecheckStep({
                ctx: { mode, repoRoot, scratch, repoWritable },
                trackedFiles: files,
                runner,
            }),
    },
    {
        id: "node-coverage",
        tier: "dynamic",
        needs: ["node-deps"],
        uses: [CONSUMER_COMMAND_RESOURCES.node],
        run: ({ mode, repoRoot, files, scratch, runner, repoWritable }) =>
            runNodeCoverageStep({
                ctx: { mode, repoRoot, scratch, repoWritable },
                trackedFiles: files,
                runner,
            }),
    },
    {
        id: "dotnet",
        tier: "dynamic",
        uses: [CONSUMER_COMMAND_RESOURCES.dotnet],
        run: ({ mode, repoRoot, files, scratch, runner, repoWritable }) =>
            runDotNetStep({
                ctx: { mode, repoRoot, scratch, repoWritable },
                trackedFiles: files,
                runner,
            }),
    },
    {
        id: "dotnet-coverage",
        tier: "dynamic",
        needs: ["dotnet"],
        uses: [CONSUMER_COMMAND_RESOURCES.dotnet],
        run: ({ mode, repoRoot, files, scratch, runner, repoWritable }) =>
            runDotNetCoverageStep({
                ctx: { mode, repoRoot, scratch, repoWritable },
                trackedFiles: files,
                runner,
            }),
    },
    {
        id: "shell",
        tier: "static",
        scoped: true,
        run: ({ mode, checkFiles, runner }) =>
            runShellStep({
                ctx: { mode, concurrency: resolveConcurrency() },
                trackedFiles: checkFiles,
                runner,
            }),
    },
    { id: "smoke", tier: "static", run: runSmoke },
    {
        id: "yaml",
        tier: "static",
        scoped: true,
        run: ({ mode, checkFiles, runner }) =>
            runYamlStep({
                ctx: { mode },
                trackedFiles: checkFiles,
                runner,
            }),
    },
    {
        id: "workflow",
        tier: "static",
        run: ({ mode, repoRoot, files, runner }) =>
            runWorkflowStep({
                ctx: { mode, repoRoot },
                trackedFiles: files,
                runner,
            }),
    },
    {
        id: "tofu",
        tier: "static",
        uses: [CONSUMER_COMMAND_RESOURCES.tofu],
        scoped: true,
        run: ({
            mode,
            repoRoot,
            files,
            checkFiles,
            scratch,
            runner,
            staticTier,
            repoWritable,
            cacheDir,
        }) =>
            runTofuStep({
                ctx: {
                    mode,
                    repoRoot,
                    scratch,
                    staticTier,
                    repoWritable,
                    cacheDir,
                },
                trackedFiles: checkFiles,
                scratchFiles: files,
                runner,
            }),
    },
];

/** The run plan's shape: ids, prerequisites and resources, in plan order. */
export interface StepPlanEntry {
    /** The step id, as it appears in the run plan and its results. */
    readonly id: string;
    /** Step ids that must pass or skip before this step can run. */
    readonly needs: readonly string[];
    /** Shared resources this step holds while running. */
    readonly uses: readonly string[];
    /** Whether `.defined.json` scope narrows this step's content. */
    readonly scoped: boolean;
    /** Whether `scan` runs the step (`static`) or skips it (`dynamic`). */
    readonly tier: StepTier;
}

/** The declared plan metadata a successor or a test can assert without running. */
export const STEP_PLAN: readonly StepPlanEntry[] = STEPS.map((step) => ({
    id: step.id,
    needs: step.needs ?? [],
    uses: step.uses ?? [],
    scoped: step.scoped === true,
    tier: step.tier,
}));

/** The run-plan step ids, in order (the guide for `defined explain` coverage). */
export const STEP_IDS: readonly string[] = STEPS.map((step) => step.id);

/** The step ids `scan` runs: the static tier, in plan order. */
export const STATIC_STEP_IDS: readonly string[] = STEPS.filter(
    (step) => step.tier === "static",
).map((step) => step.id);

/** The step ids `scan` skips: dynamic work that needs installed or built state. */
export const DYNAMIC_STEP_IDS: readonly string[] = STEPS.filter(
    (step) => step.tier === "dynamic",
).map((step) => step.id);

/**
 * Steps whose findings `.defined.json` `scope.include` narrows, taken from the
 * `scoped` flag on the run plan so the set and the wiring cannot disagree.
 * Everything else is gate machinery (bootstrap, the managed workflow, the
 * naming grammar, the smoke probe, dependency restore) or an explicitly
 * declared consumer command, and keeps the whole git scope: a scope must never
 * blind a check that judges the gate's own work.
 */
export const SCOPED_STEP_IDS: ReadonlySet<string> = new Set(
    STEPS.filter((step) => step.scoped === true).map((step) => step.id),
);

/**
 * Steps that judge the repository but cannot honour a named-file list, so a
 * `scan --files` run leaves them whole and discloses that in a notice. This is
 * a declared list, not a derivation: a new step must be classified here, in
 * `SCOPED_STEP_IDS` or as machinery, so the notice cannot silently misdescribe
 * what the run judged (a unit test enforces the partition).
 */
export const WHOLE_REPO_STEP_IDS: readonly string[] = [
    "dotnet",
    "dotnet-coverage",
    "naming",
    "node-checks",
    "node-coverage",
    "typecheck",
    "workflow",
];

/**
 * Intersect a named-file selection with the git inventory, in inventory order
 * and without duplicates.
 */
function intersectInventory({
    files,
    selection,
}: {
    files: string[];
    selection: readonly string[];
}): string[] {
    const named = new Set(selection);
    return files.filter((file) => named.has(file));
}

function directorySelection({ files, path }: { files: string[]; path: string }): string[] {
    const prefix = path === "." ? "" : `${path}/`;
    const matches = files.filter((file) => file.startsWith(prefix));
    if (matches.length === 0) {
        throw new Error(`--files: directory matches no file in the git scope: ${path}`);
    }
    return matches;
}

/**
 * Validate a `scan --files` selection against the git inventory and return the
 * narrowed list. A named file must be in the inventory; a named directory
 * expands to every inventory file beneath it, recursively (tracked and
 * untracked-but-not-ignored). A path outside the inventory (ignored, or
 * generated after the inventory was taken) and a directory matching no file
 * are usage errors: dropping either would narrow the run behind the operator's
 * back, and adding it would widen it.
 */
export function selectReviewFiles({
    files,
    selection,
}: {
    files: string[];
    selection: readonly ScanPath[];
}): string[] {
    const inventory = new Set(files);
    const selected = new Set<string>();
    for (const entry of selection) {
        if (entry.directory) {
            for (const file of directorySelection({
                files,
                path: entry.path,
            })) {
                selected.add(file);
            }
            continue;
        }
        if (!inventory.has(entry.path)) {
            throw new Error(`--files: not in the git scope: ${entry.path}`);
        }
        selected.add(entry.path);
    }
    return files.filter((file) => selected.has(file));
}

/**
 * The pass-level failure for a content selection that gates nothing: the
 * `--files` selection when one is active (it replaces the configured scope),
 * otherwise `scope.include`. `null` when an active selection matched at least
 * one file, and when neither a selection nor a scope is declared.
 */
function emptySelectionFailure({
    scope,
    scopeFiles,
    narrowed,
    selectionSize,
}: {
    scope?: string[];
    scopeFiles: string[];
    narrowed?: string[];
    selectionSize: number;
}): string | null {
    if (narrowed !== undefined) {
        return narrowed.length === 0
            ? `files: --files selection matches no file in the git scope (${selectionSize} path(s))`
            : null;
    }
    return scope !== undefined && scopeFiles.length === 0
        ? `scope: scope.include matches no file in the git scope (${scope.length} selector(s))`
        : null;
}

/**
 * Resolve the files this pass may report on and, when the selection gates
 * nothing, the failure every scoped step must carry. A `--files` selection
 * replaces the configured content scope for the run; without one,
 * `scope.include` narrows the inventory as declared.
 */
function resolveContentSelection({
    files,
    scope,
    reviewFiles,
}: {
    files: string[];
    scope?: string[];
    reviewFiles?: readonly string[];
}): { checkFiles: string[]; failure: string | null } {
    const scoped = resolveScope({ files, include: scope });
    const narrowed =
        reviewFiles === undefined
            ? undefined
            : intersectInventory({ files, selection: reviewFiles });
    const failure = emptySelectionFailure({
        scope,
        scopeFiles: scoped,
        narrowed,
        selectionSize: reviewFiles?.length ?? 0,
    });
    if (failure !== null) {
        return { checkFiles: files, failure };
    }
    return { checkFiles: narrowed ?? scoped, failure: null };
}

/** Whole-repository steps that still run in the static tier. */
const STATIC_WHOLE_REPO_STEP_IDS = WHOLE_REPO_STEP_IDS.filter((id) => STATIC_STEP_IDS.includes(id));

/** Dynamic phases inside otherwise-static steps that `scan` leaves out. */
const STATIC_TIER_SKIPPED_PHASES = ["naming.command", "tofu init/validate"] as const;

/**
 * The `scan` disclosure: which dynamic steps the static tier skipped, and on
 * a `--files` run which content steps honoured the named files and which
 * steps still judge the whole repository. One `selection` notice names every
 * omission and tells the caller to run `comply` for the full verdict; the
 * exit code keeps its whole-repository meaning.
 */
export function scanSelectionNotice({
    files,
}: {
    files?: readonly string[];
} = {}): DriftNotice {
    const prefix =
        files === undefined
            ? "scan: static tier — "
            : `scan --files: narrowed ${[...SCOPED_STEP_IDS].join(", ")} to ${files.length} file(s); repo-wide checks: ${STATIC_WHOLE_REPO_STEP_IDS.join(", ")}; `;
    return {
        kind: "selection",
        message: `${prefix}skipped dynamic steps: ${[...DYNAMIC_STEP_IDS, ...STATIC_TIER_SKIPPED_PHASES].join(", ")}; scan never repairs — run comply for the full verdict (coverage floors, typecheck and test execution need comply)`,
    };
}

/**
 * Resolve the concurrency bound: an explicit override wins, then the
 * `DEFINED_CONCURRENCY` env overlay, then DEFAULT_CONCURRENCY. Anything that is
 * not a positive integer is ignored, so a bad value cannot wedge a run.
 */
export function resolveConcurrency({
    override,
    env = nodeEnv,
}: {
    override?: number;
    env?: Pick<Environment, "read">;
} = {}): number {
    if (override !== undefined) {
        return Math.max(1, Math.floor(override));
    }
    const raw = env.read({ name: CONCURRENCY_ENV });
    if (raw === undefined) {
        return DEFAULT_CONCURRENCY;
    }
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_CONCURRENCY;
}

/**
 * The runner a pass injects: every child inherits the pass's AbortSignal, so a
 * cancellation kills running work as well as stopping pending steps (#70). The
 * `runner` seam keeps this testable without spawning a process.
 */
export function cancellableRunner({
    runner = run,
    signal,
}: {
    runner?: Runner;
    signal?: AbortSignal;
} = {}): Runner {
    if (signal === undefined) {
        return runner;
    }
    return (options, spawnFn) => runner({ ...options, signal }, spawnFn);
}

/**
 * Wrap a pass runner so recognised formatter processes are timed into the
 * pass tally; every other command reaches the inner runner untouched.
 *
 * @param input The runner to wrap and the pass's formatter tally.
 * @param input.runner The underlying runner.
 * @param input.tally The pass's formatter timing tally.
 * @returns A runner that times matched formatter commands.
 */
function formatterTimingRunner({
    runner,
    tally,
}: {
    runner: Runner;
    tally: FormatterTally;
}): Runner {
    return async (options, spawnFn) => {
        const id = formatterId({ cmd: options.cmd, args: options.args });
        if (id === undefined) {
            return runner(options, spawnFn);
        }
        return tally.time({ id, fn: () => runner(options, spawnFn) });
    };
}

/**
 * Build the runner a pass injects and its formatter-timing flush. With no
 * timings sink the base runner is returned unwrapped and the flush is a no-op.
 *
 * @param input The base runner, cancellation signal, timings sink and pass mode.
 * @param input.runner Optional injected runner for tests.
 * @param input.signal Cancellation signal for the default runner.
 * @param input.timings Opt-in timings sink; omitted disables formatter timing.
 * @param input.mode Pass mode the formatter labels report under.
 * @returns The instrumented runner and a flush that emits formatter timings.
 */
function passRunnerFor({
    runner,
    signal,
    timings,
    mode,
}: {
    runner?: Runner;
    signal?: AbortSignal;
    timings?: Timings;
    mode: StepMode;
}): { runner: Runner; flush: () => void } {
    const base = runner ?? cancellableRunner({ signal });
    if (timings === undefined) {
        return { runner: base, flush: () => undefined };
    }
    const tally = createFormatterTally({ clock: nodeClock });
    return {
        runner: formatterTimingRunner({ runner: base, tally }),
        flush: () => tally.flush({ timings, mode }),
    };
}

/** True for a status that lets dependents proceed (a pass or a clean skip). */
function isSuccessful(status: StepStatus): boolean {
    return status === "pass" || status === "skip";
}

/** A step's prerequisite state during scheduling. */
type NeedsState =
    | { kind: "ready" }
    | { kind: "wait" }
    | { kind: "blocked"; needId: string; status: StepStatus };

/** Evaluate a step's `needs` against the results completed so far. */
function needsState({
    step,
    present,
    done,
}: {
    step: Step;
    present: ReadonlySet<string>;
    done: ReadonlyMap<string, StepResult>;
}): NeedsState {
    for (const needId of step.needs ?? []) {
        // A prerequisite outside this run's step list is not modelled, so it
        // cannot gate: tests inject subsets of steps.
        if (!present.has(needId)) {
            continue;
        }
        const result = done.get(needId);
        if (result === undefined) {
            return { kind: "wait" };
        }
        if (!isSuccessful(result.status)) {
            return { kind: "blocked", needId, status: result.status };
        }
    }
    return { kind: "ready" };
}

/** Run one step, turning a throw into an execution error (never aborting the pass). */
async function runStep(step: Step, input: StepInput): Promise<StepResult> {
    try {
        return await step.run(input);
    } catch (err) {
        // A step that throws (missing binary, bad config) must never abort the
        // run: record it as an execution error and continue, so the remaining
        // checks still report and stdout stays JSON.
        const message = err instanceof Error ? err.message : String(err);
        return errored({ message });
    }
}

/** Emit collected step durations in step order, so stderr stays deterministic. */
function emitTimings({
    timings,
    mode,
    steps,
    durations,
}: {
    timings: Timings | undefined;
    mode: StepMode;
    steps: readonly Step[];
    durations: ReadonlyMap<string, number>;
}): void {
    if (timings === undefined) {
        return;
    }
    for (const step of steps) {
        const ms = durations.get(step.id);
        if (ms !== undefined) {
            timings.record(`${mode}/${step.id}`, ms);
        }
    }
}

/** Initialise the results map in step order (its key order is the report order). */
function initialiseResults(steps: readonly Step[]): Map<string, StepResult> {
    const results = new Map<string, StepResult>();
    for (const step of steps) {
        results.set(step.id, failed({ notice: "not started" }));
    }
    return results;
}

/** Repair pass: strictly sequential, honouring a signal between steps. */
async function runSequential({
    steps,
    results,
    mode,
    timings,
    signal,
    input,
}: {
    steps: readonly Step[];
    results: Map<string, StepResult>;
    mode: StepMode;
    timings?: Timings;
    signal?: AbortSignal;
    input: StepInput;
}): Promise<void> {
    const durations = new Map<string, number>();
    for (const step of steps) {
        if (signal?.aborted === true) {
            results.set(step.id, errored({ message: `${step.id}: cancelled before start` }));
            continue;
        }
        const started = timings ? now() : 0;
        results.set(step.id, await runStep(step, input));
        if (timings) {
            durations.set(step.id, now() - started);
        }
    }
    emitTimings({ timings, mode, steps, durations });
}

/**
 * Offer one pending step to the schedule: wait, block it on a failed
 * prerequisite, hold it while its resources are taken, or start it. Returns
 * true when the schedule changed, so the caller can tell progress from a stuck
 * pass.
 */
function launchOne({
    step,
    pending,
    present,
    done,
    free,
    start,
    finish,
}: {
    step: Step;
    pending: Set<string>;
    present: ReadonlySet<string>;
    done: ReadonlyMap<string, StepResult>;
    free: (step: Step) => boolean;
    start: (step: Step) => void;
    finish: (step: Step, result: StepResult) => void;
}): boolean {
    if (!pending.has(step.id)) {
        return false;
    }
    const needs = needsState({ step, present, done });
    if (needs.kind === "wait") {
        return false;
    }
    if (needs.kind === "blocked") {
        finish(
            step,
            blocked({
                message: `${step.id}: blocked — prerequisite '${needs.needId}' ${needs.status}`,
            }),
        );
        return true;
    }
    if (!free(step)) {
        return false;
    }
    start(step);
    return true;
}

/** The schedule's inputs: the steps to offer and the hooks that mutate state. */
interface ScheduleInput {
    steps: readonly Step[];
    pending: Set<string>;
    running: ReadonlyMap<string, Promise<void>>;
    present: ReadonlySet<string>;
    done: ReadonlyMap<string, StepResult>;
    bound: number;
    signal?: AbortSignal;
    start: (step: Step) => void;
    finish: (step: Step, result: StepResult) => void;
    free: (step: Step) => boolean;
}

/**
 * Launch every ready pending step within the bound, blocking a dependent whose
 * prerequisite did not pass. Returns true when it changed any state, so the
 * caller can tell progress from a stuck schedule.
 */
function launchReady({ steps, running, bound, signal, ...hooks }: ScheduleInput): boolean {
    let progressed = false;
    for (const step of steps) {
        if (running.size >= bound || signal?.aborted === true) {
            break;
        }
        if (launchOne({ step, ...hooks })) {
            progressed = true;
        }
    }
    return progressed;
}

/**
 * Give every still-pending step the same failure result, draining the schedule
 * after a cancellation or an unresolvable dependency cycle.
 */
function drainPending({
    steps,
    pending,
    finish,
    makeResult,
}: {
    steps: readonly Step[];
    pending: ReadonlySet<string>;
    finish: (step: Step, result: StepResult) => void;
    makeResult: (step: Step) => StepResult;
}): void {
    for (const step of steps) {
        if (pending.has(step.id)) {
            finish(step, makeResult(step));
        }
    }
}

/** Take every resource a running step declares. */
function acquireResources(held: Map<string, number>, step: Step): void {
    for (const resource of step.uses ?? []) {
        held.set(resource, (held.get(resource) ?? 0) + 1);
    }
}

/** Release a step's declared resources, dropping a count that reaches zero. */
function releaseResources(held: Map<string, number>, step: Step): void {
    for (const resource of step.uses ?? []) {
        const next = (held.get(resource) ?? 1) - 1;
        if (next <= 0) {
            held.delete(resource);
        } else {
            held.set(resource, next);
        }
    }
}

/** True when none of a step's declared resources is taken. */
function hasFreeResources(held: Map<string, number>, step: Step): boolean {
    return (step.uses ?? []).every((resource) => (held.get(resource) ?? 0) === 0);
}

/**
 * One scheduling turn: launch what is ready, then wait for one running step,
 * or drain the schedule when it is cancelled or stuck.
 */
async function advanceSchedule(input: ScheduleInput): Promise<boolean> {
    const { running, signal } = input;
    const progressed = launchReady(input);
    if (running.size > 0) {
        await Promise.race(running.values());
        return true;
    }
    if (signal?.aborted === true) {
        drainPending({
            steps: input.steps,
            pending: input.pending,
            finish: input.finish,
            makeResult: (step) => errored({ message: `${step.id}: cancelled before start` }),
        });
        return false;
    }
    if (progressed) {
        return true;
    }
    // Nothing runnable and nothing in flight: a dependency cycle or an
    // unsatisfiable schedule. Fail safe rather than spin forever.
    drainPending({
        steps: input.steps,
        pending: input.pending,
        finish: input.finish,
        makeResult: (step) =>
            errored({
                message: `${step.id}: cannot be scheduled (unresolved prerequisite)`,
            }),
    });
    return false;
}

/**
 * Verification pass: bounded concurrency over steps whose `needs` are satisfied
 * and whose `uses` resources do not conflict with a running step. A prerequisite
 * that did not pass blocks its dependents; a cancelled pass stops launching and
 * frees the scratch. Results stay keyed in step order (#70).
 */
async function runScheduled({
    steps,
    results,
    mode,
    timings,
    signal,
    input,
    bound,
}: {
    steps: readonly Step[];
    results: Map<string, StepResult>;
    mode: StepMode;
    timings?: Timings;
    signal?: AbortSignal;
    input: StepInput;
    bound: number;
}): Promise<void> {
    const present = new Set(steps.map((step) => step.id));
    const done = new Map<string, StepResult>();
    const pending = new Set(steps.map((step) => step.id));
    const running = new Map<string, Promise<void>>();
    const held = new Map<string, number>();
    const durations = new Map<string, number>();

    const finish = (step: Step, result: StepResult): void => {
        results.set(step.id, result);
        done.set(step.id, result);
        pending.delete(step.id);
    };
    const free = (step: Step): boolean => hasFreeResources(held, step);
    const start = (step: Step): void => {
        pending.delete(step.id);
        acquireResources(held, step);
        const started = timings ? now() : 0;
        const settled = runStep(step, input).then((result) => {
            finish(step, result);
            releaseResources(held, step);
            if (timings) {
                durations.set(step.id, now() - started);
            }
            running.delete(step.id);
        });
        running.set(step.id, settled);
    };

    while (pending.size > 0 || running.size > 0) {
        const next = await advanceSchedule({
            steps,
            pending,
            running,
            present,
            done,
            bound,
            signal,
            start,
            finish,
            free,
        });
        if (!next) {
            break;
        }
    }
    emitTimings({ timings, mode, steps, durations });
}

/**
 * The consumer config facts the orchestrator itself needs: the content-scope
 * selectors and the advisory drift that does not come from a bootstrap phase.
 * A config the loader rejects yields neither — including a failure that is not
 * a parse error (an unreadable file, say) — because the steps that load the
 * config report the failure themselves, once, rather than here as well.
 */
async function configContext({ repoRoot }: { repoRoot: string }): Promise<{
    scope?: string[];
    formatter?: NodeFormatter;
    gateOwnedFiles?: readonly string[];
    notices: DriftNotice[];
}> {
    try {
        const config = await loadConfig({ repoRoot });
        return {
            scope: config.scope?.include,
            formatter: config.formatter ?? DEFAULT_NODE_FORMATTER,
            gateOwnedFiles: gateOwnedTargets({ seed: config.seed }),
            notices: configDrift(config),
        };
    } catch {
        return { notices: [] };
    }
}

/**
 * Replace every dynamic step with a clean skip for a static-tier (`scan`)
 * pass, keeping the step ids and order so the results map is complete.
 */
function tieredSteps({
    steps,
    staticTier,
}: {
    steps: readonly Step[];
    staticTier?: boolean;
}): readonly Step[] {
    if (staticTier !== true) {
        return steps;
    }
    return steps.map((step) =>
        step.tier === "dynamic"
            ? {
                  ...step,
                  needs: [],
                  uses: [],
                  run: () =>
                      Promise.resolve(
                          skipped({
                              notice: `scan: static tier — ${step.id} skipped (run comply for the full verdict)`,
                          }),
                      ),
              }
            : step,
    );
}

/**
 * Run a pass of steps. Repair (`fix`) runs strictly sequentially; verification
 * (`no-fix`) runs with bounded concurrency respecting each step's `needs` and
 * `uses` (#70). Either way results are keyed in `steps` order, so the report is
 * deterministic whatever the completion order, and a step that throws is an
 * execution error, never a crashed pass. A `signal` cancels pending work and
 * kills running children via the injected runner.
 */
export async function runPass({
    mode,
    repoRoot,
    files,
    scope,
    formatter,
    reviewFiles,
    steps = STEPS,
    timings,
    repoWritable = false,
    concurrency,
    signal,
    cacheDir,
    notify,
    eslintSeedDriftFiles = [],
    gateOwnedFiles = [],
    staticTier,
    runner,
}: {
    mode: StepMode;
    repoRoot: string;
    files: string[];
    /**
     * Content-scope selectors (`scope.include`). Absent keeps the whole git
     * scope, which is the default and the doctrine: the repository is gated.
     */
    scope?: string[];
    /** Resolved node formatter from `.defined.json`; omitted means prettier. */
    formatter?: NodeFormatter;
    /**
     * `scan --files` only: the exact files the pass is narrowed to. The named
     * files replace `scope.include` for the run; the CLI rejects a path outside
     * the git inventory before the pass starts.
     */
    reviewFiles?: readonly string[];
    steps?: readonly Step[];
    /** Opt-in per-step durations, reported under `<mode>/<step>` (#71). */
    timings?: Timings;
    /** Write-capable invocation (`comply`): no-fix report steps work in the repo. */
    repoWritable?: boolean;
    /** Override the concurrency bound (tests); env/DEFAULT_CONCURRENCY otherwise. */
    concurrency?: number;
    /** Cancels pending steps and kills running children (#70). */
    signal?: AbortSignal;
    /** Content-cache root (#68); no-fix steps reuse per-file verdicts. */
    cacheDir?: string;
    /** Opt-in cache metric sink (`--timings`); silent without it. */
    notify?: (line: string) => void;
    /**
     * Read-only verify: the seeded eslintConfig files that differ from the gate
     * copy, so the ESLint step previews with the baked house config.
     */
    eslintSeedDriftFiles?: readonly string[];
    /** Opted-in gate-owned target paths the consumer formatter leaves alone. */
    gateOwnedFiles?: readonly string[];
    /** True for `scan`: replace every dynamic step with a clean skip. */
    staticTier?: boolean;
    /**
     * Command runner for tests: an injected runner lets a composition test run
     * the real plan without host binaries. Production passes none, so the
     * signal-aware runner applies.
     */
    runner?: Runner;
}): Promise<Map<string, StepResult>> {
    const { checkFiles, failure } = resolveContentSelection({
        files,
        scope,
        reviewFiles,
    });
    const scheduledSteps = tieredSteps({ steps, staticTier });
    const activeSteps: readonly Step[] =
        failure === null
            ? scheduledSteps
            : scheduledSteps.map((step) =>
                  step.scoped === true
                      ? {
                            ...step,
                            run: () => Promise.resolve(errored({ message: failure })),
                        }
                      : step,
              );
    const results = initialiseResults(activeSteps);
    const scratch: Scratch = { dir: null };
    const passRunner = passRunnerFor({ runner, signal, timings, mode });
    const input: StepInput = {
        mode,
        repoRoot,
        files,
        checkFiles,
        ...reviewFilesInput(reviewFiles),
        scratch,
        repoWritable,
        runner: scratchGitRunner({
            runner: passRunner.runner,
            repoRoot,
            scratch,
        }),
        cacheDir,
        notify,
        eslintSeedDriftFiles,
        gateOwnedFiles,
        ...(formatter === undefined ? {} : { formatter }),
        ...(staticTier === true ? { staticTier: true } : {}),
    };
    try {
        if (mode === "fix") {
            await runSequential({
                steps: activeSteps,
                results,
                mode,
                timings,
                signal,
                input,
            });
        } else {
            await runScheduled({
                steps: activeSteps,
                results,
                mode,
                timings,
                signal,
                input,
                bound: resolveConcurrency({ override: concurrency }),
            });
        }
        passRunner.flush();
    } finally {
        cleanupScratch(scratch);
    }
    return results;
}

/** Report the verbs: the three result verbs with flags, and the guidance verb. */
export function printUsage({
    output = nodeProcess,
}: {
    output?: Pick<ProcessHost, "writeStdoutLine">;
} = {}): void {
    output.writeStdoutLine({
        line: [
            "usage: defined comply [--min|--full] [--timings] | defined verify [--min|--full] [--timings] | defined scan [--files <paths…>] [--min|--full] [--timings] | defined explain <step-or-rule> | defined reflect --effort <name> [--base <ref>] | defined audit [--diff [--base <ref>]] [--files <paths…>] [--min|--full]",
            "  comply: bootstrap, repair and verify in one pass — the local and agent command; run it alone",
            "  verify: read-only CI pipeline check; scan: read-only static-tier try-out that never adopts (run comply for the full verdict)",
            "  Never chain comply && scan (or comply && verify): comply already ends with the same no-fix verification pass, so the second verb repeats every check and doubles CPU time for no new signal.",
            "  defined explain comply | verify | scan explains the run modes in full.",
            "  defined reflect renders the reflection report on stdout and its fill guide on stderr.",
            "  defined audit lists gate-circumvention findings as one JSON line; it is not a gate.",
        ].join("\n"),
    });
}

export interface RunGateDeps {
    /** Bootstrap (comply only). Injected so tests need no real checkout. */
    runSetupFn?: typeof runSetup;
    /** Read-only bootstrap check (verify only; scan reports it skipped). */
    checkSetupFn?: typeof checkSetup;
    /** Pass runner; injected so tests drive fake step results. */
    runPassFn?: typeof runPass;
    /** Re-fetch git-tracked files after bootstrap (comply creates files). */
    trackedFilesFn?: typeof trackedFiles;
    /** Content-cache root (#68); resolved from env/home when omitted. */
    cacheDir?: string;
    /** Output sink. */
    printFn?: (line: string) => void;
    /** Stderr sink for opt-in timings (`--timings`). */
    notifyFn?: (line: string) => void;
    /** Process exit; injected so tests observe the exit code. */
    exitFn?: (code: number) => void;
    /** Ratchet notices resolved before the pass (production: `main`). */
    ratchetNotices?: DriftNotice[];
}

/** The comply flow: bootstrap → repair (fix) pass → fresh no-fix pass → result. */
async function runComply({
    repoRoot,
    runSetupFn,
    checkSetupFn,
    runPassFn,
    trackedFilesFn,
    timings,
    signal,
    cacheDir,
    notify,
    ratchetNotices = [],
}: {
    repoRoot: string;
    runSetupFn: typeof runSetup;
    checkSetupFn: typeof checkSetup;
    runPassFn: typeof runPass;
    trackedFilesFn: typeof trackedFiles;
    timings?: Timings;
    signal?: AbortSignal;
    cacheDir?: string;
    notify?: (line: string) => void;
    ratchetNotices?: DriftNotice[];
}): Promise<GateResult> {
    await measure(timings, "setup", () => runSetupFn({ startDir: repoRoot }));
    // Bootstrap writes the artefacts `.defined.json` seed names plus a pinned
    // .defined.json — files the pre-bootstrap snapshot (taken in main())
    // cannot contain. Re-fetch so both passes judge the repo as it exists
    // after setup; otherwise the node step's prettier file list never sees
    // the gate's own installed files.
    const context = await configContext({ repoRoot });
    const scope = context.scope;
    const formatter = context.formatter;
    const gateOwnedFiles = context.gateOwnedFiles ?? [];
    const filesAfterSetup = await trackedFilesFn({ repoRoot });
    const repair = await measure(timings, "fix pass", () =>
        runPassFn({
            mode: "fix",
            repoRoot,
            files: filesAfterSetup,
            scope,
            ...(formatter === undefined ? {} : { formatter }),
            gateOwnedFiles,
            timings,
            repoWritable: true,
            signal,
            cacheDir,
        }),
    );
    // Formatters and repairs must not rewrite gate-owned artefacts: re-sync
    // them to the gate copy (or the formatted source when this checkout holds
    // standards/) before verification judges the tree.
    await runSetupFn({ startDir: repoRoot });
    // Repairs mutate the tree: a fixer or a consumer command can create,
    // delete or rename files. Re-fetch so verification judges what is actually
    // on disk — a new file is checked, and a deleted path never reaches the
    // no-fix scratch copy, where copying a missing file would abort the pass.
    const filesAfterRepair = await trackedFilesFn({ repoRoot });
    const verify = await measure(timings, "no-fix pass", () =>
        runPassFn({
            mode: "no-fix",
            repoRoot,
            files: filesAfterRepair,
            scope,
            ...(formatter === undefined ? {} : { formatter }),
            gateOwnedFiles,
            timings,
            repoWritable: true,
            signal,
            cacheDir,
            notify,
        }),
    );
    // Report any opted-in bootstrap artefact still out of line after setup
    // (each is brought to the gate copy; an unopted file is never read or
    // gated) through the same canonical result as the step findings — never a
    // raw stack. A repair that failed
    // while mutating is folded in so it cannot hide behind green verification.
    const setup = await checkSetupFn({ startDir: repoRoot });
    return buildResult({
        setup,
        steps: mergeRepairErrors({ repair, verify }),
        notices: ratchetNotices,
        isKnownRule: isKnownTopic,
    });
}

/**
 * The advisory notices a verify flow reports: `scan` adds the consumer config
 * drift (no bootstrap phase to carry it) and its single static-tier selection
 * notice; `verify` keeps only the pre-resolved ratchet notices.
 */
function verifyNotices({
    ratchetNotices,
    contextNotices,
    staticTier,
    reviewFiles,
}: {
    ratchetNotices: DriftNotice[];
    contextNotices: DriftNotice[];
    staticTier?: boolean;
    reviewFiles?: readonly string[];
}): DriftNotice[] {
    if (staticTier !== true) {
        return ratchetNotices;
    }
    return [
        ...ratchetNotices,
        ...contextNotices,
        scanSelectionNotice(reviewFiles === undefined ? {} : { files: reviewFiles }),
    ];
}

/**
 * The verify flow: read-only bootstrap check → complete no-fix pass → result.
 * `scan` runs the static tier with the bootstrap check reported as a skip.
 */
async function runVerify({
    repoRoot,
    files,
    reviewFiles,
    setupCheck,
    staticTier,
    runPassFn,
    timings,
    signal,
    cacheDir,
    notify,
    ratchetNotices = [],
}: {
    repoRoot: string;
    files: string[];
    /** `scan --files` only: the exact files the pass is narrowed to. */
    reviewFiles?: readonly string[];
    /** The read-only bootstrap check; absent for `scan`, which never adopts. */
    setupCheck?: typeof checkSetup;
    /** True for `scan`: run only the static tier. */
    staticTier?: boolean;
    runPassFn: typeof runPass;
    timings?: Timings;
    signal?: AbortSignal;
    cacheDir?: string;
    notify?: (line: string) => void;
    ratchetNotices?: DriftNotice[];
}): Promise<GateResult> {
    const setup =
        setupCheck === undefined
            ? undefined
            : await measure(timings, "setup check", () => setupCheck({ startDir: repoRoot }));
    // Read the consumer config once for both jobs: the content scope (used by
    // every verb) and the advisory drift `scan` must still surface.
    const context = await configContext({ repoRoot });
    const eslintSeedDriftFiles =
        setup === undefined ? [] : driftedEslintSeedFiles({ files: setup.files });
    const results = await measure(timings, "no-fix pass", () =>
        runPassFn({
            mode: "no-fix",
            repoRoot,
            files,
            scope: context.scope,
            ...(context.formatter === undefined ? {} : { formatter: context.formatter }),
            ...(context.gateOwnedFiles === undefined
                ? {}
                : { gateOwnedFiles: context.gateOwnedFiles }),
            ...reviewFilesInput(reviewFiles),
            timings,
            signal,
            cacheDir,
            notify,
            eslintSeedDriftFiles,
            ...(staticTier === true ? { staticTier: true } : {}),
        }),
    );
    // `scan` never adopts, so the bootstrap check belongs to the run plan as a
    // clean skip: nothing is compared against gate copies it never installed.
    const notices = verifyNotices({
        ratchetNotices,
        contextNotices: context.notices,
        staticTier,
        reviewFiles,
    });
    const steps: ReportedStep[] = [
        ...(setup === undefined
            ? [
                  {
                      id: BOOTSTRAP_CHECK,
                      result: skipped({
                          notice: "bootstrap check skipped (scan)",
                      }),
                  },
              ]
            : []),
        ...[...results].map(([id, result]) => ({ id, result })),
    ];
    return buildResult({ setup, steps, notices, isKnownRule: isKnownTopic });
}

/** The injectable deps with their production defaults applied. */
function resolveDeps(deps: RunGateDeps): Required<RunGateDeps> {
    const {
        runSetupFn = runSetup,
        checkSetupFn = checkSetup,
        runPassFn = runPass,
        trackedFilesFn = trackedFiles,
        cacheDir = resolveCacheDir({
            env: nodeEnv.all(),
            home: nodeEnv.homedir(),
        }),
        printFn = (line) => nodeProcess.writeStdoutLine({ line }),
        notifyFn = (line) => nodeProcess.writeStderrLine({ line }),
        exitFn = (code) => nodeProcess.setExitCode({ code }),
        ratchetNotices = [],
    } = deps;
    return {
        runSetupFn,
        checkSetupFn,
        runPassFn,
        trackedFilesFn,
        cacheDir,
        printFn,
        notifyFn,
        exitFn,
        ratchetNotices,
    };
}

/** The pass a verb selects: comply adds setup and repair, the rest verify. */
async function gatePass({
    verb,
    repoRoot,
    files,
    reviewFiles,
    signal,
    sink,
    notify,
    resolved,
}: {
    verb: ResultVerb;
    repoRoot: string;
    files: string[];
    reviewFiles?: readonly string[];
    signal?: AbortSignal;
    sink: ReturnType<typeof createTimings> | undefined;
    notify: ((line: string) => void) | undefined;
    resolved: Required<RunGateDeps>;
}): Promise<GateResult> {
    if (verb === "comply") {
        return runComply({
            repoRoot,
            runSetupFn: resolved.runSetupFn,
            checkSetupFn: resolved.checkSetupFn,
            runPassFn: resolved.runPassFn,
            trackedFilesFn: resolved.trackedFilesFn,
            timings: sink,
            signal,
            cacheDir: resolved.cacheDir,
            notify,
            ratchetNotices: resolved.ratchetNotices,
        });
    }
    return runVerify({
        repoRoot,
        files,
        ...reviewFilesInput(reviewFiles),
        setupCheck: verb === "verify" ? resolved.checkSetupFn : undefined,
        staticTier: verb === "scan",
        runPassFn: resolved.runPassFn,
        timings: sink,
        signal,
        cacheDir: resolved.cacheDir,
        notify,
        ratchetNotices: resolved.ratchetNotices,
    });
}

/**
 * Run the full result-verb flow against a repo and print one JSON result line.
 * `comply` bootstraps → repair (fix) pass → fresh verify (no-fix) pass, then
 * reports bootstrap state alongside the step findings; `verify` checks
 * bootstrap state then a complete no-fix pass; `scan` runs only the static tier
 * without the bootstrap check, so it never adopts and never writes, and names
 * the skipped dynamic steps in one selection notice. Exit 1 unless the result
 * is `compliant`. All deps are injectable for tests.
 */
export async function runGate({
    verb,
    repoRoot,
    files,
    reviewFiles,
    presentation = "min",
    diagnostics,
    timings,
    signal,
    deps = {},
}: {
    verb: ResultVerb;
    repoRoot: string;
    files: string[];
    /** `scan --files` only: the exact files the pass is narrowed to. */
    reviewFiles?: readonly string[];
    presentation?: Presentation;
    /**
     * Opt-in diagnostics sink: when present, monotonic phase/step durations
     * (#71) and cache metrics (#68) ride it. The caller branches on `--timings`
     * and supplies the sink, so this function has no mode flag.
     */
    diagnostics?: (line: string) => void;
    /**
     * Shared timings sink owned by the caller when pre-run phases (ratchet,
     * inventory) are timed on the same channel; absent builds one from
     * `diagnostics`.
     */
    timings?: Timings;
    /** Cancels the run: pending steps stop, running children are killed (#70). */
    signal?: AbortSignal;
    deps?: RunGateDeps;
}): Promise<void> {
    const resolved = resolveDeps(deps);
    const sink = timings ?? timingsSinkFor({ diagnostics });
    const notify = diagnostics;
    const result = await measure(sink, `${verb} total`, () =>
        gatePass({
            verb,
            repoRoot,
            files,
            ...reviewFilesInput(reviewFiles),
            signal,
            sink,
            notify,
            resolved,
        }),
    );
    resolved.printFn(renderResult({ result, presentation }));
    if (result.status !== "compliant") {
        resolved.exitFn(1);
    }
}

export interface ComplyLockDeps {
    /** Lock acquisition; injected so tests need no real git dir. */
    acquireLockFn?: typeof acquireLock;
    /** Absolute git dir resolver; injected so tests need no real repo. */
    absoluteGitDirFn?: typeof absoluteGitDir;
    /** Output sink (stdout). */
    printFn?: (line: string) => void;
    /** Process exit; injected so tests observe the exit code. */
    exitFn?: (code: number) => void;
    /** Ratchet notices resolved before the pass (production: `main`). */
    ratchetNotices?: DriftNotice[];
}

/**
 * Take the per-checkout `comply` lock (#75), before bootstrap touches the tree.
 * Returns the handle to release when the run ends, or `undefined` after
 * printing the busy result and exiting non-zero — the caller must not run the
 * gate in that case. Every production path (installed launcher and the local
 * runtime shim) reaches this through `main`, so both honour the same lock.
 */
export async function acquireComplyLock({
    repoRoot,
    files,
    deps = {},
}: {
    repoRoot: string;
    /** Current git-scope inventory, for the busy report's `newerThanRun`. */
    files: string[];
    deps?: ComplyLockDeps;
}): Promise<LockHandle | undefined> {
    const {
        acquireLockFn = acquireLock,
        absoluteGitDirFn = absoluteGitDir,
        printFn = (line) => nodeProcess.writeStdoutLine({ line }),
        exitFn = (code) => nodeProcess.setExitCode({ code }),
    } = deps;
    const gitDir = await absoluteGitDirFn({ repoRoot });
    const acquired = acquireLockFn({
        gitDir,
        repoRoot,
        files,
        info: {
            pid: nodeProcess.pid(),
            startedAt: nodeClock.now().toISOString(),
            checkout: repoRoot,
            command: "comply",
        },
    });
    if (acquired.kind === "busy") {
        printFn(
            renderBusyResult({
                lock: acquired.lock,
                newerThanRun: acquired.newerThanRun,
            }),
        );
        exitFn(1);
        return undefined;
    }
    return acquired.handle;
}

export interface RunExplainDeps {
    /** Guidance resolver; injected so tests need no image or repo. */
    explainFn?: typeof explainTopic;
    /** Output sink (stdout). */
    printFn?: (line: string) => void;
    /** Error sink (stderr). */
    errorFn?: (line: string) => void;
    /** Process exit; injected so tests observe the exit code. */
    exitFn?: (code: number) => void;
    /** Ratchet notices resolved before the pass (production: `main`). */
    ratchetNotices?: DriftNotice[];
}

/**
 * `explain <topic>`: resolve guidance from the pinned image and print it as one
 * compact JSON line. A successful explain always exits 0; an unknown topic is a
 * concise stderr error and exit 2, so stdout never carries a partial object.
 */
export async function runExplain({
    topic,
    repoRoot,
    deps = {},
}: {
    topic: string;
    repoRoot: string;
    deps?: RunExplainDeps;
}): Promise<void> {
    const {
        explainFn = explainTopic,
        printFn = (line) => nodeProcess.writeStdoutLine({ line }),
        errorFn = (line) => nodeProcess.writeStderrLine({ line }),
        exitFn = (code) => nodeProcess.setExitCode({ code }),
    } = deps;
    try {
        const explanation = await explainFn({ topic, repoRoot });
        printFn(renderExplanation(explanation));
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        errorFn(`explain: ${message}`);
        exitFn(2);
    }
}

export interface RunReflectDeps {
    /** Reflection collector; injected so tests need no checkout or record. */
    reflectFn?: typeof reflectReport;
    /** Output sink (stdout): the report document. */
    printFn?: (line: string) => void;
    /** Error sink (stderr): the filling guide, or the concise error. */
    errorFn?: (line: string) => void;
    /** Process exit; injected so tests observe the exit code. */
    exitFn?: (code: number) => void;
}

/**
 * `reflect --effort <name> [--base <ref>]`: render the reflection report on
 * stdout and its placeholder filling guide on stderr. Exit 0 on success, 2 for
 * a usage error (unresolvable base ref), 1 for a runtime failure.
 *
 * @param input The effort, checkout, optional base ref and injected deps.
 * @param input.effort The effort name the report is filed under.
 * @param input.repoRoot The checkout to describe.
 * @param input.base Explicit base ref, when named.
 * @param input.deps Injectable effects; production passes none.
 */
export async function runReflect({
    effort,
    repoRoot,
    base,
    deps = {},
}: {
    effort: string;
    repoRoot: string;
    base?: string;
    deps?: RunReflectDeps;
}): Promise<void> {
    const {
        reflectFn = reflectReport,
        printFn = (line) => nodeProcess.writeStdoutLine({ line }),
        errorFn = (line) => nodeProcess.writeStderrLine({ line }),
        exitFn = (code) => nodeProcess.setExitCode({ code }),
    } = deps;
    const outcome = await reflectFn({
        effort,
        repoRoot,
        ...(base === undefined ? {} : { base }),
    });
    if (outcome.kind === "ok") {
        // writeStdoutLine appends the line terminator, so strip the document's own.
        printFn(outcome.document.endsWith("\n") ? outcome.document.slice(0, -1) : outcome.document);
        errorFn(outcome.guide);
        return;
    }
    errorFn(`reflect: ${outcome.message}`);
    exitFn(outcome.kind === "usage-error" ? 2 : 1);
}

/** Injectable seams for {@link runAudit}. */
export interface RunAuditDeps {
    /** Audit report runner; injected so tests need no checkout. */
    auditFn?: typeof auditReport;
    /** Git-scope inventory reader for `--files` selection; defaults to trackedFiles. */
    trackedFilesFn?: typeof trackedFiles;
    /** Output sink (stdout): the JSON report line. */
    printFn?: (line: string) => void;
    /** Error sink (stderr): the concise error. */
    errorFn?: (line: string) => void;
    /** Process exit; injected so tests observe the exit code. */
    exitFn?: (code: number) => void;
}

interface ResolvedRunAuditDeps {
    auditFn: typeof auditReport;
    trackedFilesFn: typeof trackedFiles;
    printFn: (line: string) => void;
    errorFn: (line: string) => void;
    exitFn: (code: number) => void;
}

/** Resolve the audit runner, inventory reader, sinks and exit seams. */
export function resolveRunAuditDeps(deps: RunAuditDeps): ResolvedRunAuditDeps {
    return {
        auditFn: deps.auditFn ?? auditReport,
        trackedFilesFn: deps.trackedFilesFn ?? trackedFiles,
        printFn: deps.printFn ?? ((line) => nodeProcess.writeStdoutLine({ line })),
        errorFn: deps.errorFn ?? ((line) => nodeProcess.writeStderrLine({ line })),
        exitFn: deps.exitFn ?? ((code) => nodeProcess.setExitCode({ code })),
    };
}

function auditErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function auditRequestFor({
    repoRoot,
    mode,
    files,
    base,
    presentation,
}: {
    repoRoot: string;
    mode: AuditMode;
    files: readonly string[] | undefined;
    base: string | undefined;
    presentation: Presentation;
}): AuditRequest {
    return {
        repoRoot,
        mode,
        presentation,
        ...(files === undefined ? {} : { files }),
        ...(base === undefined ? {} : { base }),
    };
}

function reportAuditOutcome({
    outcome,
    printFn,
    errorFn,
    exitFn,
}: {
    outcome: AuditOutcome;
    printFn: (line: string) => void;
    errorFn: (line: string) => void;
    exitFn: (code: number) => void;
}): void {
    if (outcome.kind === "ok") {
        printFn(outcome.line);
        return;
    }
    errorFn(`audit: ${outcome.message}`);
    exitFn(outcome.kind === "usage-error" ? 2 : 1);
}

/** Select `--files` paths against the inventory; reports its own failure. */
async function selectAuditFiles({
    repoRoot,
    files,
    selection,
    trackedFilesFn,
    errorFn,
    exitFn,
}: {
    repoRoot: string;
    files: readonly string[] | undefined;
    selection: readonly ScanPath[] | undefined;
    trackedFilesFn: typeof trackedFiles;
    errorFn: (line: string) => void;
    exitFn: (code: number) => void;
}): Promise<{ proceed: false } | { proceed: true; files?: readonly string[] }> {
    if (selection === undefined) {
        return files === undefined ? { proceed: true } : { proceed: true, files };
    }
    let inventory: string[];
    try {
        inventory = await trackedFilesFn({ repoRoot });
    } catch (err) {
        errorFn(`audit: ${auditErrorMessage(err)}`);
        exitFn(1);
        return { proceed: false };
    }
    try {
        return {
            proceed: true,
            files: selectReviewFiles({ files: inventory, selection }),
        };
    } catch (err) {
        errorFn(`audit: ${auditErrorMessage(err)}`);
        exitFn(2);
        return { proceed: false };
    }
}

/**
 * `audit [--diff [--base <ref>]] [--files <paths…>] [--min|--full]`: select
 * `--files` paths against the git inventory, render the audit report on stdout
 * and exit 0 whenever the line rendered, 2 for a usage error, 1 for a runtime
 * failure.
 *
 * @param input The checkout, scope mode, optional files/base, presentation and deps.
 * @param input.repoRoot The checkout to audit.
 * @param input.mode The audit scope mode.
 * @param input.files Pre-narrowed files in `files` mode.
 * @param input.selection Resolved `--files` scan paths to validate and expand.
 * @param input.base Explicit base ref in `diff` mode.
 * @param input.presentation Presentation mode.
 * @param input.deps Injectable effects; production passes none.
 */
export async function runAudit({
    repoRoot,
    mode,
    files,
    selection,
    base,
    presentation,
    deps = {},
}: {
    repoRoot: string;
    mode: AuditMode;
    files?: readonly string[];
    selection?: readonly ScanPath[];
    base?: string;
    presentation: Presentation;
    deps?: RunAuditDeps;
}): Promise<void> {
    const resolved = resolveRunAuditDeps(deps);
    const selected = await selectAuditFiles({
        repoRoot,
        files,
        selection,
        trackedFilesFn: resolved.trackedFilesFn,
        errorFn: resolved.errorFn,
        exitFn: resolved.exitFn,
    });
    if (!selected.proceed) {
        return;
    }
    const outcome = await resolved.auditFn(
        auditRequestFor({
            repoRoot,
            mode,
            files: selected.files,
            base,
            presentation,
        }),
    );
    reportAuditOutcome({
        outcome,
        printFn: resolved.printFn,
        errorFn: resolved.errorFn,
        exitFn: resolved.exitFn,
    });
}

/**
 * Assemble the run context, or report the usage error (a bad `--files` path
 * reached the context) and set exit code 2.
 *
 * @param parsed The parsed command.
 * @param process The process port; defaults to nodeProcess.
 * @returns The context, or undefined after reporting an error.
 */
export async function createContextOrExit(
    parsed: ParsedCommand,
    process: Pick<ProcessHost, "cwd" | "writeStderrLine" | "setExitCode"> = nodeProcess,
): Promise<RunContext | undefined> {
    try {
        return await createRunContext({
            verb: parsed.verb,
            startDir: process.cwd(),
            presentation: parsed.presentation,
            timings: parsed.timings,
            ...(parsed.files === undefined ? {} : { files: parsed.files }),
        });
    } catch (err) {
        process.writeStderrLine({ line: String(err) });
        process.setExitCode({ code: 2 });
        return undefined;
    }
}

/**
 * Record the run's exit status and return, instead of calling
 * `process.exit(code)`. A report larger than the 64 KiB pipe buffer is still in
 * flight when the run finishes, so an immediate exit truncates the single JSON
 * line mid-string; setting `process.exitCode` lets the event loop drain stdout
 * first. The call must stay after the lock release, so a failing run cannot
 * strand the checkout lock (#75).
 *
 * @param exitCode - status for the shell; zero for a compliant run.
 */
export function settleExit(exitCode: number): void {
    nodeProcess.setExitCode({ code: exitCode });
}

/**
 * The canonical result for a run the guard blocked before any step: no base
 * revision, or a base config the schema rejects. One execution diagnostic
 * under the synthetic `ratchet` check, so the caller prints the usual JSON
 * line and exits non-zero — never a stack trace.
 *
 * @param error The guard failure.
 * @returns A not-compliant result naming the ratchet.
 */
export function guardFailure(error: unknown): GateResult {
    const message = error instanceof Error ? error.message : String(error);
    return {
        status: "not_compliant",
        results: { ratchet: "error" },
        errors: [{ check: "ratchet", kind: "execution", message }],
    };
}

/** The outcome of resolving the base revision and git inventory pre-run. */
export type RunPreparation =
    | {
          kind: "ready";
          session: RatchetSession;
          files: string[];
          reviewFiles?: readonly string[];
      }
    | { kind: "ratchet-failed"; error: unknown }
    | { kind: "selection-error"; message: string };

/** Injectable effects for the pre-run resolution. */
export interface PrepareRunDeps {
    /** Open the ratchet session; injected so tests need no git checkout. */
    openRatchetFn?: typeof openRatchet;
    /** List tracked files; injected so tests need no git checkout. */
    trackedFilesFn?: typeof trackedFiles;
}

/**
 * Resolve the identity metadata carried by `--timings`: the tested HEAD commit
 * SHA and the host machine name the launcher forwards. Identity must never
 * block a run, so an unresolvable HEAD or absent host reports `unknown`.
 *
 * @param input The checkout, environment and command runner.
 * @param input.repoRoot The checkout to resolve HEAD in.
 * @param input.env The environment naming `DEFINED_HOST`.
 * @param input.runner Git command runner; injected for tests.
 * @returns The tested commit SHA and host machine name.
 */
export async function timingIdentityFor({
    repoRoot,
    env,
    runner = run,
}: {
    repoRoot: string;
    env: Pick<Environment, "read">;
    runner?: Runner;
}): Promise<TimingIdentity> {
    const host = env.read({ name: HOST_ENV })?.trim() || UNKNOWN_IDENTITY;
    try {
        const sha = await resolveCommit({ repoRoot, ref: "HEAD", runner });
        const dirty = await workingTreeDirty({ repoRoot, runner });
        return dirty === undefined ? { sha, host } : { sha, host, dirty };
    } catch {
        return { sha: UNKNOWN_IDENTITY, host };
    }
}

/**
 * Whether the checkout has uncommitted changes, or undefined when git status
 * cannot resolve it. Identity metadata must never block a run.
 */
async function workingTreeDirty({
    repoRoot,
    runner,
}: {
    repoRoot: string;
    runner: Runner;
}): Promise<boolean | undefined> {
    try {
        const result = await runGit({
            repoRoot,
            args: ["--no-optional-locks", "status", "--porcelain=v1", "-z"],
            runner,
            what: "status",
        });
        return result.stdout.trim() !== "";
    } catch {
        return undefined;
    }
}

function timingsSinkFor({
    diagnostics,
    identity,
    formatters,
}: {
    diagnostics?: (line: string) => void;
    identity?: TimingIdentity;
    formatters?: ResolvedFormatters;
}): Timings | undefined {
    return diagnostics === undefined
        ? undefined
        : createTimings({
              sink: diagnostics,
              ...(identity === undefined ? {} : { identity }),
              ...(formatters === undefined ? {} : { formatters }),
          });
}

/** Console sinks for the CLI entry point. */
export interface CliIo {
    /** Print one stdout line. */
    print: (line: string) => void;
    /** Print one stderr line. */
    error: (line: string) => void;
}

function cliIo(): CliIo {
    const { printFn, notifyFn } = resolveDeps({});
    return { print: printFn, error: notifyFn };
}

function failPreparation({
    prepared,
    presentation,
    io,
    process,
}: {
    prepared: Exclude<RunPreparation, { kind: "ready" }>;
    presentation: Presentation;
    io: CliIo;
    process: Pick<ProcessHost, "setExitCode">;
}): void {
    if (prepared.kind === "ratchet-failed") {
        io.print(
            renderResult({
                result: guardFailure(prepared.error),
                presentation,
            }),
        );
        process.setExitCode({ code: 1 });
        return;
    }
    io.error(prepared.message);
    process.setExitCode({ code: 2 });
}

/**
 * Resolve the base revision and the git inventory before the gate runs,
 * timing each phase under `ratchet` and `inventory`. A failed ratchet leaves
 * no session; a failed selection disposes the session it opened. The caller
 * renders the failure in its canonical stdout/stderr form.
 *
 * @param input The checkout, environment, optional `--files` selection, timings sink and injectable effects.
 * @param input.repoRoot The checkout to gate.
 * @param input.env The environment naming `DEFINED_BASE_REF`.
 * @param input.selection `scan --files` paths to validate against the inventory.
 * @param input.timings The shared `--timings` sink, if enabled.
 * @param input.deps Injected pre-run effects.
 * @returns The ready session and inventory, or the typed failure.
 */
export async function prepareRun({
    repoRoot,
    env,
    selection,
    timings,
    deps = {},
}: {
    repoRoot: string;
    env: NodeJS.ProcessEnv;
    selection?: readonly ScanPath[];
    timings?: Timings;
    deps?: PrepareRunDeps;
}): Promise<RunPreparation> {
    const { openRatchetFn = openRatchet, trackedFilesFn = trackedFiles } = deps;
    let session: RatchetSession;
    try {
        session = await measure(timings, "ratchet", () => openRatchetFn({ repoRoot, env }));
    } catch (error) {
        return { kind: "ratchet-failed", error };
    }
    try {
        return await measure(timings, "inventory", async () => {
            const files = await trackedFilesFn({ repoRoot });
            if (selection === undefined) {
                return { kind: "ready" as const, session, files };
            }
            return {
                kind: "ready" as const,
                session,
                files,
                reviewFiles: selectReviewFiles({ files, selection }),
            };
        });
    } catch (error) {
        await session.dispose();
        return { kind: "selection-error", message: String(error) };
    }
}

function parseOrReport(
    argv: string[],
    io: CliIo,
    process: Pick<ProcessHost, "writeStdoutLine" | "setExitCode">,
): ParsedCommand | undefined {
    try {
        return parseCommand({ argv });
    } catch (err) {
        io.error(String(err));
        printUsage({ output: process });
        process.setExitCode({ code: 2 });
        return undefined;
    }
}

/**
 * Run the CLI entry point: parse argv, build the context, and dispatch the
 * explain or gate flow.
 *
 * @param input The injectable standard streams and process port.
 * @param input.process The process port; defaults to nodeProcess.
 * @param input.io The stdout/stderr sinks; defaults to the production sinks.
 */
export async function main({
    process = nodeProcess,
    io = cliIo(),
}: {
    process?: ProcessHost;
    io?: CliIo;
} = {}): Promise<void> {
    const parsed = parseOrReport(process.argv().slice(2), io, process);
    if (parsed === undefined) {
        return;
    }
    if (parsed.help) {
        printUsage({ output: process });
        return;
    }
    await runParsed(parsed, io, { process });
}

/** Injectable seams for {@link runParsed}. */
export interface RunParsedDeps {
    /** Process capability; defaults to nodeProcess. */
    process?: ProcessHost;
    /** Environment capability; defaults to nodeEnv. */
    env?: Environment;
    /** Context builder; defaults to createContextOrExit. */
    createContextFn?: typeof createContextOrExit;
    /** Ratchet and inventory preparation; defaults to prepareRun. */
    prepareRunFn?: typeof prepareRun;
    /** Timings identity resolution; defaults to timingIdentityFor. */
    timingIdentityFn?: typeof timingIdentityFor;
    /** Node formatter resolution for timing lines; defaults to resolvedNodeFormatter. */
    nodeFormatterFn?: typeof resolvedNodeFormatter;
    /** Gate execution; defaults to runGate. */
    runGateFn?: typeof runGate;
    /** Checkout lock; defaults to acquireComplyLock. */
    acquireLockFn?: typeof acquireComplyLock;
    /** Guidance runner; defaults to runExplain. */
    runExplainFn?: typeof runExplain;
    /** Reflection runner; defaults to runReflect. */
    runReflectFn?: typeof runReflect;
    /** Audit runner; defaults to runAudit. */
    runAuditFn?: typeof runAudit;
    /** Run-record writer; defaults to saveRunRecord. */
    saveRunRecordFn?: typeof saveRunRecord;
    /** Cache directory for the run record; defaults to resolveCacheDir. */
    cacheDir?: string;
}

interface ResolvedRunParsedDeps {
    process: ProcessHost;
    env: Environment;
    createContextFn: typeof createContextOrExit;
    prepareRunFn: typeof prepareRun;
    timingIdentityFn: typeof timingIdentityFor;
    nodeFormatterFn: typeof resolvedNodeFormatter;
    runGateFn: typeof runGate;
    acquireLockFn: typeof acquireComplyLock;
    runExplainFn: typeof runExplain;
    runReflectFn: typeof runReflect;
    runAuditFn: typeof runAudit;
    saveRunRecordFn: typeof saveRunRecord;
    cacheDir: string;
}

function defaultCacheDir(env: Environment, cacheDir: string | undefined): string {
    return cacheDir ?? resolveCacheDir({ env: env.all(), home: env.homedir() });
}

function resolveGateDeps(deps: RunParsedDeps) {
    return {
        process: deps.process ?? nodeProcess,
        createContextFn: deps.createContextFn ?? createContextOrExit,
        prepareRunFn: deps.prepareRunFn ?? prepareRun,
        timingIdentityFn: deps.timingIdentityFn ?? timingIdentityFor,
        nodeFormatterFn: deps.nodeFormatterFn ?? resolvedNodeFormatter,
        runGateFn: deps.runGateFn ?? runGate,
        acquireLockFn: deps.acquireLockFn ?? acquireComplyLock,
    };
}

function resolveRunParsedDeps(deps: RunParsedDeps): ResolvedRunParsedDeps {
    const env = deps.env ?? nodeEnv;
    return {
        ...resolveGateDeps(deps),
        env,
        runExplainFn: deps.runExplainFn ?? runExplain,
        runReflectFn: deps.runReflectFn ?? runReflect,
        runAuditFn: deps.runAuditFn ?? runAudit,
        saveRunRecordFn: deps.saveRunRecordFn ?? saveRunRecord,
        cacheDir: defaultCacheDir(env, deps.cacheDir),
    };
}

/** The command input for `reflect`, omitting `base` when the flag was absent. */
async function runReflectCommand({
    parsed,
    repoRoot,
    runReflectFn,
}: {
    parsed: ParsedCommand;
    repoRoot: string;
    runReflectFn: typeof runReflect;
}): Promise<void> {
    await runReflectFn({
        effort: parsed.effort!,
        repoRoot,
        ...(parsed.base === undefined ? {} : { base: parsed.base }),
    });
}

/** The command input for `audit`, including the resolved `--files` selection. */
function auditModeFor({ parsed }: { parsed: ParsedCommand }): AuditMode {
    if (parsed.diff === true) {
        return "diff";
    }
    if (parsed.files !== undefined) {
        return "files";
    }
    return "repo";
}

async function runAuditCommand({
    parsed,
    ctx,
    runAuditFn,
}: {
    parsed: ParsedCommand;
    ctx: RunContext;
    runAuditFn: typeof runAudit;
}): Promise<void> {
    const mode = auditModeFor({ parsed });
    await runAuditFn({
        repoRoot: ctx.repoRoot,
        mode,
        presentation: ctx.presentation,
        ...(parsed.base === undefined ? {} : { base: parsed.base }),
        ...(ctx.files === undefined ? {} : { selection: ctx.files }),
    });
}

/** Resolve the node formatter for the timing line, defaulting when config is unreadable. */
async function resolvedNodeFormatter({ repoRoot }: { repoRoot: string }): Promise<NodeFormatter> {
    try {
        return (await loadConfig({ repoRoot })).formatter ?? DEFAULT_NODE_FORMATTER;
    } catch {
        return DEFAULT_NODE_FORMATTER;
    }
}

/** The timing sink and its optional diagnostics sink for one gate run. */
async function gateTiming({
    capture,
    repoRoot,
    env,
    timingIdentityFn,
    nodeFormatterFn,
}: {
    capture: TimedRunCapture;
    repoRoot: string;
    env: Environment;
    timingIdentityFn: typeof timingIdentityFor;
    nodeFormatterFn: typeof resolvedNodeFormatter;
}): Promise<{
    diagnostics: ((line: string) => void) | undefined;
    sink: Timings | undefined;
}> {
    const diagnostics = capture.diagnostics;
    if (diagnostics === undefined) {
        return { diagnostics, sink: undefined };
    }
    const identity = await timingIdentityFn({ repoRoot, env });
    const formatters: ResolvedFormatters = {
        ...RESOLVED_FORMATTERS,
        node: await nodeFormatterFn({ repoRoot }),
    };
    return {
        diagnostics,
        sink: timingsSinkFor({
            diagnostics,
            identity,
            formatters,
        }),
    };
}

/** One timed run's captured channel lines and verdict, saved as its record. */
interface TimedRunCapture {
    /** Stderr sink: forwards each timing line and keeps it; absent when untimed. */
    diagnostics?: (line: string) => void;
    /** Stdout sink: forwards the verdict line and keeps it when timed. */
    printFn: (line: string) => void;
    /** Write the kept lines to the run record, reporting a failure as a notice. */
    save: () => Promise<void>;
}

/** The untimed counterpart: stdout passes straight through and nothing is kept. */
function untimedCapture(io: CliIo): TimedRunCapture {
    return {
        printFn: io.print,
        save: async () => undefined,
    };
}

function timedRunCapture({
    io,
    saveRunRecordFn,
    cacheDir,
    verb,
}: {
    io: CliIo;
    saveRunRecordFn: typeof saveRunRecord;
    cacheDir: string;
    verb: ResultVerb;
}): TimedRunCapture {
    const timingLines: string[] = [];
    const printedLines: string[] = [];
    return {
        diagnostics: (line) => {
            timingLines.push(line);
            io.error(line);
        },
        printFn: (line) => {
            printedLines.push(line);
            io.print(line);
        },
        async save() {
            const text = [...timingLines, ...printedLines].map((line) => `${line}\n`).join("");
            try {
                await saveRunRecordFn({ dir: cacheDir, verb, text });
            } catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                io.error(`defined: could not write run record: ${message}`);
            }
        },
    };
}

/**
 * Execute one parsed result or explain command end to end.
 *
 * @param parsed The parsed command.
 * @param io The stdout/stderr sinks.
 * @param deps Injectable capabilities; production passes none.
 */
export async function runParsed(
    parsed: ParsedCommand,
    io: CliIo,
    deps: RunParsedDeps = {},
): Promise<void> {
    return runParsedWithPorts(parsed, io, resolveRunParsedDeps(deps));
}

/** Dispatch explain, reflect and audit; return the result verb otherwise. */
async function runReportVerb({
    parsed,
    ctx,
    runExplainFn,
    runReflectFn,
    runAuditFn,
}: {
    parsed: ParsedCommand;
    ctx: RunContext;
    runExplainFn: typeof runExplain;
    runReflectFn: typeof runReflect;
    runAuditFn: typeof runAudit;
}): Promise<ResultVerb | undefined> {
    if (ctx.verb === "explain") {
        await runExplainFn({ topic: parsed.topic!, repoRoot: ctx.repoRoot });
        return undefined;
    }
    if (ctx.verb === "reflect") {
        await runReflectCommand({
            parsed,
            repoRoot: ctx.repoRoot,
            runReflectFn,
        });
        return undefined;
    }
    if (ctx.verb === "audit") {
        await runAuditCommand({ parsed, ctx, runAuditFn });
        return undefined;
    }
    return ctx.verb;
}

async function runParsedWithPorts(
    parsed: ParsedCommand,
    io: CliIo,
    {
        process,
        env,
        createContextFn,
        prepareRunFn,
        timingIdentityFn,
        nodeFormatterFn,
        runGateFn,
        acquireLockFn,
        runExplainFn,
        runReflectFn,
        runAuditFn,
        saveRunRecordFn,
        cacheDir,
    }: ResolvedRunParsedDeps,
): Promise<void> {
    const ctx = await createContextFn(parsed, process);
    if (ctx === undefined) {
        return;
    }
    const verb = await runReportVerb({
        parsed,
        ctx,
        runExplainFn,
        runReflectFn,
        runAuditFn,
    });
    if (verb === undefined) {
        return;
    }
    // `main` owns the timings sink so the work before `runGate` (the ratchet
    // and the inventory) is accounted for on the same channel as the passes.
    // A timed run also keeps its channel lines and verdict for `reflect`.
    const capture = ctx.timings
        ? timedRunCapture({ io, saveRunRecordFn, cacheDir, verb })
        : untimedCapture(io);
    const { diagnostics, sink } = await gateTiming({
        capture,
        repoRoot: ctx.repoRoot,
        env,
        timingIdentityFn,
        nodeFormatterFn,
    });
    // The ratchet compares the base revision's config with the working tree,
    // so every result verb opens it before any step runs. A missing base is a
    // blocked run, never a silent skip: otherwise a shallow checkout would
    // disable the anti-weakening guard without saying so.
    const prepared = await prepareRunFn({
        repoRoot: ctx.repoRoot,
        env: env.all(),
        ...(ctx.files === undefined ? {} : { selection: ctx.files }),
        timings: sink,
    });
    if (prepared.kind !== "ready") {
        failPreparation({
            prepared,
            presentation: ctx.presentation,
            io,
            process,
        });
        return;
    }
    const { session, files, reviewFiles } = prepared;
    // A cancellation (Ctrl-C / SIGTERM) stops pending steps and kills running
    // children through the runner's AbortSignal (#70); the gate then reports and
    // exits non-zero rather than dying mid-run.
    const controller = new AbortController();
    const onSignal = (): void => controller.abort();
    process.onSignal({ signal: "SIGINT", listener: onSignal });
    process.onSignal({ signal: "SIGTERM", listener: onSignal });
    // Serialise comply runs per checkout (#75): the lock is held across
    // bootstrap, repair and verification, so a second invocation on this
    // checkout reports busy rather than racing the same files. Read-only verify
    // and scan take no lock. A busy result is already printed, with the exit code set,
    // so there is nothing to release.
    let lock: LockHandle | undefined;
    let exitCode = 0;
    try {
        if (ctx.verb === "comply") {
            lock = await acquireLockFn({ repoRoot: ctx.repoRoot, files });
            if (lock === undefined) {
                return;
            }
        }
        await runGateFn({
            verb,
            repoRoot: ctx.repoRoot,
            files,
            ...reviewFilesInput(reviewFiles),
            presentation: ctx.presentation,
            diagnostics,
            timings: sink,
            signal: controller.signal,
            // Capture the exit code rather than letting runGate call
            // process.exit: that would skip this finally and strand the lock
            // (#75), so a failing run would block every run after it.
            deps: {
                exitFn: (code) => {
                    exitCode = code;
                },
                printFn: capture.printFn,
                ratchetNotices: session.notices,
            },
        });
    } finally {
        await session.dispose();
        lock?.release();
        process.offSignal({ signal: "SIGINT", listener: onSignal });
        process.offSignal({ signal: "SIGTERM", listener: onSignal });
    }
    await capture.save();
    // Set the exit code and let the event loop drain stdout naturally.
    // process.exit() would kill the process before a report larger than the
    // 64 KiB pipe buffer finishes writing, cutting the single JSON line
    // mid-string exactly when a repo has enough findings to matter. This also
    // keeps the lock-release ordering above intact (#75).
    process.setExitCode({ code: exitCode });
}

if (import.meta.main) {
    await main();
}

/**
 * The exact-optional-property spread for a file selection: an absent selection
 * is an absent key, never a present `undefined`. One home so every step wiring
 * agrees.
 */
export function reviewFilesInput(reviewFiles: readonly string[] | undefined): {
    reviewFiles?: readonly string[];
} {
    return reviewFiles === undefined ? {} : { reviewFiles };
}
