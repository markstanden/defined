// steps/node-coverage.mts — Node/JS coverage gate: parse lcov, enforce minimums.
//
// Tools:    none (runs the consumer's coverage command; parses lcov)
// Config:   .defined.json "coverage.node" — command, aggregate minimums and
//           optional per-file minimums. A file declared an effect adapter in
//           "purity.effects.allow" is exempt from the per-file floor.
// Fix:      none — coverage generation is verification, so repair skips and it
//           runs once in the no-fix pass (#65)
// No-fix:   runs the consumer's coverage command and validates the report. A
//           read-only verify runs it in a /tmp scratch copy of the git scope
//           (it cannot write into the repo); a write-capable comply keeps the
//           report in the repo (coverage/lcov.info), where a scanner reads it.
//           A failed per-file metric is a `coverage/<metric>` diagnostic naming
//           the file, the pair and the hits still needed; the notice counts the
//           files.
// Skip:     no .defined.json entry for "node", or no coverage/lcov.info found
//
// Detection is config-driven: the step only activates when .defined.json
// includes a "coverage.node" entry. The consumer provides the shell command
// to generate coverage reports; the gate parses the resulting lcov.info
// and enforces line/branch/function minimums.
// The runner is injected so tests need no host binaries.

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";

import {
    errored,
    failed,
    passed,
    skipped,
    type StepResult,
} from "../lib/step-result.mts";
import { formatPercent, runScopedCommand } from "../lib/coverage.mts";
import type { Scratch } from "../lib/scratch.mts";
import { run } from "../../lib/proc.mts";
import {
    loadConfig,
    type CoverageConfig,
    type CoverageMinimums,
    type DefinedConfig,
} from "../lib/config.mts";

export interface NodeCoverageRunContext {
    /** Repair (fix) or authoritative verification (no-fix) — see comply #65. */
    mode: "fix" | "no-fix";
    /** Repo root the checkout was mounted at; scratch copies hang off it. */
    repoRoot: string;
    /** Shared scratch box (no-fix): one copy serves the dotnet + coverage steps. */
    scratch?: Scratch;
    /** Write-capable invocation: no-fix keeps the report in the repo (comply). */
    repoWritable?: boolean;
}

type Runner = typeof run;

export interface LcovSummary {
    /** Instruments lines the report tracks. */
    linesFound: number;
    /** Instrumented lines actually executed. */
    linesHit: number;
    /** Branches the report tracks. */
    branchesFound: number;
    /** Branches actually taken. */
    branchesHit: number;
    /** Functions the report tracks. */
    functionsFound: number;
    /** Functions actually executed. */
    functionsHit: number;
}

/** One sourced record: the summary's counters plus its `SF:` path. */
export interface LcovFileSummary extends LcovSummary {
    /** The path the report wrote, before normalisation. */
    readonly path: string;
}

/** A parsed report: aggregate totals and the per-file records behind them. */
export interface LcovReport {
    /** Every record's counters summed, sourced or not. */
    readonly totals: LcovSummary;
    /** One record per `SF:` path, in report order. */
    readonly files: LcovFileSummary[];
}

const LCOV_PATH = "coverage/lcov.info";

/** A malformed lcov counter; the report cannot be trusted for a verdict. */
export class LcovError extends Error {}

const NON_NEGATIVE_INTEGER = /^\d+$/;

/** lcov counter prefixes, with the record field each populates. */
const COUNTERS = [
    { prefix: "LF:", key: "LF" },
    { prefix: "LH:", key: "LH" },
    { prefix: "BRF:", key: "BRF" },
    { prefix: "BRH:", key: "BRH" },
    { prefix: "FNF:", key: "FNF" },
    { prefix: "FNH:", key: "FNH" },
] as const;

type CounterField = (typeof COUNTERS)[number]["key"];

type RecordCounters = Partial<Record<CounterField, number>>;

