// steps/eslint.mts — lint the git-scoped JS/TS with a flat config.
//
// Tools:    the baked `eslint` for the house config (which must resolve the
//           baked plugins), or the repo's restored `eslint` for a repo-owned
//           config or a seeded gate-owned copy (their version and plugins) —
//           never a mix.
// Config:   standards/eslint.config.mjs, selected with --config when the
//           repo has no config of its own; its plugins resolve in-image. A
//           repo-owned eslint.config.* runs instead, and the house default is
//           written beside it as eslint.config.defined.mjs (example sidecar).
//           A repo that seeds `eslintConfig` gets the same house copy installed
//           at its root as a gate-owned file: it runs through the repo's ESLint
//           like its own command would, with no sidecar.
//           `.defined.json` "eslint": { "disable": true } switches the step off;
//           "eslint": { "complexityMax": N | false } tunes the house config's
//           cyclomatic-complexity ceiling; "eslint": { "cognitiveComplexityMax":
//           N | false } tunes the cognitive floor; "eslint": { "requireJsdoc":
//           false }
//           drops the documentation floor; "eslint": { "recommended": false }
//           drops the typescript-eslint recommended set. Each tunable is
//           forwarded as an env var.
// Fix:      --fix only. This is the repair pass (#65): the check runs once in
//           the authoritative no-fix verification pass, where a fix that leaves
//           findings can never read as success. --fix rewrites repo code (that
//           is what `comply` is for); the read-only `verify` pass never writes.
// No-fix:   runs against the shared /tmp scratch copy of the git scope, like
//           the node family, so a read-only verify cannot write into the repo.
// Skip:     no lintable tracked file, or the step is disabled by config.
//
// Scope is git's: trackedFiles filtered to the lintable extensions and passed
// to ESLint as explicit paths (--no-warn-ignored, so a config `ignores` match
// is a no-op rather than a warning). Output is requested as JSON so the notice
// can name a stable finding count instead of parsing a human formatter. The
// runner and notify sink are injected so tests need no host binaries and can
// capture the sidecar advisory.

import { join, posix, relative } from "node:path";

import {
    errored,
    failed,
    passed,
    skipped,
    type StepDiagnostic,
    type StepResult,
} from "../core/step-result.mts";
import { nodeClock, type Clock } from "../lib/adapters/clock.mts";
import { nodeEnv, type Environment } from "../lib/adapters/env.mts";
import { nodeFs, type FileSystem } from "../lib/adapters/fs.mts";
import { nodeProcess, type ProcessHost } from "../lib/adapters/process.mts";
import { resolveWorkingRoot, type Scratch } from "../lib/scratch.mts";
import { run, type CommandResult } from "../../lib/proc.mts";
import { outcomeLabel } from "../../lib/proc-result.mts";
import { boundedTail, boundText, outputBlock, TAIL_CHARS } from "../core/bounded-output.mts";
import { standardsPath, toolVersionsPath } from "../lib/config-path.mts";
import { loadConfig, type DefinedConfig, type LegacyMigration } from "../lib/config.mts";
import { baseCommit, baseFileInventory, baseTreeDir } from "../core/base-session.mts";
import {
    applyEslintMigrations,
    houseMigrations,
    migrationNotices,
    migrationStatusSuffix,
    type LocatedFinding,
} from "../core/eslint-migration.mts";
import {
    conflictingEslintConfigs,
    hasConsumerEslintConfig,
    SEEDED_ESLINT_FILES,
} from "../core/eslint-config.mts";
import { removeExample, writeExample } from "../lib/eslint-example.mts";
import { runWithLocalBin } from "../lib/node-packages.mts";
import { filterJsTsFiles } from "../core/js-files.mts";
import {
    createFileCache,
    hashFile,
    hashFileOr,
    partitionByHash,
    readTextFile,
    type FileCache,
} from "../lib/cache.mts";
import {
    identityHash,
    relativeImportSpecifiers,
    reportCacheMetric,
} from "../lib/cache-metrics.mts";

export interface EslintRunContext {
    /** Repair (fix) or authoritative verification (no-fix) — see comply #65. */
    mode: "fix" | "no-fix";
    /** Repo root the checkout was mounted at; scratch copies hang off it. */
    repoRoot: string;
    /** Shared scratch box (no-fix): one copy serves the write-capable steps. */
    scratch?: Scratch;
    /** Content-cache root (#68); caching is off when absent. */
    cacheDir?: string;
    /** Opt-in metric sink (`--timings`); metrics are silent without it. */
    notify?: (line: string) => void;
    /** Read-only verify only: the seeded eslintConfig files that differ from the gate copy. */
    eslintSeedDriftFiles?: readonly string[];
    /** Write-capable invocation: no-fix lints in the repo (comply). */
    repoWritable?: boolean;
}

type Runner = typeof run;

/** Extensions the house config lints; mirrors LINT_FILES in that config. */
export { JS_TS_EXTENSIONS as ESLINT_EXTENSIONS } from "../core/js-files.mts";

/** Which config a pass runs: the baked house default, the repo's own, or the
 * gate-owned copy the consumer seeded at its root. */
type ConfigKind = "house" | "repo" | "seeded";

/** The chosen config, or the policy error when the seed is shadowed. */
type ConfigChoice = { kind: ConfigKind } | { error: string };

const KIND_LABEL: Record<ConfigKind, string> = {
    house: "house config",
    repo: "repo config",
    seeded: "seeded config, seed eslintConfig",
};

/**
 * Decide which config governs the pass. A seeded copy wins over file
 * discovery, but a second root config name would shadow it in ESLint's fixed
 * lookup order — choosing for the consumer is not the gate's call, so that is
 * a policy error naming both.
 */
