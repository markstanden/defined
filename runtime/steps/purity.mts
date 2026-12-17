// steps/purity.mts — opt-in purity and CQS contracts.
//
// One read-only pass over the repo's git scope, using the baked ESLint engine
// and parser with runtime/config/purity.config.mjs. The consumer's own ESLint
// config, ignores, rules, inline disable comments and restored dependencies are
// deliberately out of the loop: `.defined.json` "purity" is the only switch,
// and "eslint": { "disable": true } does not turn this check off.
//
// Public surface:
//   runPurityStep({ ctx, trackedFiles, reviewFiles, runner }) — skip, pass, fail
//     or error
//   purityVerdict({ result, selected, repoRoot }) — classify one ESLint run
//
// Fix mode skips the step: it is a policy check, never a repair pass. A missing
// declaration skips before any parser work. A stale selector, or one pointing
// outside the declared content scope, is an execution error, not a silent pass.
// A `scan --files` run judges exactly the named JS/TS files under the same
// declared policy; config selectors are validated against the whole inventory,
// because a review selection is not a content scope. Findings carry the stable
// rule id, file, line, column and an actionable message.

import { join, relative } from "node:path";

import { nodeClock, type Clock } from "../lib/adapters/clock.mts";
import { nodeEnv, type Environment } from "../lib/adapters/env.mts";
import { nodeFs, type FileSystem } from "../lib/adapters/fs.mts";
import {
    baseCommit,
    baseFileInventory,
    baseTreeDir,
} from "../lib/base-session.mts";
import {
    createFileCache,
    hashFileOr,
    partitionByHash,
    type FileCache,
} from "../lib/cache.mts";
import {
    identityHash,
    reportCacheMetric,
    sha256Hex,
} from "../lib/cache-metrics.mts";
import { gateConfigPath, toolVersionsPath } from "../lib/config-path.mts";
import {
    loadConfig,
    loadWorkingConfig,
    type DefinedConfig,
    type PurityConfig,
} from "../lib/config.mts";
import {
    applyMigrations,
    migrationNotices,
    migrationStatusSuffix,
    type LocatedFinding,
} from "../lib/finding-migrations.mts";
import { hasJsTsExtension } from "../lib/js-files.mts";
import { migrationsForRun } from "../lib/migrations.mts";
import {
    purityMigrations,
    isPurityMigration,
} from "../lib/purity-migration.mts";
import {
    compareStrings,
    hasPurityPolicy,
    purityPolicyJson,
    selectPurityPolicy,
    type PurityPolicy,
} from "../lib/purity.mts";
import {
    errored,
    failed,
    passed,
    skipped,
    type StepDiagnostic,
    type StepNotice,
    type StepResult,
} from "../lib/step-result.mts";
import { resolveScope } from "../lib/scope.mts";
import { run, type CommandResult } from "../../lib/proc.mts";

export interface PurityRunContext {
    /** Purity is a policy check: it runs in the no-fix verification pass only. */
    mode: "fix" | "no-fix";
    /** Repo root the checkout was mounted at. */
    repoRoot: string;
    /** Content-cache root (#68); caching is off when absent. */
    cacheDir?: string;
    /** Opt-in metric sink (`--timings`); metrics are silent without it. */
    notify?: (line: string) => void;
}

type Runner = typeof run;

/** The rule ids this step may report. */
export const PURITY_RULES = new Set([
    "defined/pure-module",
    "defined/cqs-command",
    "defined/cqs-query",
    "defined/cqs-targets",
    "defined/effect-adapter",
    "defined/adapter-surface",
    "defined/import-boundary",
]);

interface PurityMessage {
    ruleId?: unknown;
    severity?: unknown;
    fatal?: unknown;
    line?: unknown;
    column?: unknown;
    message?: unknown;
}

interface PurityFileResult {
    filePath?: unknown;
    messages?: unknown;
}

interface PurityFinding {
    file: string;
    line: number;
    column: number;
    rule: string;
    message: string;
    /** The full source line at `line`; "" when the file cannot be read. */
    source: string;
}