function counterValue({ field, raw }: { field: string; raw: string }): number {
    const value = raw.trim();
    if (!NON_NEGATIVE_INTEGER.test(value)) {
        throw new LcovError(
            `${field} counter '${raw.trim()}' is not a non-negative integer`,
        );
    }
    return Number(value);
}

/** A record's hits can never exceed its founds. */
function validateRecord(record: RecordCounters): void {
    for (const [foundField, hitField, label] of [
        ["LF", "LH", "line"],
        ["BRF", "BRH", "branch"],
        ["FNF", "FNH", "function"],
    ] as const) {
        const found = record[foundField];
        const hit = record[hitField];
        if (found !== undefined && hit !== undefined && hit > found) {
            throw new LcovError(
                `${label} hit count ${hit} exceeds found count ${found}`,
            );
        }
    }
}

/**
 * Parse an lcov string into aggregate totals and per-file records. Counters
 * are validated per record before aggregation, so a malformed value or a hit
 * count exceeding a found count anywhere fails loudly rather than producing a
 * NaN that silently passes a threshold. Throws `LcovError`; a report with no
 * counters yields zeros and no file records.
 */
export function parseLcovReport({ content }: { content: string }): LcovReport {
    const totals: LcovSummary = {
        linesFound: 0,
        linesHit: 0,
        branchesFound: 0,
        branchesHit: 0,
        functionsFound: 0,
        functionsHit: 0,
    };
    const files: LcovFileSummary[] = [];
    let record: RecordCounters = {};
    let filePath: string | null = null;
    const flush = (): void => {
        validateRecord(record);
        const summary: LcovSummary = {
            linesFound: record.LF ?? 0,
            linesHit: record.LH ?? 0,
            branchesFound: record.BRF ?? 0,
            branchesHit: record.BRH ?? 0,
            functionsFound: record.FNF ?? 0,
            functionsHit: record.FNH ?? 0,
        };
        totals.linesFound += summary.linesFound;
        totals.linesHit += summary.linesHit;
        totals.branchesFound += summary.branchesFound;
        totals.branchesHit += summary.branchesHit;
        totals.functionsFound += summary.functionsFound;
        totals.functionsHit += summary.functionsHit;
        if (filePath !== null) {
            files.push({ path: filePath, ...summary });
            filePath = null;
        }
        record = {};
    };

    for (const line of content.split("\n")) {
        const trimmed = line.trim();
        if (trimmed.startsWith("SF:")) {
            filePath = trimmed.slice("SF:".length);
        } else {
            const counter = COUNTERS.find((entry) =>
                trimmed.startsWith(entry.prefix),
            );
            if (counter !== undefined) {
                record[counter.key] = counterValue({
                    field: counter.key,
                    raw: trimmed.slice(counter.prefix.length),
                });
            } else if (trimmed === "end_of_record") {
                flush();
            }
        }
    }
    flush();

    return { totals, files };
}

/**
 * Parse an lcov string and aggregate coverage across all source files.
 * Throws `LcovError`; a report with no counters yields zeros.
 */
export function parseLcov({ content }: { content: string }): LcovSummary {
    return parseLcovReport({ content }).totals;
}

/**
 * A report path as a repo-relative path. A reporter may write `file://`, an
 * absolute path, or a `./`-prefixed one; the purity adapter declarations are
 * repo-relative, so every shape is normalised before matching.
 */
export function normaliseCoveragePath({
    path: rawPath,
    root,
}: {
    path: string;
    root: string;
}): string {
    const withoutScheme = rawPath.startsWith("file://")
        ? rawPath.slice("file://".length)
        : rawPath;
    const relativePath = isAbsolute(withoutScheme)
        ? relative(root, withoutScheme)
        : withoutScheme;
    return relativePath.startsWith("./") ? relativePath.slice(2) : relativePath;
}

/** The summary counter pairs, with the label used in failures. */
const SUMMARY_PAIRS = [
    ["line", "linesFound", "linesHit", "line"],
    ["branch", "branchesFound", "branchesHit", "branch"],
    ["function", "functionsFound", "functionsHit", "function"],
] as const;