function chooseConfig({ config, files }: { config: DefinedConfig; files: string[] }): ConfigChoice {
    if (config.seed?.includes("eslintConfig") === true) {
        const conflicts = conflictingEslintConfigs({
            files,
            owned: "eslint.config.mjs",
        });
        if (conflicts.length > 0) {
            return {
                error: `eslint: seed names eslintConfig but ${conflicts.join(", ")} also exists — delete the extra config, or drop the token to keep your own`,
            };
        }
        return { kind: "seeded" };
    }
    return {
        kind: hasConsumerEslintConfig({ files }) ? "repo" : "house",
    };
}

/** Keep only the tracked files ESLint can parse (the house config's set). */
export function filterEslintFiles({ files }: { files: string[] }): string[] {
    return filterJsTsFiles({ files });
}

/**
 * Single-quote an argument for `sh -c` (the repo-config branch only): embed
 * each `'` as the classic close-escape-reopen sequence `'\''`. Exported for
 * tests — quoting is exactly where a silent character goes missing.
 */
export function shellQuote({ arg }: { arg: string }): string {
    return `'${arg.replaceAll("'", String.raw`'\''`)}'`;
}

function houseArgs({
    configPath,
    files,
    fix,
}: {
    configPath: string;
    files: string[];
    fix: boolean;
}): string[] {
    return [
        ...(fix ? ["--fix"] : []),
        "--config",
        configPath,
        "--format",
        "json",
        "--no-warn-ignored",
        "--concurrency",
        "auto",
        ...files,
    ];
}

function repoCommand({ files, fix }: { files: string[]; fix: boolean }): string {
    return ["eslint", ...(fix ? ["--fix"] : []), "--format", "json", "--no-warn-ignored", ...files]
        .map((file) => shellQuote({ arg: file }))
        .join(" ");
}

/**
 * Run ESLint for one pass. The house config goes through the baked binary (its
 * plugins live in-image); a repo-owned config — or the gate-owned copy a repo
 * seeded — goes through the repo's restored ESLint, so the consumer's version
 * and plugins resolve exactly as its own `eslint` command does.
 */
function invokeEslint({
    kind,
    configPath,
    files,
    fix,
    workingRoot,
    runner,
    env,
}: {
    kind: ConfigKind;
    configPath: string;
    files: string[];
    fix: boolean;
    workingRoot: string;
    runner: Runner;
    /** House-config override channel (complexity and docs doors); undefined inherits. */
    env?: NodeJS.ProcessEnv;
}): Promise<CommandResult> {
    if (kind === "house") {
        return runner({
            cmd: "eslint",
            args: houseArgs({ configPath, files, fix }),
            cwd: workingRoot,
            env,
        });
    }
    return runWithLocalBin({
        runner,
        packageDir: workingRoot,
        workingRoot,
        command: repoCommand({ files, fix }),
        env,
    });
}

interface EslintMessage {
    severity?: unknown;
    ruleId?: unknown;
    line?: unknown;
    column?: unknown;
    message?: unknown;
}

interface EslintFileResult {
    filePath?: unknown;
    messages?: unknown;
}

/** One ESLint finding, carrying the location and text a consumer can act on. */
interface Finding {
    file: string;
    line: number;
    column: number;
    rule: string;
    message: string;
    /** The full source line at `line`; "" when the file cannot be read. */
    source: string;
}

/** A file's lines, or [] when it cannot be read (a stale path, a deleted file). */
function sourceLines({
    file,
    fs,
}: {
    file: string;
    fs: Pick<FileSystem, "readTextSync">;
}): string[] {
    try {
        return fs.readTextSync({ path: file }).split("\n");
    } catch {
        return [];
    }
}

function toFinding({
    file,
    lines,
    message,
}: {
    file: string;
    lines: readonly string[];
    message: EslintMessage;
}): Finding {
    const line = typeof message.line === "number" ? message.line : 0;
    return {
        file,
        line,
        column: typeof message.column === "number" ? message.column : 0,
        rule: typeof message.ruleId === "string" ? message.ruleId : "parse error",
        message: typeof message.message === "string" ? message.message : "",
        source: line > 0 ? (lines[line - 1] ?? "") : "",
    };
}

/** Error-severity findings from one ESLint file report. */
function fileFindings({
    raw,
    fs,
}: {
    raw: EslintFileResult;
    fs: Pick<FileSystem, "readTextSync">;
}): Finding[] {
    const file = raw?.filePath;
    const messages = raw?.messages;
    if (typeof file !== "string" || !Array.isArray(messages)) {
        return [];
    }
    const failures = (messages as EslintMessage[]).filter((message) => message?.severity === 2);
    if (failures.length === 0) {
        return [];
    }
    const lines = sourceLines({ file, fs });
    return failures.map((message) => toFinding({ file, lines, message }));
}

/** Error-severity findings from ESLint's JSON output, or undefined when unparseable. */
function parsedFindings({
    stdout,
    fs,
}: {
    stdout: string;
    fs: Pick<FileSystem, "readTextSync">;
}): Finding[] | undefined {
    let parsed: unknown;
    try {
        parsed = JSON.parse(stdout);
    } catch {
        return undefined;
    }
    if (!Array.isArray(parsed)) {
        return undefined;
    }
    return (parsed as EslintFileResult[]).flatMap((raw) => fileFindings({ raw, fs }));
}

/** Error-severity messages from ESLint's JSON output; [] when unparseable. */
function parseFindings({
    stdout,
    fs,
}: {
    stdout: string;
    fs: Pick<FileSystem, "readTextSync">;
}): Finding[] {
    return parsedFindings({ stdout, fs }) ?? [];
}

/** Every finding as a repo-relative diagnostic (complete, never truncated). */
function findingsToDiagnostics({
    findings,
    workingRoot,
}: {
    findings: Finding[];
    workingRoot: string;
}): Array<StepDiagnostic & { file: string }> {
    return findings.map((finding) => ({
        kind: "finding",
        file: relative(workingRoot, finding.file),
        line: finding.line,
        column: finding.column,
        rule: finding.rule,
        message: finding.message,
        ...(finding.source === "" ? {} : { source: finding.source }),
    }));
}