/** The sorted, deduped file list one run needs a verdict for. */
function selectedFiles(policy: PurityPolicy): string[] {
    return [...new Set([...policy.pure, ...Object.keys(policy.cqs)])].sort(
        compareStrings,
    );
}

/**
 * The files one run needs a verdict for: the policy's own files on a
 * whole-repository run, or the supported named files of a `scan --files`
 * selection.
 *
 * A declared effect frontier or boundary widens a whole-repository run to every
 * file it constrains, because the contract is about *no* undeclared use inside
 * that set — a policy-only selection could never prove it.
 */
function judgeFiles({
    policy,
    reviewFiles,
}: {
    policy: PurityPolicy;
    reviewFiles?: readonly string[];
}): string[] {
    if (reviewFiles !== undefined) {
        return [...new Set(reviewFiles)]
            .filter((file) => hasJsTsExtension({ file }))
            .sort(compareStrings);
    }
    const constrained = [
        ...(policy.effects?.scope ?? []),
        ...Object.keys(policy.boundaries ?? {}),
    ];
    if (constrained.length === 0) {
        return selectedFiles(policy);
    }
    return [...new Set([...selectedFiles(policy), ...constrained])].sort(
        compareStrings,
    );
}

/**
 * An empty judge list: a policy that selects nothing is a configuration error,
 * while a selection with no supported file is a clean skip, like shell and yaml
 * on a selection with none of their files.
 */
function emptyJudgeResult({
    reviewFiles,
}: {
    reviewFiles?: readonly string[];
}): StepResult {
    return reviewFiles === undefined
        ? errored({ message: "purity: policy selected no files" })
        : skipped({ notice: "purity: no JS/TS file in the selection" });
}

/** One line from a caught value, never a raw stack. */
function errorMessage(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}

/** First non-empty line of a result's output, for a one-line error. */
function firstLine({ result }: { result: CommandResult }): string {
    const text =
        [result.stderr, result.stdout]
            .map((stream) => stream.trim())
            .find((stream) => stream !== "") ?? "no output";
    return text.split("\n")[0] ?? "";
}

function repoPath({
    repoRoot,
    file,
}: {
    repoRoot: string;
    file: string;
}): string {
    return relative(repoRoot, file).replaceAll("\\", "/");
}

/** Parse ESLint's JSON array; null when the output is not a result array. */
function parseResults({
    stdout,
}: {
    stdout: string;
}): PurityFileResult[] | null {
    let parsed: unknown;
    try {
        parsed = JSON.parse(stdout);
    } catch {
        return null;
    }
    return Array.isArray(parsed) ? (parsed as PurityFileResult[]) : null;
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
    message: PurityMessage;
}): PurityFinding {
    const line = typeof message.line === "number" ? message.line : 0;
    return {
        file,
        line,
        column: typeof message.column === "number" ? message.column : 0,
        rule: typeof message.ruleId === "string" ? message.ruleId : "unknown",
        message: typeof message.message === "string" ? message.message : "",
        source: line > 0 ? (lines[line - 1] ?? "") : "",
    };
}

/** One execution error naming the file and location ESLint reported. */
function messageError({
    file,
    message,
    text,
}: {
    file: string;
    message: PurityMessage;
    text: string;
}): StepResult {
    return errored({
        message: text,
        file,
        line: typeof message.line === "number" ? message.line : 0,
        column: typeof message.column === "number" ? message.column : 0,
    });
}

/** A message that is not a per-file verdict: fatal, warning or foreign rule. */
function messageProblem({
    file,
    message,
}: {
    file: string;
    message: PurityMessage;
}): StepResult | null {
    const text = typeof message.message === "string" ? message.message : "";
    if (message.fatal === true) {
        return messageError({
            file,
            message,
            text: `purity: parse error in "${file}": ${text}`,
        });
    }
    if (message.severity === 1) {
        return messageError({
            file,
            message,
            text: `purity: eslint reported a warning in "${file}": ${text}`,
        });
    }
    if (message.severity !== 2) {
        return null;
    }
    if (
        typeof message.ruleId !== "string" ||
        !PURITY_RULES.has(message.ruleId)
    ) {
        return messageError({
            file,
            message,
            text: `purity: unexpected eslint message in "${file}": ${text}`,
        });
    }
    return null;
}