/** Invalid summary counters (non-integer, negative, or hit exceeding found). */
function counterFailures(summary: LcovSummary): string[] {
    const failures: string[] = [];
    for (const [label, foundField, hitField] of SUMMARY_PAIRS) {
        const found = summary[foundField];
        const hit = summary[hitField];
        if (
            !Number.isInteger(found) ||
            found < 0 ||
            !Number.isInteger(hit) ||
            hit < 0
        ) {
            failures.push(
                `${label}: invalid counters (found ${found}, hit ${hit})`,
            );
        } else if (hit > found) {
            failures.push(
                `${label}: hit count ${hit} exceeds found count ${found}`,
            );
        }
    }
    return failures;
}

/** One minimum comparison: a percentage failure line, or null when it passes. */
function compareMinimum({
    label,
    found,
    hit,
    minimum,
}: {
    label: string;
    found: number;
    hit: number;
    minimum: number;
}): string | null {
    // Compare exactly: hit/found >= minimum/100 is the same statement as
    // hit*100 >= minimum*found, and the integer form never rounds below the
    // threshold. The float form (hit/found)*100 does — 29 of 100 lines at 29%
    // computed 28.999999999999996 and failed a compliant repo.
    const passes = found === 0 ? minimum <= 0 : hit * 100 >= minimum * found;
    if (passes) {
        return null;
    }
    return `${label}: ${formatPercent({ numerator: hit, denominator: found })}% (${hit}/${found}) < ${minimum}% minimum`;
}

/**
 * Enforce configured minimums against an lcov summary. A malformed summary
 * fails before any comparison, so NaN arithmetic can never read as compliance.
 */
export function checkMinimums({
    summary,
    minimums,
}: {
    summary: LcovSummary;
    minimums: CoverageMinimums;
}): {
    /** False when any tracked metric sits below its minimum. */
    pass: boolean;
    /** One per failed metric: `<label>: <pct>% (<hit>/<found>) < <minimum>% minimum`. */
    failures: string[];
} {
    const invalid = counterFailures(summary);
    if (invalid.length > 0) {
        return { pass: false, failures: invalid };
    }

    const failures: string[] = [];
    for (const [label, foundField, hitField, minimumKey] of SUMMARY_PAIRS) {
        const minimum = minimums[minimumKey];
        if (minimum === undefined) {
            continue;
        }
        const failure = compareMinimum({
            label,
            found: summary[foundField],
            hit: summary[hitField],
            minimum,
        });
        if (failure !== null) {
            failures.push(failure);
        }
    }
    return { pass: failures.length === 0, failures };
}

/** One file's failed metric, shaped for a step diagnostic. */
export interface FileMinimumFailure {
    /** Repo-relative file the metric belongs to. */
    readonly file: string;
    /** The metric label: `line`, `branch` or `function`. */
    readonly metric: string;
    /** Hits the report recorded. */
    readonly hit: number;
    /** Instruments the report tracked. */
    readonly found: number;
    /** The configured minimum percentage. */
    readonly minimum: number;
    /** Hits short of the minimum: the work the failure names. */
    readonly needed: number;
    /** One line: metric, percentage, pair, floor and the work needed. */
    readonly message: string;
}

/**
 * Enforce per-file minimums against the report's sourced records. A file named
 * in `exempt` is skipped: the gate exempts declared effect adapters, whose
 * uncovered branches are the effect boundary a unit test cannot reach. A
 * metric with nothing to cover (`found === 0`) is skipped, so a branch-free
 * module cannot fail a branch floor. Failures carry the file, metric, pair and
 * the hits needed; the list is capped so one report stays readable, while
 * `failedFiles` counts every failing file.
 */