/**
 * Group this run's diagnostics by repo-relative file path, so each file's
 * verdict can be cached under its own content hash (#68). Keyed the same way
 * as the step's file list; a file with no findings simply has no entry.
 */
function groupDiagnostics({
    findings,
    workingRoot,
}: {
    findings: Finding[];
    workingRoot: string;
}): Map<string, StepDiagnostic[]> {
    const byFile = new Map<string, StepDiagnostic[]>();
    for (const diagnostic of findingsToDiagnostics({ findings, workingRoot })) {
        const existing = byFile.get(diagnostic.file);
        if (existing === undefined) {
            byFile.set(diagnostic.file, [diagnostic]);
        } else {
            existing.push(diagnostic);
        }
    }
    return byFile;
}

/** Output markers Node prints when V8 exhausts its heap. */
const HEAP_MARKERS = [/heap out of memory/iu, /Last few GCs/u, /Reached heap limit/iu];

/** The first exit code that encodes a terminating signal (128 + signum). */
const SIGNAL_EXIT_FLOOR = 128;

/**
 * Why a run produced no lint verdict — timeout, cancellation, signal, or an
 * abort exit such as 134/137 — or undefined for a plain non-zero exit the tool
 * uses for its own verdict (the config/parse path). The shared outcome label
 * keeps a capped run's "output truncated" marker.
 */
function crashReason({ result }: { result: CommandResult }): string | undefined {
    const plainExit =
        result.timedOut === false &&
        result.cancelled === false &&
        result.signal === null &&
        result.status !== null &&
        result.status >= 1 &&
        result.status < SIGNAL_EXIT_FLOOR;
    if (plainExit) {
        return undefined;
    }
    // A plain zero exit never reaches here: the callers route 0 to a pass.
    const label = outcomeLabel({ result });
    const heap = HEAP_MARKERS.some((marker) => marker.test(outputBlock({ result })));
    return heap ? `${label}, heap exhausted` : label;
}

/** The first output line naming an error type, where a config crash puts it. */
function firstErrorLine({ result }: { result: CommandResult }): string | undefined {
    return outputBlock({ result })
        .split("\n")
        .map((line) => line.trim())
        .find((line) => /^[A-Za-z]*Error\b/u.test(line));
}

/**
 * The bounded output detail for a config/parse failure: the error line when one
 * is present (eslint prints a stack that hides it from a tail), else the tail.
 */
function configDetail({ result }: { result: CommandResult }): string {
    const errorLine = firstErrorLine({ result });
    if (errorLine !== undefined) {
        return boundText({ text: errorLine });
    }
    return boundedTail({ result });
}

/** The last output line naming heap exhaustion, when the output has one. */
function heapLine({ result }: { result: CommandResult }): string | undefined {
    return outputBlock({ result })
        .split("\n")
        .map((line) => line.trim())
        .reverse()
        .find((line) => HEAP_MARKERS.some((marker) => marker.test(line)));
}

/**
 * The bounded output detail for a crash: the last lines, anchored on the heap
 * line when the marker falls outside the window (Node prints its stack after).
 */
function crashDetail({ result }: { result: CommandResult }): string {
    const heap = heapLine({ result });
    const tail = boundedTail({ result });
    if (heap === undefined || tail.includes(heap)) {
        return tail;
    }
    const prefix = `${heap} | `;
    const budget = TAIL_CHARS - prefix.length - 3;
    if (budget <= 0) {
        return boundText({ text: `${prefix}${tail}` });
    }
    const kept = tail.length <= budget ? tail : `...${tail.slice(-budget)}`;
    return boundText({ text: `${prefix}${kept}` });
}

/**
 * Fix-mode-only sidecar management: with a repo config, write/refresh the
 * house example beside it; without one, remove a stale example. A seeded
 * config is the gate's own copy, so it never gets the example. A read-only
 * verify never writes. The sidecar's lifecycle lives in lib/eslint-example.mts,
 * shared with bootstrap (a repair may have deleted the config since — #62).
 */
async function manageExample({
    mode,
    kind,
    workingRoot,
    fs,
    process,
}: {
    mode: EslintRunContext["mode"];
    kind: ConfigKind;
    workingRoot: string;
    fs: Pick<FileSystem, "readText">;
    process: Pick<ProcessHost, "writeStderrLine">;
}): Promise<void> {
    if (mode !== "fix") {
        return;
    }
    if (kind === "repo") {
        const desired = await fs.readText({
            path: standardsPath({ name: "eslint.config.mjs" }),
        });
        await writeExample({
            workingRoot,
            desired,
            notify: (line) => process.writeStderrLine({ line }),
        });
        return;
    }
    await removeExample({ workingRoot });
}

/**
 * Set an env override when the config value is defined, mapping it to its
 * string form; a defined value of `false` still counts (it means "off").
 */
function setOverride<T>(
    overrides: Record<string, string>,
    name: string,
    value: T | undefined,
    toEnv: (value: T) => string,
): void {
    if (value !== undefined) {
        overrides[name] = toEnv(value);
    }
}

/**
 * The house config's overrides as an env overlay: `.defined.json`
 * "eslint": { "complexityMax": N | false } forwarded as
 * DEFINED_ESLINT_COMPLEXITY_MAX,
 * "eslint": { "cognitiveComplexityMax": N | false } forwarded as
 * DEFINED_ESLINT_COGNITIVE_MAX,
 * "eslint": { "requireJsdoc": false } forwarded as
 * DEFINED_ESLINT_REQUIRE_JSDOC, and "eslint": { "recommended": false }
 * forwarded as DEFINED_ESLINT_RECOMMENDED (a baked config cannot read the
 * repo). Undefined when none is set — the baked config keeps its own defaults;
 * a repo-owned config governs itself and must not see any of them.
 */