/** Fold one file's messages into findings, returning a problem when not a verdict. */
function collectFile({
    fileResult,
    repoRoot,
    findings,
    seen,
    fs,
}: {
    fileResult: PurityFileResult;
    repoRoot: string;
    findings: PurityFinding[];
    seen: Set<string>;
    fs: Pick<FileSystem, "readTextSync">;
}): StepResult | null {
    if (typeof fileResult.filePath !== "string") {
        return null;
    }
    const file = repoPath({ repoRoot, file: fileResult.filePath });
    seen.add(file);
    if (!Array.isArray(fileResult.messages)) {
        return errored({
            message: `purity: malformed eslint result for "${file}" (no messages array)`,
        });
    }
    const lines = sourceLines({ file: fileResult.filePath, fs });
    for (const message of fileResult.messages as PurityMessage[]) {
        const problem = messageProblem({ file, message });
        if (problem !== null) {
            return problem;
        }
        if (message.severity === 2) {
            findings.push(toFinding({ file, lines, message }));
        }
    }
    return null;
}

/**
 * Read one ESLint run's findings, or the execution error that stops the run:
 * a crash, unreadable JSON, a parse error, an unexpected warning or rule, or a
 * selected file with no verdict. Never a silent pass.
 */
function runFindings({
    result,
    selected,
    repoRoot,
    fs,
}: {
    result: CommandResult;
    selected: string[];
    repoRoot: string;
    fs: Pick<FileSystem, "readTextSync">;
}): { findings: PurityFinding[] } | { failure: StepResult } {
    if (result.status !== 0 && result.status !== 1) {
        return {
            failure: errored({
                message: `purity: eslint failed: ${firstLine({ result })}`,
            }),
        };
    }
    const raw = parseResults({ stdout: result.stdout });
    if (raw === null) {
        return {
            failure: errored({
                message: `purity: unreadable eslint JSON output: ${firstLine({ result })}`,
            }),
        };
    }
    const findings: PurityFinding[] = [];
    const seen = new Set<string>();
    for (const fileResult of raw) {
        const problem = collectFile({
            fileResult,
            repoRoot,
            findings,
            seen,
            fs,
        });
        if (problem !== null) {
            return { failure: problem };
        }
    }
    const missing = selected.find((file) => !seen.has(file));
    if (missing !== undefined) {
        return {
            failure: errored({
                message: `purity: no eslint verdict for "${missing}" (the file was ignored or not parsed)`,
            }),
        };
    }
    return { findings };
}

/**
 * Classify one ESLint run: findings fail with stable diagnostics, and anything
 * that is not a per-file verdict is an execution error — never a pass.
 */
export function purityVerdict({
    result,
    selected,
    repoRoot,
    fs = nodeFs,
}: {
    result: CommandResult;
    selected: string[];
    repoRoot: string;
    fs?: Pick<FileSystem, "readTextSync">;
}): StepResult {
    const run = runFindings({ result, selected, repoRoot, fs });
    if ("failure" in run) {
        return run.failure;
    }
    return verdict({ findings: run.findings, selected, result });
}

/** The pass/fail verdict once every selected file has a clean parsed verdict. */
function verdict({
    findings,
    selected,
    result,
    notices = [],
}: {
    findings: PurityFinding[];
    selected: string[];
    result: CommandResult;
    /** Retired-migration notices to lift beside the verdict. */
    notices?: readonly StepNotice[];
}): StepResult {
    const withNotices = notices.length > 0 ? { notices } : {};
    if (findings.length === 0) {
        if (result.status !== 0) {
            return errored({
                message: `purity: eslint failed without findings: ${firstLine({ result })}`,
            });
        }
        return passed({
            notice: `purity: ${selected.length} file(s) clean`,
            ...withNotices,
        });
    }
    const errors: StepDiagnostic[] = findings.map((finding) => ({
        kind: "finding",
        file: finding.file,
        line: finding.line,
        column: finding.column,
        rule: finding.rule,
        message: finding.message,
        ...(finding.source.trim() === "" ? {} : { source: finding.source }),
    }));
    return failed({
        notice: `purity: ${findings.length} finding(s)`,
        ...withNotices,
        errors,
    });
}