export function checkFileMinimums({
    files,
    minimums,
    exempt = new Set<string>(),
}: {
    files: readonly LcovFileSummary[];
    minimums: CoverageMinimums;
    /** Repo-relative paths exempt from the per-file floor. */
    exempt?: ReadonlySet<string>;
}): {
    /** False when any checked file sits below a per-file minimum. */
    pass: boolean;
    /** Count of files below the floor, before the diagnostic cap. */
    failedFiles: number;
    /** One per failed metric of the first files, in report order. */
    failures: FileMinimumFailure[];
} {
    const perFile = files
        .filter((file) => !exempt.has(file.path))
        .map((file) => fileFailures({ file, minimums }))
        .filter((failures) => failures.length > 0);
    return {
        pass: perFile.length === 0,
        failedFiles: perFile.length,
        failures: perFile.slice(0, MAX_FILE_FAILURES).flat(),
    };
}

/** One file's failed metrics, each naming the file and the work needed. */
function fileFailures({
    file,
    minimums,
}: {
    file: LcovFileSummary;
    minimums: CoverageMinimums;
}): FileMinimumFailure[] {
    const failures: FileMinimumFailure[] = [];
    for (const [label, foundField, hitField, minimumKey] of SUMMARY_PAIRS) {
        const minimum = minimums[minimumKey];
        const found = file[foundField];
        if (minimum === undefined || found === 0) {
            continue;
        }
        const hit = file[hitField];
        const failure = compareMinimum({ label, found, hit, minimum });
        if (failure === null) {
            continue;
        }
        const needed = Math.ceil((minimum * found) / 100) - hit;
        const percent = formatPercent({ numerator: hit, denominator: found });
        failures.push({
            file: file.path,
            metric: label,
            hit,
            found,
            minimum,
            needed,
            message: `${label} ${percent}% (${hit}/${found}) < ${minimum}% minimum — ${needed} more ${label} hit${needed === 1 ? "" : "s"} needed`,
        });
    }
    return failures;
}

/** The most failing files one per-file notice names before counting the rest. */
const MAX_FILE_FAILURES = 10;

/**
 * Effective minimums: consumer-provided minimums override the 80% line
 * default. When minimums key is absent entirely, default to 80% line only.
 */
function effectiveMinimums(
    configMinimums: CoverageMinimums | undefined,
): CoverageMinimums {
    if (configMinimums === undefined) {
        return { line: 80 };
    }
    return configMinimums;
}

/**
 * Parse the report at `lcovPath` from a working root. Returns the report, or
 * a step result when the report is missing, unreadable or malformed.
 */
async function readReport({
    workingRoot,
    readFileFn,
}: {
    workingRoot: string;
    readFileFn: typeof readFile;
}): Promise<LcovReport | StepResult> {
    const lcovPath = join(workingRoot, LCOV_PATH);
    if (!existsSync(lcovPath)) {
        return failed({
            notice: `node-coverage: no coverage report at ${LCOV_PATH} — run coverage in a prior step or check command`,
        });
    }
    const content = await readFileFn(lcovPath, "utf8");
    try {
        const report = parseLcovReport({ content });
        if (report.totals.linesFound === 0) {
            return failed({
                notice: "node-coverage: lcov report contains no line data",
            });
        }
        return report;
    } catch (err) {
        if (err instanceof LcovError) {
            return errored({
                message: `node-coverage: invalid lcov report: ${err.message}`,
            });
        }
        throw err;
    }
}

/** A parsed report is distinguishable from a returned step result. */
function isReport(value: LcovReport | StepResult): value is LcovReport {
    return "totals" in value;
}

/** The aggregate floor's failure result, or null when every metric passes. */
function aggregateFailure({
    report,
    config,
}: {
    report: LcovReport;
    config: CoverageConfig;
}): StepResult | null {
    const minimums = effectiveMinimums(config.minimums);
    const { pass, failures } = checkMinimums({
        summary: report.totals,
        minimums,
    });
    return pass
        ? null
        : failed({ notice: `node-coverage: ${failures.join("; ")}` });
}