function houseConfigEnv(
    config: DefinedConfig,
    env: Pick<Environment, "all">,
): NodeJS.ProcessEnv | undefined {
    const eslint = config.eslint;
    if (eslint === undefined) {
        return undefined;
    }
    const overrides: Record<string, string> = {};
    setOverride(overrides, "DEFINED_ESLINT_COMPLEXITY_MAX", eslint.complexityMax, (max) =>
        max === false ? "off" : String(max),
    );
    setOverride(overrides, "DEFINED_ESLINT_COGNITIVE_MAX", eslint.cognitiveComplexityMax, (max) =>
        max === false ? "off" : String(max),
    );
    setOverride(overrides, "DEFINED_ESLINT_REQUIRE_JSDOC", eslint.requireJsdoc, (value) =>
        value ? "on" : "off",
    );
    setOverride(overrides, "DEFINED_ESLINT_RECOMMENDED", eslint.recommended, (value) =>
        value ? "on" : "off",
    );
    if (Object.keys(overrides).length === 0) {
        return undefined;
    }
    return { ...env.all(), ...overrides };
}

/**
 * Cache the verdict an `eslint --fix` run just produced, keyed by the file's
 * post-fix bytes so the no-fix pass can reuse it without linting the same file
 * twice. An unparseable report or an exit-1 report with no findings records
 * nothing, so verification reruns and reports the failure rather than trusting
 * repair.
 */
function recordRepairVerdicts({
    fix,
    files,
    workingRoot,
    cache,
    fs,
}: {
    fix: CommandResult;
    files: string[];
    workingRoot: string;
    cache: FileCache<StepDiagnostic[]> | undefined;
    fs: Pick<FileSystem, "readTextSync">;
}): void {
    if (cache === undefined) {
        return;
    }
    const findings = fix.status === 0 ? [] : parsedFindings({ stdout: fix.stdout, fs });
    if (findings === undefined || (fix.status === 1 && findings.length === 0)) {
        return;
    }
    const byFile = groupDiagnostics({ findings, workingRoot });
    let recorded = 0;
    for (const file of files) {
        const hash = hashFile({ path: join(workingRoot, file) });
        if (hash === undefined) {
            continue;
        }
        cache.record({ path: file, hash }, byFile.get(file) ?? []);
        recorded += 1;
    }
    if (recorded > 0) {
        cache.flush();
    }
}

/**
 * The repair pass: run `eslint --fix` and report only a real execution error.
 * Exit 1 means findings were left unfixed — verification reports them — so it
 * is not a failure here; any other non-zero is a crash or config error and is.
 * The post-fix per-file verdict is recorded in the content cache so the
 * authoritative no-fix pass reuses it instead of linting the same files again.
 */
async function repairEslint({
    kind,
    configPath,
    files,
    workingRoot,
    runner,
    env,
    cache,
    fs,
}: {
    kind: ConfigKind;
    configPath: string;
    files: string[];
    workingRoot: string;
    runner: Runner;
    env?: NodeJS.ProcessEnv;
    cache?: FileCache<StepDiagnostic[]>;
    fs: Pick<FileSystem, "readTextSync">;
}): Promise<StepResult> {
    if (files.length === 0) {
        return passed({
            notice: `eslint: fixed 0 file(s) (${KIND_LABEL[kind]})`,
        });
    }
    const fix = await invokeEslint({
        kind,
        configPath,
        files,
        fix: true,
        workingRoot,
        runner,
        env,
    });
    if (fix.status !== 0 && fix.status !== 1) {
        const crash = crashReason({ result: fix });
        const cause =
            crash === undefined
                ? `config/parse error: ${configDetail({ result: fix })}`
                : `crashed (${crash}); last output: ${crashDetail({ result: fix })}`;
        return errored({
            message: `eslint: fix failed (${KIND_LABEL[kind]}): ${cause}`,
        });
    }
    recordRepairVerdicts({ fix, files, workingRoot, cache, fs });
    return passed({
        notice: `eslint: fixed ${files.length} file(s) (${KIND_LABEL[kind]})`,
    });
}

/**
 * Lint the repo's git-scoped JS/TS. Skips when the step is disabled or nothing
 * is lintable; otherwise runs the repo's config when present, else the baked
 * house config, and reports on a final no-fix pass.
 */
export async function runEslintStep(input: EslintStepInput): Promise<StepResult> {
    return runEslintStepWithPorts({
        ...input,
        fs: input.fs ?? nodeFs,
        env: input.env ?? nodeEnv,
        clock: input.clock ?? nodeClock,
        process: input.process ?? nodeProcess,
    });
}

interface EslintStepInput {
    ctx: EslintRunContext;
    /** The content-check scope: the files eslint reports on. */
    trackedFiles: string[];
    /** The whole git inventory: working copy and consumer-config probe. */
    scratchFiles?: string[];
    runner?: Runner;
    fs?: Pick<FileSystem, "readText" | "readTextSync">;
    env?: Pick<Environment, "all">;
    clock?: Pick<Clock, "todayIso">;
    process?: Pick<ProcessHost, "writeStderrLine">;
}

async function runEslintStepWithPorts({
    ctx,
    trackedFiles,
    scratchFiles = trackedFiles,
    runner = run,
    fs,
    env,
    clock,
    process,
}: {
    ctx: EslintRunContext;
    trackedFiles: string[];
    scratchFiles?: string[];
    runner?: Runner;
    fs: Pick<FileSystem, "readText" | "readTextSync">;
    env: Pick<Environment, "all">;
    clock: Pick<Clock, "todayIso">;
    process: Pick<ProcessHost, "writeStderrLine">;
}): Promise<StepResult> {
    const prepared = await prepareEslint({
        ctx,
        trackedFiles,
        scratchFiles,
        fs,
        process,
    });
    if ("result" in prepared) {
        return prepared.result;
    }
    const { config, files, kind, workingRoot, inventory } = prepared;
    const configPath = standardsPath({ name: "eslint.config.mjs" });
    const houseEnv = kind === "repo" ? undefined : houseConfigEnv(config, env);
    // Repair (#65): mutate only — eslint --fix. The lint check is the single
    // authoritative no-fix pass; a fix that leaves findings is caught there.
    // Files with a cached clean verdict skip repair under the same identity;
    // repair records post-fix verdicts so verification does not lint them again.
    if (ctx.mode === "fix") {
        const cache = eslintFileCache({
            ctx,
            kind,
            config,
            workingRoot,
            inventory,
        });
        return repairEslint({
            kind,
            configPath,
            files: uncleanEslintFiles({ files, workingRoot, cache }),
            workingRoot,
            runner,
            env: houseEnv,
            cache,
            fs,
        });
    }
    // Verification: one authoritative lint, per-file cached where the house
    // config lets it (#68). A narrowed `--files` scope cannot prove a migration
    // is stale, so it judges only the base's own findings.
    return verifyPreparedEslint({
        ctx,
        kind,
        config,
        configPath,
        files,
        workingRoot,
        inventory,
        runner,
        env: houseEnv,
        fs,
        today: clock.todayIso(),
        scope:
            files.length >= filterEslintFiles({ files: scratchFiles }).length
                ? "whole"
                : "narrowed",
    });
}