/**
 * Invoke the baked purity ESLint config over `files`, rooted at `root`. The
 * policy travels through a temporary JSON file: Linux caps one environment
 * string at 128 KiB, and an `allow` boundary compiles to the deny set of every
 * gated file outside its set, which overruns that cap on a large repository.
 * The staged directory is removed after the ESLint run.
 */
async function lintRun({
    root,
    files,
    policyJson,
    runner,
    fs,
    env,
}: {
    root: string;
    files: string[];
    policyJson: string;
    runner: Runner;
    fs: Pick<
        FileSystem,
        "readTextSync" | "writeTextSync" | "makeTempDirSync" | "removeTreeSync"
    >;
    env: Pick<Environment, "all" | "tmpdir">;
}): Promise<
    | { findings: PurityFinding[]; result: CommandResult }
    | { failure: StepResult }
> {
    let policyDir: string;
    try {
        policyDir = fs.makeTempDirSync({
            parent: env.tmpdir(),
            prefix: "defined-purity-",
        });
        fs.writeTextSync({
            path: join(policyDir, "policy.json"),
            text: policyJson,
        });
    } catch (err) {
        return {
            failure: errored({
                message: `purity: could not stage the policy file: ${errorMessage(err)}`,
            }),
        };
    }
    try {
        let result: CommandResult;
        try {
            result = await runner({
                cmd: "eslint",
                args: [
                    "--no-config-lookup",
                    "--config",
                    gateConfigPath({ name: "purity.config.mjs" }),
                    "--format",
                    "json",
                    "--no-inline-config",
                    ...files,
                ],
                cwd: root,
                env: {
                    ...env.all(),
                    DEFINED_PURITY_POLICY_FILE: join(policyDir, "policy.json"),
                },
            });
        } catch (err) {
            return {
                failure: errored({
                    message: `purity: eslint could not run: ${errorMessage(err)}`,
                }),
            };
        }
        const parsed = runFindings({
            result,
            selected: files,
            repoRoot: root,
            fs,
        });
        if ("failure" in parsed) {
            return parsed;
        }
        if (result.status === 1 && parsed.findings.length === 0) {
            return {
                failure: errored({
                    message: `purity: eslint failed without findings: ${firstLine({ result })}`,
                }),
            };
        }
        return { findings: parsed.findings, result };
    } finally {
        fs.removeTreeSync({ path: policyDir });
    }
}

/**
 * The base files this run judges: the same policy and content scope over the
 * base inventory, or [] when no ratchet session is open. A path the base does
 * not carry cannot be grandfathered, which is the stricter direction.
 */
function baseJudgeFiles({
    policy,
    config,
}: {
    policy: PurityPolicy;
    config: DefinedConfig;
}): string[] {
    const inventory = baseFileInventory();
    if (inventory === null) {
        return [];
    }
    const scoped = new Set(
        resolveScope({
            files: inventory.filter((file) => hasJsTsExtension({ file })),
            include: config.scope?.include,
        }),
    );
    // The whole base scope, never the `scan --files` selection: staleness is a
    // fact about the base tree, not about what this run happened to read.
    return [...new Set(judgeFiles({ policy }))]
        .filter((file) => scoped.has(file))
        .sort(compareStrings);
}

/** The pinned tool, baked config and rule-module hashes purity depends on. */
function purityContentHashes(): {
    toolHash: string;
    configHash: string;
    rulesHash: string;
} {
    return {
        toolHash: hashFileOr({
            path: toolVersionsPath(),
            fallback: "unknown",
        }),
        configHash: hashFileOr({
            path: gateConfigPath({ name: "purity.config.mjs" }),
            fallback: "unknown",
        }),
        rulesHash: hashFileOr({
            path: gateConfigPath({ name: "purity-rules.mjs" }),
            fallback: "unknown",
        }),
    };
}