/** The per-file floor's failure result, or null when every checked file passes. */
function fileMinimumsFailure({
    report,
    coverage,
    purity,
    workingRoot,
}: {
    report: LcovReport;
    coverage: CoverageConfig;
    purity: DefinedConfig["purity"];
    workingRoot: string;
}): StepResult | null {
    if (coverage.fileMinimums === undefined) {
        return null;
    }
    const files = report.files.map((file) => ({
        ...file,
        path: normaliseCoveragePath({ path: file.path, root: workingRoot }),
    }));
    const exempt = new Set(Object.keys(purity?.effects?.allow ?? {}));
    const { pass, failedFiles, failures } = checkFileMinimums({
        files,
        minimums: coverage.fileMinimums,
        exempt,
    });
    return pass
        ? null
        : failed({
              notice: `node-coverage: per-file: ${failedFiles} ${failedFiles === 1 ? "file" : "files"} below the floor`,
              errors: failures.map((failure) => ({
                  kind: "finding",
                  file: failure.file,
                  line: 0,
                  column: 0,
                  rule: `coverage/${failure.metric}`,
                  message: failure.message,
              })),
          });
}

/**
 * Run Node.js coverage gate. Skips when no config entry. Repair (fix) skips —
 * coverage generation is verification (#65). No-fix runs the consumer's command
 * in a /tmp scratch copy of the git scope (a read-only verify cannot write a
 * report into the repo), then validates the report against the aggregate
 * minimums and, when configured, the per-file minimums. A file declared an
 * effect adapter in `purity.effects.allow` is exempt from the per-file floor.
 */
export async function runNodeCoverageStep({
    ctx,
    trackedFiles,
    runner = run,
    readFileFn = readFile,
}: {
    ctx: NodeCoverageRunContext;
    trackedFiles: string[];
    runner?: Runner;
    readFileFn?: typeof readFile;
}): Promise<StepResult> {
    const config = await loadConfig({ repoRoot: ctx.repoRoot, readFileFn });
    if (!config.coverage?.node) {
        return skipped({
            notice: "node-coverage: no coverage.node entry in .defined.json",
        });
    }

    const coverageConfig = config.coverage.node;

    // Repair (#65): coverage generation is verification, not mutation; it runs
    // once, in the authoritative no-fix pass.
    if (ctx.mode === "fix") {
        return skipped({
            notice: "node-coverage: deferred to verification",
        });
    }

    // Read-only verify cannot write a report into /repo, so no-fix runs the
    // consumer's command against a scratch copy of the git scope (shared with
    // the dotnet steps via ctx.scratch) and validates the scratch report. A
    // write-capable comply instead keeps the report in the repo (the artifact
    // SonarQube reads).
    const { workingRoot, failure } = await runScopedCommand({
        mode: ctx.mode,
        repoRoot: ctx.repoRoot,
        scratch: ctx.scratch,
        trackedFiles,
        command: coverageConfig.command,
        runner,
        repoWritable: ctx.repoWritable,
    });
    if (failure !== null) {
        return failed({
            notice: `node-coverage: coverage command failed: ${failure}`,
        });
    }

    const parsed = await readReport({ workingRoot, readFileFn });
    if (!isReport(parsed)) {
        return parsed;
    }

    const aggregate = aggregateFailure({
        report: parsed,
        config: coverageConfig,
    });
    if (aggregate !== null) {
        return aggregate;
    }

    // An effect adapter is exempt by declaration; the purity rule already
    // proves the declaration honest.
    const perFile = fileMinimumsFailure({
        report: parsed,
        coverage: coverageConfig,
        purity: config.purity,
        workingRoot,
    });
    if (perFile !== null) {
        return perFile;
    }

    const pct = formatPercent({
        numerator: parsed.totals.linesHit,
        denominator: parsed.totals.linesFound,
    });
    return passed({
        notice: `node-coverage: ${pct}% line coverage (${parsed.totals.linesHit}/${parsed.totals.linesFound})`,
    });
}