/**
 * Run the authoritative no-fix lint. A drifted or absent seeded config is
 * previewed with the baked house config: the working-tree seed no longer
 * carries the gate's rules, and read-only verify must still judge the new pin.
 */
async function verifyPreparedEslint({ ctx, kind, ...pass }: VerifyPass): Promise<StepResult> {
    const driftFiles = ctx.eslintSeedDriftFiles ?? [];
    const preview = kind === "seeded" && driftFiles.length > 0;
    const result = await verifyEslint({
        ...pass,
        ctx,
        kind: preview ? "house" : kind,
    });
    if (!preview) {
        return result;
    }
    return {
        ...result,
        notices: [
            ...(result.notices ?? []),
            {
                kind: "preview",
                message: `eslint: seed eslintConfig (${driftFiles.join(", ")}) differs from the gate copy — previewed with the baked house config (run comply to restore)`,
            },
        ],
    };
}

/** The active config, scope and working root for one pass. */
interface PreparedEslint {
    config: DefinedConfig;
    files: string[];
    kind: ConfigKind;
    workingRoot: string;
    /** The whole git inventory, used to prune the content cache to live paths. */
    inventory: string[];
}

/**
 * Resolve the pass: a skipped step, a config policy error, or the active
 * config, lintable scope and working root. Every early exit is one place so
 * the entry point reads as the pass it runs.
 */
async function prepareEslint({
    ctx,
    trackedFiles,
    scratchFiles,
    fs,
    process,
}: {
    ctx: EslintRunContext;
    trackedFiles: string[];
    scratchFiles: string[];
    fs: Pick<FileSystem, "readText">;
    process: Pick<ProcessHost, "writeStderrLine">;
}): Promise<PreparedEslint | { result: StepResult }> {
    const config = await loadConfig({ repoRoot: ctx.repoRoot, fs });
    if (config.eslint?.disable === true) {
        return {
            result: skipped({ notice: "eslint: disabled by .defined.json" }),
        };
    }
    const files = filterEslintFiles({ files: trackedFiles });
    if (files.length === 0) {
        return {
            result: skipped({ notice: "eslint: no tracked JS/TS files" }),
        };
    }
    const choice = chooseConfig({ config, files: scratchFiles });
    if ("error" in choice) {
        return { result: errored({ message: choice.error }) };
    }
    const workingRoot = resolveWorkingRoot({
        mode: ctx.mode,
        repoRoot: ctx.repoRoot,
        scratch: ctx.scratch,
        files: scratchFiles,
        target: ctx.repoWritable === true ? "repo" : undefined,
    });
    await manageExample({
        mode: ctx.mode,
        kind: choice.kind,
        workingRoot,
        fs,
        process,
    });
    return {
        config,
        files,
        kind: choice.kind,
        workingRoot,
        inventory: scratchFiles,
    };
}

/**
 * The authoritative no-fix lint. With the house config unchanged files are
 * served from the content cache and only misses reach eslint (#68); the merge
 * is in file order so cached and uncached verdicts agree. Caching off (a
 * repo-owned config, or no cache dir) falls back to one whole-scope lint.
 */
async function verifyEslint(pass: VerifyPass): Promise<StepResult> {
    const migrations =
        pass.kind === "repo" ? [] : houseMigrations(pass.config.legacyCodebase?.migrations);
    const base = await baseTreeFindings({
        enabled: migrations.length > 0,
        configPath: pass.configPath,
        config: pass.config,
        cacheDir: pass.ctx.cacheDir,
        runner: pass.runner,
        env: pass.env,
        fs: pass.fs,
    });
    if ("failure" in base) {
        return base.failure;
    }
    const cache = eslintFileCache({
        ctx: pass.ctx,
        kind: pass.kind,
        config: pass.config,
        workingRoot: pass.workingRoot,
        inventory: pass.inventory,
    });
    const run = { ...pass, baseFindings: base.findings, migrations };
    return cache === undefined ? verifyWholeRun({ run }) : verifyCachedRun({ run, cache });
}

/** One authoritative verify pass, with the base set already derived. */
interface VerifyPass {
    ctx: EslintRunContext;
    kind: ConfigKind;
    config: DefinedConfig;
    configPath: string;
    files: string[];
    workingRoot: string;
    inventory: string[];
    runner: Runner;
    env?: NodeJS.ProcessEnv;
    fs: Pick<FileSystem, "readTextSync">;
    today: string;
    scope: "whole" | "narrowed";
}

/** A verify pass plus the base findings and house migrations it applies. */
interface VerifyRun extends VerifyPass {
    baseFindings: StepDiagnostic[];
    migrations: readonly LegacyMigration[];
}

/** Render one run's findings and migration verdicts as a step result. */
function verdict({
    run,
    diagnostics,
    counts,
}: {
    run: VerifyRun;
    diagnostics: StepDiagnostic[];
    counts: string;
}): StepResult {
    return concludeEslint({
        diagnostics,
        baseFindings: run.baseFindings,
        migrations: run.migrations,
        today: run.today,
        scope: run.scope,
        label: KIND_LABEL[run.kind],
        counts,
        scopeSize: run.files.length,
    });
}