/** The per-file purity cache identity: tool pin, config, rules, policy and inventory. */
export function purityCacheIdentity({
    toolHash,
    configHash,
    rulesHash,
    policyHash,
    inventoryHash,
}: {
    toolHash: string;
    configHash: string;
    rulesHash: string;
    policyHash: string;
    inventoryHash: string;
}): string {
    return identityHash({
        parts: {
            step: "purity",
            tool: toolHash,
            config: configHash,
            rules: rulesHash,
            policy: policyHash,
            inventory: inventoryHash,
        },
    });
}

/** The per-file purity cache, or undefined when no cache dir is available. */
function purityFileCache({
    ctx,
    policyJson,
    inventoryHash,
    inventory,
}: {
    ctx: PurityRunContext;
    policyJson: string;
    inventoryHash: string;
    inventory: readonly string[];
}): FileCache<PurityFinding[]> | undefined {
    if (ctx.mode !== "no-fix" || ctx.cacheDir === undefined) {
        return undefined;
    }
    return createFileCache<PurityFinding[]>({
        dir: ctx.cacheDir,
        step: "purity",
        identity: purityCacheIdentity({
            ...purityContentHashes(),
            policyHash: sha256Hex({ data: policyJson }),
            inventoryHash,
        }),
        inventory,
    });
}

const BASE_TREE_ENTRY = { path: ".", hash: "base-tree" };

/** The purity base-tree verdict cache, keyed by commit, tool pin, rules and policy. */
function baseTreeCache({
    cacheDir,
    config,
    policyJson,
}: {
    cacheDir: string | undefined;
    config: DefinedConfig;
    policyJson: string;
}): FileCache<PurityFinding[]> | undefined {
    const commit = baseCommit();
    if (cacheDir === undefined || commit === null) {
        return undefined;
    }
    return createFileCache<PurityFinding[]>({
        dir: cacheDir,
        step: "purity-base",
        inventory: [BASE_TREE_ENTRY.path],
        identity: identityHash({
            parts: {
                step: "purity-base",
                base: commit,
                ...purityContentHashes(),
                policy: sha256Hex({ data: policyJson }),
                scope: sha256Hex({
                    data: JSON.stringify(config.scope?.include ?? []),
                }),
            },
        }),
    });
}

/**
 * Derive the base finding set under the same resolved policy. With no base tree
 * registered nothing is grandfathered — a migration cannot exempt code it has
 * no evidence for.
 */
async function baseFindings({
    policy,
    config,
    policyJson,
    cacheDir,
    runner,
    fs,
    env,
}: {
    policy: PurityPolicy;
    config: DefinedConfig;
    policyJson: string;
    cacheDir?: string;
    runner: Runner;
    fs: Pick<
        FileSystem,
        "readTextSync" | "writeTextSync" | "makeTempDirSync" | "removeTreeSync"
    >;
    env: Pick<Environment, "all" | "tmpdir">;
}): Promise<{ findings: PurityFinding[] } | { failure: StepResult }> {
    const dir = baseTreeDir();
    if (dir === null) {
        return { findings: [] };
    }
    const files = baseJudgeFiles({ policy, config });
    if (files.length === 0) {
        return { findings: [] };
    }
    const cache = baseTreeCache({ cacheDir, config, policyJson });
    const cached = cache?.lookup(BASE_TREE_ENTRY);
    if (cached !== undefined) {
        return { findings: cached };
    }
    const run = await lintRun({
        root: dir,
        files,
        policyJson,
        runner,
        fs,
        env,
    });
    if ("failure" in run) {
        return {
            failure: errored({
                message: `purity: base-tree eslint failed (migration set): ${
                    run.failure.notice ?? "no detail"
                }`,
            }),
        };
    }
    cache?.record(BASE_TREE_ENTRY, run.findings);
    cache?.flush();
    return { findings: run.findings };
}