/** The whole-scope (uncached) lint. */
async function verifyWholeRun({ run }: { run: VerifyRun }): Promise<StepResult> {
    const check = await invokeEslint({
        kind: run.kind,
        configPath: run.configPath,
        files: run.files,
        fix: false,
        workingRoot: run.workingRoot,
        runner: run.runner,
        env: run.env,
    });
    if (check.status !== 0 && check.status !== 1) {
        return lintFailure({
            check,
            kind: run.kind,
            workingRoot: run.workingRoot,
            fs: run.fs,
        });
    }
    const findings = check.status === 0 ? [] : parseFindings({ stdout: check.stdout, fs: run.fs });
    if (check.status === 1 && findings.length === 0) {
        return lintFailure({
            check,
            kind: run.kind,
            workingRoot: run.workingRoot,
            fs: run.fs,
        });
    }
    return verdict({
        run,
        diagnostics: findingsToDiagnostics({
            findings,
            workingRoot: run.workingRoot,
        }),
        counts: "",
    });
}

/** The content-cached lint: misses reach eslint, hits are merged in order. */
async function verifyCachedRun({
    run,
    cache,
}: {
    run: VerifyRun;
    cache: FileCache<StepDiagnostic[]>;
}): Promise<StepResult> {
    const { cached, missing, hashes } = partitionByHash<StepDiagnostic[]>({
        paths: run.files,
        workingRoot: run.workingRoot,
        cache,
    });
    if (missing.length > 0) {
        const check = await invokeEslint({
            kind: run.kind,
            configPath: run.configPath,
            files: missing,
            fix: false,
            workingRoot: run.workingRoot,
            runner: run.runner,
            env: run.env,
        });
        const failure = collectFindings({
            check,
            kind: run.kind,
            workingRoot: run.workingRoot,
            cache,
            hashes,
            missing,
            verdicts: cached,
            fs: run.fs,
        });
        if (failure !== undefined) {
            return failure;
        }
    }
    cache.flush();
    reportCacheMetric({ notify: run.ctx.notify, step: "eslint", cache });
    return verdict({
        run,
        diagnostics: run.files.flatMap((file) => cached.get(file) ?? []),
        counts: `; ${cache.hits} cached, ${missing.length} checked`,
    });
}

const BASE_TREE_ENTRY = { path: ".", hash: "base-tree" };

/** The base-tree verdict cache, keyed by base commit, tool pin, rules and policy. */
function baseTreeCache({
    cacheDir,
    configPath,
    config,
}: {
    cacheDir: string | undefined;
    configPath: string;
    config: DefinedConfig;
}): FileCache<StepDiagnostic[]> | undefined {
    const commit = baseCommit();
    if (cacheDir === undefined || commit === null) {
        return undefined;
    }
    return createFileCache<StepDiagnostic[]>({
        dir: cacheDir,
        step: "eslint-base",
        inventory: [BASE_TREE_ENTRY.path],
        identity: identityHash({
            parts: {
                step: "eslint-base",
                base: commit,
                tool: hashFile({ path: toolVersionsPath() }) ?? "unknown",
                config: hashFile({ path: configPath }) ?? "unknown",
                rule: houseRulesHash(),
                complexity: complexityEnvValue(config),
                cognitive: cognitiveEnvValue(config),
                requireJsdoc: jsdocEnvValue(config),
                recommended: recommendedEnvValue(config),
            },
        }),
    });
}

/** The base tree's lintable files, or undefined when there is nothing to lint. */
function baseTreeScope(): { dir: string; files: string[] } | undefined {
    const dir = baseTreeDir();
    const inventory = baseFileInventory();
    if (dir === null || inventory === null) {
        return undefined;
    }
    const files = filterEslintFiles({ files: [...inventory] });
    return files.length === 0 ? undefined : { dir, files };
}

/** Record and persist one base-tree verdict, if a cache is active. */
function cacheBaseTree(
    cache: FileCache<StepDiagnostic[]> | undefined,
    diagnostics: StepDiagnostic[],
): void {
    if (cache === undefined) {
        return;
    }
    cache.record(BASE_TREE_ENTRY, diagnostics);
    cache.flush();
}

async function baseTreeFindings({
    enabled,
    configPath,
    config,
    cacheDir,
    runner,
    env,
    fs,
}: {
    enabled: boolean;
    configPath: string;
    config: DefinedConfig;
    cacheDir?: string;
    runner: Runner;
    env?: NodeJS.ProcessEnv;
    fs: Pick<FileSystem, "readTextSync">;
}): Promise<{ findings: StepDiagnostic[] } | { failure: StepResult }> {
    if (!enabled) {
        return { findings: [] };
    }
    const scope = baseTreeScope();
    if (scope === undefined) {
        return { findings: [] };
    }
    const cache = baseTreeCache({ cacheDir, configPath, config });
    const cached = cache?.lookup(BASE_TREE_ENTRY);
    if (cached !== undefined) {
        return { findings: cached };
    }
    // The same baked config that judges the working tree derives the legacy
    // set: a seeded consumer still stages a gate-owned rule, and a repo-owned
    // config never reaches here (it governs itself).
    const check = await runner({
        cmd: "eslint",
        args: houseArgs({ configPath, files: scope.files, fix: false }),
        cwd: scope.dir,
        env,
    });
    if (check.status === 0) {
        cacheBaseTree(cache, []);
        return { findings: [] };
    }
    const findings = check.status === 1 ? parseFindings({ stdout: check.stdout, fs }) : [];
    if (check.status !== 1 || findings.length === 0) {
        return {
            failure: errored({
                message: `eslint: base-tree lint failed (migration set): ${configDetail({
                    result: check,
                })}`,
            }),
        };
    }
    const diagnostics = findingsToDiagnostics({
        findings,
        workingRoot: scope.dir,
    });
    cacheBaseTree(cache, diagnostics);
    return { findings: diagnostics };
}

/** A diagnostic always carries the fields a finding key needs. */
function locatedFindings(diagnostics: readonly StepDiagnostic[]): LocatedFinding[] {
    return diagnostics.map((diagnostic) => ({
        file: diagnostic.file ?? "",
        line: diagnostic.line ?? 0,
        column: diagnostic.column ?? 0,
        rule: diagnostic.rule ?? "eslint",
        message: diagnostic.message,
        text: diagnostic.source ?? "",
    }));
}

/** Apply the house migrations to the run's findings and render the verdict. */
function concludeEslint({
    diagnostics,
    baseFindings,
    migrations,
    today,
    scope,
    label,
    counts,
    scopeSize,
}: {
    diagnostics: StepDiagnostic[];
    baseFindings: StepDiagnostic[];
    migrations: readonly LegacyMigration[];
    today: string;
    scope: "whole" | "narrowed";
    label: string;
    counts: string;
    scopeSize: number;
}): StepResult {
    const outcome = applyEslintMigrations({
        findings: locatedFindings(diagnostics),
        baseFindings: locatedFindings(baseFindings),
        migrations,
        today,
        scope,
    });
    const stale: StepDiagnostic[] = outcome.stale.map((migration) => ({
        kind: "finding",
        file: ".defined.json",
        line: 0,
        column: 0,
        rule: "legacyCodebase",
        message: `stale migration ${migration.rule}: the working run has no base finding left — remove it from .defined.json`,
    }));
    const errors: StepDiagnostic[] = [
        ...outcome.findings.map(({ text, ...finding }) => ({
            kind: "finding" as const,
            ...finding,
            ...(text === "" ? {} : { source: text }),
        })),
        ...stale,
    ];
    const suffix = migrationStatusSuffix(outcome.statuses);
    const joined = suffix === "" ? "" : `; ${suffix}`;
    const notices = migrationNotices(outcome.statuses);
    const withNotices = notices.length > 0 ? { notices } : {};
    if (errors.length > 0) {
        return failed({
            notice: `eslint: ${errors.length} finding(s) (${label}${counts})${joined}`,
            ...withNotices,
            errors,
        });
    }
    return passed({
        notice: `eslint: ${scopeSize} file(s) clean (${label}${counts})${joined}`,
        ...withNotices,
    });
}

/**
 * Turn a partial lint run into per-file cache entries, returning a StepResult
 * only when the run is not a per-file verdict — a config/parse crash, or exit 1
 * with nothing parseable — in which case nothing is cached for the misses.
 */
function collectFindings({
    check,
    kind,
    workingRoot,
    cache,
    hashes,
    missing,
    verdicts,
    fs,
}: {
    check: CommandResult;
    kind: ConfigKind;
    workingRoot: string;
    cache: FileCache<StepDiagnostic[]>;
    hashes: Map<string, string>;
    missing: string[];
    verdicts: Map<string, StepDiagnostic[]>;
    fs: Pick<FileSystem, "readTextSync">;
}): StepResult | undefined {
    if (check.status !== 0 && check.status !== 1) {
        return lintFailure({ check, kind, workingRoot, fs });
    }
    const findings = check.status === 0 ? [] : parseFindings({ stdout: check.stdout, fs });
    if (check.status === 1 && findings.length === 0) {
        return lintFailure({ check, kind, workingRoot, fs });
    }
    const byFile = groupDiagnostics({ findings, workingRoot });
    for (const file of missing) {
        const hash = hashes.get(file);
        if (hash === undefined) {
            continue;
        }
        const diagnostics = byFile.get(file) ?? [];
        cache.record({ path: file, hash }, diagnostics);
        verdicts.set(file, diagnostics);
    }
    return undefined;
}

/**
 * The content-cache identity for a house-config pass: the tool pin, the config
 * and the rule module it imports, plus the `.defined.json` values the config
 * reads. Every input that can change a verdict is a part, so a change is a new
 * identity and no stale verdict survives it.
 */
export function eslintCacheIdentity({
    toolHash,
    configHash,
    ruleHash,
    config,
}: {
    toolHash: string;
    configHash: string;
    ruleHash: string;
    config: DefinedConfig;
}): string {
    return identityHash({
        parts: {
            step: "eslint",
            tool: toolHash,
            config: configHash,
            rule: ruleHash,
            // The only .defined.json inputs the house config reads, as the
            // same values it forwards: a change is a new identity.
            complexity: complexityEnvValue(config),
            cognitive: cognitiveEnvValue(config),
            requireJsdoc: jsdocEnvValue(config),
            recommended: recommendedEnvValue(config),
        },
    });
}

/** Files without a cached clean verdict; the repair pass reads and then records post-fix verdicts. */
function uncleanEslintFiles({
    files,
    workingRoot,
    cache,
}: {
    files: string[];
    workingRoot: string;
    cache: FileCache<StepDiagnostic[]> | undefined;
}): string[] {
    if (cache === undefined) {
        return files;
    }
    const { cached } = partitionByHash<StepDiagnostic[]>({
        paths: files,
        workingRoot,
        cache,
    });
    return files.filter((file) => {
        const verdict = cached.get(file);
        return verdict === undefined || verdict.length > 0;
    });
}

/**
 * The content cache for this pass: house or seeded config, keyed by its
 * respective identity. Undefined when caching is off (no cache dir), the repo
 * owns its config, or a seeded config reaches a relative import outside its
 * seeded files. The fix pass reads the same cache and records post-fix verdicts
 * so the no-fix pass does not lint the same files again.
 */