/** The located shape the migration engine keys findings by. */
function located(findings: readonly PurityFinding[]): LocatedFinding[] {
    return findings.map((finding) => ({
        file: finding.file,
        line: finding.line,
        column: finding.column,
        rule: finding.rule,
        message: finding.message,
        text: finding.source,
    }));
}

/**
 * Apply the staged migrations and render the verdict: grandfathered findings
 * are silent but counted, a new or past-due finding fails, and a migration with
 * no base finding left is stale and must be removed.
 */
function stagedVerdict({
    working,
    base,
    migrations,
    retirement,
    today,
    scope,
    selected,
}: {
    working: readonly PurityFinding[];
    base: readonly PurityFinding[];
    migrations: ReturnType<typeof purityMigrations>;
    /** Retired-migration notices to lift beside the verdict. */
    retirement: readonly StepNotice[];
    today: string;
    scope: "whole" | "narrowed";
    selected: string[];
}): StepResult {
    const outcome = applyMigrations({
        findings: located(working),
        baseFindings: located(base),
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
        message: `stale migration ${migration.rule}: no base finding is left — remove the entry`,
    }));
    const errors: StepDiagnostic[] = [
        ...outcome.findings.map(({ text, ...finding }) => ({
            kind: "finding" as const,
            ...finding,
            ...(text.trim() === "" ? {} : { source: text }),
        })),
        ...stale,
    ];
    const suffix = migrationStatusSuffix(outcome.statuses);
    const joined = suffix === "" ? "" : `; ${suffix}`;
    const notices = [...retirement, ...migrationNotices(outcome.statuses)];
    const withNotices = notices.length > 0 ? { notices } : {};
    if (errors.length > 0) {
        return failed({
            notice: `purity: ${errors.length} finding(s)${joined}`,
            ...withNotices,
            errors,
        });
    }
    return passed({
        notice: `purity: ${selected.length} file(s) clean${joined}`,
        ...withNotices,
    });
}

/** The purity policy to run, or the skip notice when there is none to judge. */
function declaredPurityPolicy(
    purity: PurityConfig | undefined,
): { purity: PurityConfig } | { notice: string } {
    if (purity === undefined) {
        return { notice: "purity: not declared in .defined.json" };
    }
    if (!hasPurityPolicy(purity)) {
        return {
            notice: "purity: only ranked layers declared; judged by architecture",
        };
    }
    return { purity };
}

/**
 * Run the opt-in purity/CQS policy. Skips in fix mode and when `.defined.json`
 * declares nothing; otherwise selects the gated files, runs one baked ESLint
 * pass with the policy in a staged file, and classifies the result. A purity
 * migration adds a second pass over the base tree and grandfathers its findings
 * by source line.
 */
export async function runPurityStep(
    input: PurityStepInput,
): Promise<StepResult> {
    return runPurityStepWithPorts({
        ...input,
        fs: input.fs ?? nodeFs,
        env: input.env ?? nodeEnv,
        clock: input.clock ?? nodeClock,
    });
}

interface PurityStepInput {
    ctx: PurityRunContext;
    /** The content-check scope: the files a whole-repository run judges. */
    trackedFiles: string[];
    /**
     * The whole git inventory, used to tell a stale selector or target from one
     * pointing outside the declared content scope and, on a `scan --files` run,
     * to validate the policy (a review selection is not a content scope).
     */
    scratchFiles?: string[];
    /**
     * `scan --files` only: the named files. ESLint judges exactly these, with
     * the declared policy still applying to any that it covers, instead of the
     * policy's own file list.
     */
    reviewFiles?: readonly string[];
    fs?: Pick<
        FileSystem,
        | "readText"
        | "readTextSync"
        | "writeTextSync"
        | "makeTempDirSync"
        | "removeTreeSync"
    >;
    env?: Pick<Environment, "all" | "tmpdir">;
    clock?: Pick<Clock, "todayIso">;
    runner?: Runner;
}

async function runPurityStepWithPorts({
    ctx,
    trackedFiles,
    scratchFiles = trackedFiles,
    reviewFiles,
    fs,
    env,
    clock,
    runner = run,
}: {
    ctx: PurityRunContext;
    trackedFiles: string[];
    scratchFiles?: string[];
    reviewFiles?: readonly string[];
    fs: Pick<
        FileSystem,
        | "readText"
        | "readTextSync"
        | "writeTextSync"
        | "makeTempDirSync"
        | "removeTreeSync"
    >;
    env: Pick<Environment, "all" | "tmpdir">;
    clock: Pick<Clock, "todayIso">;
    runner?: Runner;
}): Promise<StepResult> {
    if (ctx.mode === "fix") {
        return skipped({
            notice: "purity: read-only; checked in the verification pass",
        });
    }
    const config = await loadConfig({ repoRoot: ctx.repoRoot, fs });
    const policy = declaredPurityPolicy(config.purity);
    if ("notice" in policy) {
        return skipped({ notice: policy.notice });
    }
    const prepared = preparedRun({
        purity: policy.purity,
        trackedFiles,
        scratchFiles,
        reviewFiles,
    });
    if ("failure" in prepared) {
        return prepared.failure;
    }
    const working = await lintCached({
        root: ctx.repoRoot,
        files: prepared.selected,
        policyJson: prepared.policyJson,
        runner,
        fs,
        env,
        cache: purityFileCache({
            ctx,
            policyJson: prepared.policyJson,
            inventoryHash: prepared.inventoryHash,
            inventory: scratchFiles,
        }),
        notify: ctx.notify,
    });
    if ("failure" in working) {
        return working.failure;
    }
    // A migration the working config no longer declares is a retirement, not a
    // stale migration. An absent working file is not a retirement signal.
    const workingConfig = await loadWorkingConfig({
        repoRoot: ctx.repoRoot,
        fs,
    });
    const { migrations: declared, notices: retirement } = migrationsForRun({
        effective: config.legacyCodebase?.migrations,
        workingConfig,
        owned: isPurityMigration,
    });
    const migrations = purityMigrations(declared);
    if (migrations.length === 0) {
        return verdict({
            findings: working.findings,
            selected: prepared.selected,
            result: working.result,
            notices: retirement,
        });
    }
    return stagedResult({
        policy: prepared.policy,
        config,
        policyJson: prepared.policyJson,
        reviewFiles,
        selected: prepared.selected,
        working: working.findings,
        migrations,
        retirement,
        today: clock.todayIso(),
        cacheDir: ctx.cacheDir,
        runner,
        fs,
        env,
    });
}

/**
 * Resolve the policy and judge list, or the step result that stops the run: a
 * stale selector or an empty judge list.
 */
function preparedRun({
    purity,
    trackedFiles,
    scratchFiles,
    reviewFiles,
}: {
    purity: PurityConfig;
    trackedFiles: string[];
    scratchFiles: string[];
    reviewFiles?: readonly string[];
}):
    | {
          policy: PurityPolicy;
          selected: string[];
          policyJson: string;
          inventoryHash: string;
      }
    | { failure: StepResult } {
    const gatedFiles = reviewFiles === undefined ? trackedFiles : scratchFiles;
    let policy: PurityPolicy;
    try {
        policy = selectPurityPolicy({
            config: purity,
            files: gatedFiles,
            allFiles: scratchFiles,
        });
    } catch (err) {
        return { failure: errored({ message: errorMessage(err) }) };
    }
    const selected = judgeFiles({ policy, reviewFiles });
    if (selected.length === 0) {
        return { failure: emptyJudgeResult({ reviewFiles }) };
    }
    const inventory = [
        ...new Set(gatedFiles.filter((file) => hasJsTsExtension({ file }))),
    ].sort(compareStrings);
    return {
        policy,
        selected,
        policyJson: purityPolicyJson({ policy }),
        inventoryHash: sha256Hex({ data: JSON.stringify(inventory) }),
    };
}