function eslintFileCache({
    ctx,
    kind,
    config,
    workingRoot,
    inventory,
}: {
    ctx: EslintRunContext;
    kind: ConfigKind;
    config: DefinedConfig;
    workingRoot: string;
    inventory: readonly string[];
}): FileCache<StepDiagnostic[]> | undefined {
    if (ctx.cacheDir === undefined || kind === "repo") {
        return undefined;
    }
    const identity =
        kind === "house"
            ? eslintCacheIdentity({
                  toolHash: hashFileOr({
                      path: toolVersionsPath(),
                      fallback: "unknown",
                  }),
                  configHash: hashFileOr({
                      path: standardsPath({ name: "eslint.config.mjs" }),
                      fallback: "unknown",
                  }),
                  ruleHash: houseRulesHash(),
                  config,
              })
            : seededEslintIdentity({ workingRoot, config });
    if (identity === undefined) {
        return undefined;
    }
    return createFileCache<StepDiagnostic[]>({
        dir: ctx.cacheDir,
        step: "eslint",
        identity,
        inventory,
    });
}

/** Root lockfile names that pin a consumer toolchain. */
const ROOT_LOCKFILES = ["package-lock.json", "yarn.lock", "pnpm-lock.yaml"] as const;

/**
 * The seeded-config identity: the seeded gate-owned files, the root package
 * manifest and lockfiles, and the `.defined.json` overrides the house config
 * reads. A relative import outside the seeded files cannot be keyed by bytes
 * alone, so it bypasses the cache (undefined).
 */
function seededEslintIdentity({
    workingRoot,
    config,
}: {
    workingRoot: string;
    config: DefinedConfig;
}): string | undefined {
    const seeded = new Set<string>(SEEDED_ESLINT_FILES);
    const configPath = join(workingRoot, "eslint.config.mjs");
    const content = readTextFile({ path: configPath });
    if (content === undefined) {
        return undefined;
    }
    const outside = relativeImportSpecifiers({ content }).some(
        (specifier) => !seeded.has(posix.normalize(specifier)),
    );
    if (outside) {
        return undefined;
    }
    const parts: Record<string, string> = {
        step: "eslint",
        kind: "seeded",
        tool: hashFileOr({ path: toolVersionsPath(), fallback: "unknown" }),
        complexity: complexityEnvValue(config),
        cognitive: cognitiveEnvValue(config),
        requireJsdoc: jsdocEnvValue(config),
        recommended: recommendedEnvValue(config),
        "package-json": hashFileOr({
            path: join(workingRoot, "package.json"),
            fallback: "missing",
        }),
    };
    for (const file of SEEDED_ESLINT_FILES) {
        parts[`seeded:${file}`] = hashFileOr({
            path: join(workingRoot, file),
            fallback: "missing",
        });
    }
    for (const lock of ROOT_LOCKFILES) {
        parts[`lockfile:${lock}`] = hashFileOr({
            path: join(workingRoot, lock),
            fallback: "missing",
        });
    }
    return identityHash({ parts });
}

/**
 * Every in-house sibling module the config imports. A module edit changes a
 * verdict while `eslint.config.mjs` stays byte-identical, so the cache identity
 * hashes all of them (#68).
 */
const HOUSE_RULE_MODULES = [
    "eslint-env.mjs",
    "cognitive-complexity.mjs",
    "no-boolean-flag.mjs",
    "duplicate-shapes.mjs",
    "regex-density.mjs",
    "ast-walk.mjs",
];

/** The combined content hash of the in-house rule modules. */
function houseRulesHash(): string {
    return identityHash({
        parts: Object.fromEntries(
            HOUSE_RULE_MODULES.map((name) => [
                name,
                hashFile({ path: standardsPath({ name }) }) ?? "unknown",
            ]),
        ),
    });
}

/** Effective complexityMax as the house config sees it ("default" when unset). */
function complexityEnvValue(config: DefinedConfig): string {
    const max = config.eslint?.complexityMax;
    if (max === undefined) {
        return "default";
    }
    return max === false ? "off" : String(max);
}

/** Effective cognitiveComplexityMax as the house config sees it. */
function cognitiveEnvValue(config: DefinedConfig): string {
    const max = config.eslint?.cognitiveComplexityMax;
    if (max === undefined) {
        return "default";
    }
    return max === false ? "off" : String(max);
}

/** Effective requireJsdoc as the house config sees it ("default" when unset). */
function jsdocEnvValue(config: DefinedConfig): string {
    const requireJsdoc = config.eslint?.requireJsdoc;
    if (requireJsdoc === undefined) {
        return "default";
    }
    return requireJsdoc ? "on" : "off";
}

/**
 * Effective recommended as the house config sees it ("default" when unset).
 */
function recommendedEnvValue(config: DefinedConfig): string {
    const recommended = config.eslint?.recommended;
    if (recommended === undefined) {
        return "default";
    }
    return recommended ? "on" : "off";
}

/**
 * Turn a non-zero ESLint run into a result: an execution problem (timeout,
 * signal, abort exit, or a genuine config/parse error) is an error naming a
 * bounded output tail, a lint run with findings is a fail carrying one
 * diagnostic per finding, and anything else is a fail naming the output.
 */
function lintFailure({
    check,
    kind,
    workingRoot,
    fs,
}: {
    check: CommandResult;
    kind: ConfigKind;
    workingRoot: string;
    fs: Pick<FileSystem, "readTextSync">;
}): StepResult {
    const label = KIND_LABEL[kind];
    const crash = crashReason({ result: check });
    if (check.status !== 1) {
        if (crash !== undefined) {
            return errored({
                message: `eslint: crashed (${label}): ${crash}; last output: ${crashDetail({
                    result: check,
                })}`,
            });
        }
        return errored({
            message: `eslint: config/parse error (${label}): ${configDetail({
                result: check,
            })}`,
        });
    }
    const findings = parseFindings({ stdout: check.stdout, fs });
    if (findings.length === 0) {
        return failed({
            notice: `eslint: lint failed (${label}): ${boundedTail({
                result: check,
            })}`,
        });
    }
    return failed({
        notice: `eslint: ${findings.length} finding(s) (${label})`,
        errors: findingsToDiagnostics({ findings, workingRoot }),
    });
}