const CLEAN_RESULT: CommandResult = {
    status: 0,
    stdout: "[]",
    stderr: "",
    signal: null,
    timedOut: false,
    cancelled: false,
    truncated: false,
};

/** Group findings by repo-relative file path. */
function groupFindings({
    findings,
}: {
    findings: readonly PurityFinding[];
}): Map<string, PurityFinding[]> {
    const byFile = new Map<string, PurityFinding[]>();
    for (const finding of findings) {
        const list = byFile.get(finding.file) ?? [];
        list.push(finding);
        byFile.set(finding.file, list);
    }
    return byFile;
}

/** Record the misses' verdicts and merge them beside the cached ones. */
function recordMisses({
    missing,
    hashes,
    byFile,
    cache,
    merged,
}: {
    missing: readonly string[];
    hashes: ReadonlyMap<string, string>;
    byFile: ReadonlyMap<string, PurityFinding[]>;
    cache: FileCache<PurityFinding[]>;
    merged: Map<string, PurityFinding[]>;
}): void {
    for (const file of missing) {
        const findings = byFile.get(file) ?? [];
        const hash = hashes.get(file);
        if (hash !== undefined) {
            cache.record({ path: file, hash }, findings);
        }
        merged.set(file, findings);
    }
}

/** Lint files through the per-file cache, invoking ESLint only for misses. */
async function lintCached({
    root,
    files,
    policyJson,
    runner,
    fs,
    env,
    cache,
    notify,
}: {
    root: string;
    files: string[];
    policyJson: string;
    runner: Runner;
    fs: Pick<
        FileSystem,
        "readTextSync" | "writeTextSync" | "makeTempDirSync" | "removeTreeSync"
    >;
    env: Pick<Environment, "all" | "tmpdir">;
    cache: FileCache<PurityFinding[]> | undefined;
    notify?: (line: string) => void;
}): Promise<
    | { findings: PurityFinding[]; result: CommandResult }
    | { failure: StepResult }
> {
    if (cache === undefined) {
        return lintRun({ root, files, policyJson, runner, fs, env });
    }
    const { cached, missing, hashes } = partitionByHash<PurityFinding[]>({
        paths: files,
        workingRoot: root,
        cache,
    });
    const merged = new Map(cached);
    let result = CLEAN_RESULT;
    if (missing.length > 0) {
        const run = await lintRun({
            root,
            files: missing,
            policyJson,
            runner,
            fs,
            env,
        });
        if ("failure" in run) {
            return run;
        }
        result = run.result;
        recordMisses({
            missing,
            hashes,
            byFile: groupFindings({ findings: run.findings }),
            cache,
            merged,
        });
    }
    cache.flush();
    reportCacheMetric({ notify, step: "purity", cache });
    return {
        findings: files.flatMap((file) => merged.get(file) ?? []),
        result,
    };
}

/** Apply a staged migration set: base pass, per-finding filter, verdict. */
async function stagedResult({
    policy,
    config,
    policyJson,
    reviewFiles,
    selected,
    working,
    migrations,
    retirement,
    today,
    cacheDir,
    runner,
    fs,
    env,
}: {
    policy: PurityPolicy;
    config: DefinedConfig;
    policyJson: string;
    reviewFiles?: readonly string[];
    selected: string[];
    working: readonly PurityFinding[];
    migrations: ReturnType<typeof purityMigrations>;
    retirement: readonly StepNotice[];
    today: string;
    cacheDir?: string;
    runner: Runner;
    fs: Pick<
        FileSystem,
        "readTextSync" | "writeTextSync" | "makeTempDirSync" | "removeTreeSync"
    >;
    env: Pick<Environment, "all" | "tmpdir">;
}): Promise<StepResult> {
    const base = await baseFindings({
        policy,
        config,
        policyJson,
        cacheDir,
        runner,
        fs,
        env,
    });
    if ("failure" in base) {
        return base.failure;
    }
    return stagedVerdict({
        working,
        base: base.findings,
        migrations,
        retirement,
        today,
        scope: reviewFiles === undefined ? "whole" : "narrowed",
        selected,
    });
}
