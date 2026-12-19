// steps/node-coverage.mts — Node/JS coverage gate: parse lcov, enforce minimums.
//
// Tools:    none (runs the consumer's coverage command; parses lcov)
// Config:   .defined.json "coverage.node" — command, aggregate minimums and
//           optional per-file minimums. A file declared an effect adapter in
//           "purity.effects.allow" faces `adapterMinimums` when declared, else
//           the file floor. An absent `fileMinimums` defaults to `{ line: 100,
//           branch: 100, function: 100 }`, so omitting it no longer disables
//           the per-file check.
// Fix:      none — coverage generation is verification, so repair skips and it
//           runs once in the no-fix pass (#65)
// No-fix:   runs the consumer's coverage command and validates the report. A
//           read-only verify runs it in a /tmp scratch copy of the git scope
//           (it cannot write into the repo); a write-capable comply keeps the
//           report in the repo (coverage/lcov.info), where a scanner reads it.
//           A failed per-file metric is a `coverage/<metric>` diagnostic naming
//           the file, the pair and the hits still needed; a line, branch or
//           function failure also names its uncovered locations when the
//           report carries detail; the notice counts the files.
// Skip:     no .defined.json entry for "node", or no coverage/lcov.info found
//
// Detection is config-driven: the step only activates when .defined.json
// includes a "coverage.node" entry. The consumer provides the shell command
// to generate coverage reports; the gate parses the resulting lcov.info
// and enforces line/branch/function minimums.
// The runner is injected so tests need no host binaries.

import { isAbsolute, join, relative } from "node:path";

import { nodeClock, type Clock } from "../lib/adapters/clock.mts";
import { nodeFs, type FileSystem } from "../lib/adapters/fs.mts";
import { nodeProcess, type ProcessHost } from "../lib/adapters/process.mts";
import {
    errored,
    failed,
    passed,
    skipped,
    type StepNotice,
    type StepResult,
} from "../core/step-result.mts";
import { formatPercent, normaliseCoveragePath } from "../core/coverage.mts";
import { runScopedCommand } from "../lib/scoped-command.mts";
import { populationFailure } from "../core/coverage-population.mts";
import { defaultFileMinimums } from "../core/ratchet.mts";
import { globMatcher } from "../core/glob.mts";
import type { Scratch } from "../lib/scratch.mts";
import { run } from "../../lib/proc.mts";
import {
    loadConfig,
    loadWorkingConfig,
    type CoverageConfig,
    type CoverageMinimums,
    type DefinedConfig,
    type LegacyMigration,
} from "../lib/config.mts";
import { isBaseFile } from "../core/base-session.mts";
import {
    fileFloorsForFile,
    isCoverageMigration,
    migrationGaps,
    migrationSuffix,
    migrationsForRun,
    staleMigrationFailure,
    type CoverageMetric,
} from "../core/migrations.mts";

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

/** One function the report records as uncalled. */
export interface LcovUncoveredFunction {
    /** The function name from `FN` or `FNDA`. */
    readonly name: string;
    /**
     * The source line from `FN`, or null when only `FNDA` named the function.
     */
    readonly line: number | null;
}

/** One sourced record: the summary's counters plus its `SF:` path. */
export interface LcovFileSummary extends LcovSummary {
    /** The path the report wrote, before normalisation. */
    readonly path: string;
    /**
     * Sorted source line numbers recorded as unhit by `DA` detail. Empty when
     * the report is summary-only or every tracked line is hit.
     */
    readonly uncoveredLines: readonly number[];
    /**
     * Sorted source line numbers carrying at least one untaken branch, from
     * `BRDA` detail. Empty when the report is summary-only or every branch is
     * taken.
     */
    readonly uncoveredBranchLines: readonly number[];
    /**
     * Functions recorded as uncalled by `FN`/`FNDA` detail, sorted by line
     * then name with line-less entries last. Empty when the report is
     * summary-only or every function is called.
     */
    readonly uncoveredFunctions: readonly LcovUncoveredFunction[];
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

/** One function row from `FN`/`FNDA` detail. */
interface FunctionDetail {
    /** Source line from `FN`, or null when only `FNDA` named the function. */
    line: number | null;
    /** True when any `FNDA` record reported a call. */
    called: boolean;
}

/** A record's detail lines, keyed so repeated records merge rather than add. */
interface RecordDetail {
    /** `DA` lines: line number → covered. */
    lines: Map<number, boolean>;
    /** `BRDA` branches: `line,block,branch` → taken. */
    branches: Map<string, boolean>;
    /** `FN`/`FNDA` functions: name → line and called state. */
    functions: Map<string, FunctionDetail>;
}

/** One source path's accumulated detail, across every record that names it. */
interface PathDetail extends RecordDetail {
    /** Summary counters to fall back on for a metric with no detail lines. */
    fallback: LcovSummary | null;
}

/** A record's detail with nothing recorded yet. */
function emptyDetail(): RecordDetail {
    return { lines: new Map(), branches: new Map(), functions: new Map() };
}

/** Merge one record's function detail into a path's accumulated functions. */
function mergeFunctionDetail(
    target: Map<string, FunctionDetail>,
    source: ReadonlyMap<string, FunctionDetail>,
): void {
    for (const [name, sourceFunction] of source) {
        const targetFunction = target.get(name);
        target.set(name, {
            line: targetFunction?.line ?? sourceFunction.line,
            called: (targetFunction?.called ?? false) || sourceFunction.called,
        });
    }
}

/** Merge one record's detail into a path's accumulated detail. */
function mergeDetail(target: RecordDetail, source: RecordDetail): void {
    for (const [line, covered] of source.lines) {
        target.lines.set(line, (target.lines.get(line) ?? false) || covered);
    }
    for (const [key, taken] of source.branches) {
        target.branches.set(key, (target.branches.get(key) ?? false) || taken);
    }
    mergeFunctionDetail(target.functions, source.functions);
}

/** The larger of two summaries, field by field. */
function maxSummary(left: LcovSummary | null, right: LcovSummary): LcovSummary {
    if (left === null) {
        return right;
    }
    return {
        linesFound: Math.max(left.linesFound, right.linesFound),
        linesHit: Math.max(left.linesHit, right.linesHit),
        branchesFound: Math.max(left.branchesFound, right.branchesFound),
        branchesHit: Math.max(left.branchesHit, right.branchesHit),
        functionsFound: Math.max(left.functionsFound, right.functionsFound),
        functionsHit: Math.max(left.functionsHit, right.functionsHit),
    };
}

/** Count the covered entries in one detail map's values. */
function covered(values: Iterable<boolean>): number {
    let hit = 0;
    for (const taken of values) {
        if (taken) {
            hit += 1;
        }
    }
    return hit;
}

/** One metric's counts: the detail pair, or the summary fallback. */
function metricCounts({
    found,
    hit,
    fallbackFound,
    fallbackHit,
}: {
    found: number;
    hit: number;
    fallbackFound: number;
    fallbackHit: number;
}): { found: number; hit: number } {
    return found > 0
        ? { found, hit }
        : { found: fallbackFound, hit: fallbackHit };
}

/**
 * The merged summary for a path: detail is the union across records, so a line,
 * branch or function any process covered counts as covered. A metric with no
 * detail lines falls back to the largest summary counters for that path, which
 * keeps a summary-only reporter working.
 */
function detailSummary(detail: PathDetail): LcovSummary {
    const fallback = detail.fallback ?? zeroSummary();
    const line = metricCounts({
        found: detail.lines.size,
        hit: covered(detail.lines.values()),
        fallbackFound: fallback.linesFound,
        fallbackHit: fallback.linesHit,
    });
    const branch = metricCounts({
        found: detail.branches.size,
        hit: covered(detail.branches.values()),
        fallbackFound: fallback.branchesFound,
        fallbackHit: fallback.branchesHit,
    });
    const fn = metricCounts({
        found: detail.functions.size,
        hit: covered([...detail.functions.values()].map((fn) => fn.called)),
        fallbackFound: fallback.functionsFound,
        fallbackHit: fallback.functionsHit,
    });
    return {
        linesFound: line.found,
        linesHit: line.hit,
        branchesFound: branch.found,
        branchesHit: branch.hit,
        functionsFound: fn.found,
        functionsHit: fn.hit,
    };
}

/** Malformed detail lines fail loudly, like malformed summary counters. */
function malformed(field: string, line: string): LcovError {
    return new LcovError(`${field} line '${line}' is malformed`);
}

/** The `DA` line number and covered flag; throws when the line is malformed. */
function lineDetail(line: string): { line: number; covered: boolean } {
    const match = /^DA:(\d+),(\d+)(?:,.*)?$/.exec(line);
    if (match === null) {
        throw malformed("DA", line);
    }
    return { line: Number(match[1]), covered: Number(match[2]) > 0 };
}

/** The `BRDA` key and taken flag; `-` is an untaken branch. */
function branchDetail(line: string): { key: string; taken: boolean } {
    const match = /^BRDA:(\d+),(\d+),(\d+),(-|\d+)$/.exec(line);
    if (match === null) {
        throw malformed("BRDA", line);
    }
    const taken = match[4] === "-" ? 0 : Number(match[4]);
    return { key: `${match[1]},${match[2]},${match[3]}`, taken: taken > 0 };
}

/** The `FN` line number and name; a malformed line or blank name throws. */
function functionDefinition(line: string): { line: number; name: string } {
    const match = /^FN:(\d+),(.+)$/.exec(line);
    const name = (match?.[2] ?? "").trim();
    if (match === null || name === "") {
        throw malformed("FN", line);
    }
    return { line: Number(match[1]), name };
}

/** The function name on an `FNDA` line; a blank name is malformed. */
function functionName(line: string): string {
    const match = /^FNDA:\d+,(.+)$/.exec(line);
    const name = (match?.[1] ?? "").trim();
    if (name === "") {
        throw malformed("FNDA", line);
    }
    return name;
}

/** `FNDA`'s call count; a malformed count is a malformed report. */
function functionCalls(line: string): number {
    const match = /^FNDA:(\d+),/.exec(line);
    if (match === null) {
        throw malformed("FNDA", line);
    }
    return Number(match[1]);
}

/** Read one `DA` line into the detail. */
function readLineDetail(line: string, detail: RecordDetail): void {
    const parsed = lineDetail(line);
    detail.lines.set(parsed.line, parsed.covered);
}

/** Read one `BRDA` line into the detail. */
function readBranchDetail(line: string, detail: RecordDetail): void {
    const parsed = branchDetail(line);
    detail.branches.set(parsed.key, parsed.taken);
}

/** Read one `FN` line into the detail: record its line, keeping hit state. */
function readFunctionDetail(line: string, detail: RecordDetail): void {
    const parsed = functionDefinition(line);
    const existing = detail.functions.get(parsed.name);
    detail.functions.set(parsed.name, {
        line: parsed.line,
        called: existing?.called ?? false,
    });
}

/** Read one `FNDA` line into the detail: mark whether the function was called. */
function readFunctionHitDetail(line: string, detail: RecordDetail): void {
    const name = functionName(line);
    const calls = functionCalls(line);
    const existing = detail.functions.get(name);
    detail.functions.set(name, {
        line: existing?.line ?? null,
        called: (existing?.called ?? false) || calls > 0,
    });
}

/** Detail directives, in the order a malformed line is reported. */
const DETAIL_READERS = [
    { prefix: "DA:", read: readLineDetail },
    { prefix: "BRDA:", read: readBranchDetail },
    { prefix: "FN:", read: readFunctionDetail },
    { prefix: "FNDA:", read: readFunctionHitDetail },
] as const;

/**
 * Read one detail line into `detail`, or do nothing when the line is not a
 * detail directive. A line that starts as a detail directive but does not
 * parse is a malformed report. Extra trailing fields are tolerated (some
 * reporters append a checksum to `DA`).
 */
function readDetailLine(line: string, detail: RecordDetail): void {
    const reader = DETAIL_READERS.find((entry) =>
        line.startsWith(entry.prefix),
    );
    reader?.read(line, detail);
}

/** The summary counters a record declares. */
function recordSummary(record: RecordCounters): LcovSummary {
    return {
        linesFound: record.LF ?? 0,
        linesHit: record.LH ?? 0,
        branchesFound: record.BRF ?? 0,
        branchesHit: record.BRH ?? 0,
        functionsFound: record.FNF ?? 0,
        functionsHit: record.FNH ?? 0,
    };
}

/** A zeroed summary. */
function zeroSummary(): LcovSummary {
    return {
        linesFound: 0,
        linesHit: 0,
        branchesFound: 0,
        branchesHit: 0,
        functionsFound: 0,
        functionsHit: 0,
    };
}

/** Add one summary into another, field by field. */
function addSummary(target: LcovSummary, source: LcovSummary): void {
    target.linesFound += source.linesFound;
    target.linesHit += source.linesHit;
    target.branchesFound += source.branchesFound;
    target.branchesHit += source.branchesHit;
    target.functionsFound += source.functionsFound;
    target.functionsHit += source.functionsHit;
}

/** The parser's mutable state while reading a report. */
interface ParserState {
    /** Merged file records, in first-appearance order. */
    files: LcovFileSummary[];
    /** Path → index in `files`. */
    fileIndex: Map<string, number>;
    /** Path → accumulated detail. */
    details: Map<string, PathDetail>;
    /** Summaries of records with no `SF` path. */
    unsourced: LcovSummary[];
    /** The record being read. */
    record: RecordCounters;
    /** The record's detail lines. */
    detail: RecordDetail;
    /** The record's source path, or null. */
    filePath: string | null;
}

/** Sorted source lines carrying an untaken branch in the detail map. */
function uncoveredBranchLinesOf(
    branches: ReadonlyMap<string, boolean>,
): readonly number[] {
    const lines = new Set<number>();
    for (const [key, taken] of branches) {
        if (!taken) {
            const separator = key.indexOf(",");
            lines.add(Number(key.slice(0, separator)));
        }
    }
    return [...lines].sort((left, right) => left - right);
}

/** Sorted source lines the detail map records as unhit. */
function uncoveredLinesOf(
    lines: ReadonlyMap<number, boolean>,
): readonly number[] {
    return [...lines]
        .filter(([, hit]) => !hit)
        .map(([line]) => line)
        .sort((left, right) => left - right);
}

/** A function's sortable line, placing line-less functions last. */
function functionLineKey({ line }: LcovUncoveredFunction): number {
    return line ?? Number.MAX_SAFE_INTEGER;
}

/** Uncalled functions with their known lines, sorted by line then name. */
function uncoveredFunctionsOf(
    functions: ReadonlyMap<string, FunctionDetail>,
): readonly LcovUncoveredFunction[] {
    return [...functions]
        .filter(([, detail]) => !detail.called)
        .map(([name, detail]) => ({ name, line: detail.line }))
        .sort(
            (left, right) =>
                functionLineKey(left) - functionLineKey(right) ||
                (left.name < right.name ? -1 : 1),
        );
}

/** Merge one record for `path` into the report, by first sight or by union. */
function mergeFile(
    state: ParserState,
    path: string,
    summary: LcovSummary,
): void {
    const index = state.fileIndex.get(path);
    const existing = state.details.get(path);
    if (index === undefined || existing === undefined) {
        state.fileIndex.set(path, state.files.length);
        state.files.push({
            path,
            ...summary,
            uncoveredLines: uncoveredLinesOf(state.detail.lines),
            uncoveredBranchLines: uncoveredBranchLinesOf(state.detail.branches),
            uncoveredFunctions: uncoveredFunctionsOf(state.detail.functions),
        });
        state.details.set(path, { ...state.detail, fallback: summary });
        return;
    }
    mergeDetail(existing, state.detail);
    existing.fallback = maxSummary(existing.fallback, summary);
    state.files[index] = {
        path,
        ...detailSummary(existing),
        uncoveredLines: uncoveredLinesOf(existing.lines),
        uncoveredBranchLines: uncoveredBranchLinesOf(existing.branches),
        uncoveredFunctions: uncoveredFunctionsOf(existing.functions),
    };
}

/** Finish the current record: validate, merge or keep unsourced, and reset. */
function commitRecord(state: ParserState): void {
    validateRecord(state.record);
    const summary = recordSummary(state.record);
    if (state.filePath === null) {
        state.unsourced.push(summary);
    } else {
        mergeFile(state, state.filePath, summary);
    }
    state.record = {};
    state.detail = emptyDetail();
    state.filePath = null;
}

/** Aggregate totals over merged files and unsourced records. */
function totalsOf(state: ParserState): LcovSummary {
    const totals = zeroSummary();
    for (const summary of [...state.files, ...state.unsourced]) {
        addSummary(totals, summary);
    }
    return totals;
}

/**
 * Parse an lcov string into aggregate totals and one record per source file.
 * Counters are validated per record before aggregation, so a malformed value
 * or a hit count exceeding a found count anywhere fails loudly rather than
 * producing a NaN that silently passes a threshold. A path reported more than
 * once (a test runner writes one record per test process) is merged by union:
 * a line, branch or function any record covered counts as covered, and the
 * aggregate counts it once. Throws `LcovError`; a report with no counters
 * yields zeros and no file records.
 */
export function parseLcovReport({ content }: { content: string }): LcovReport {
    const state: ParserState = {
        files: [],
        fileIndex: new Map(),
        details: new Map(),
        unsourced: [],
        record: {},
        detail: emptyDetail(),
        filePath: null,
    };
    for (const line of content.split("\n")) {
        const trimmed = line.trim();
        if (trimmed.startsWith("SF:")) {
            state.filePath = trimmed.slice("SF:".length);
        } else {
            const counter = COUNTERS.find((entry) =>
                trimmed.startsWith(entry.prefix),
            );
            if (counter !== undefined) {
                state.record[counter.key] = counterValue({
                    field: counter.key,
                    raw: trimmed.slice(counter.prefix.length),
                });
            } else if (trimmed === "end_of_record") {
                commitRecord(state);
            } else {
                readDetailLine(trimmed, state.detail);
            }
        }
    }
    commitRecord(state);

    return { totals: totalsOf(state), files: state.files };
}

/**
 * Parse an lcov string and aggregate coverage across all source files.
 * Throws `LcovError`; a report with no counters yields zeros.
 */
export function parseLcov({ content }: { content: string }): LcovSummary {
    return parseLcovReport({ content }).totals;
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
 * in `exempt` is skipped: only a declared `exclude` exempts, because a declared
 * adapter now carries its own floor. A metric with nothing to cover
 * (`found === 0`) is skipped, so a branch-free module cannot fail a branch
 * floor. Failures carry the file, metric, pair and the hits needed; the list is
 * capped so one report stays readable, while `failedFiles` counts every failing
 * file.
 */
export function checkFileMinimums({
    files,
    minimums,
    minimumsForFile = () => minimums,
    exempt = new Set<string>(),
}: {
    files: readonly LcovFileSummary[];
    minimums: CoverageMinimums;
    /** Override the floor per file, for a staged migration. */
    minimumsForFile?: (file: LcovFileSummary) => CoverageMinimums;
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
        .map((file) => fileFailures({ file, minimums: minimumsForFile(file) }))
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
        const suffix = uncoveredSuffix({ metric: label, file });
        failures.push({
            file: file.path,
            metric: label,
            hit,
            found,
            minimum,
            needed,
            message: `${label} ${percent}% (${hit}/${found}) < ${minimum}% minimum — ${needed} more ${label} hit${needed === 1 ? "" : "s"} needed${suffix}`,
        });
    }
    return failures;
}

/** The most failing files one per-file notice names before counting the rest. */
const MAX_FILE_FAILURES = 10;

/** The most uncovered locations one failure message names. */
const MAX_UNCOVERED_ITEMS = 5;

/** A capped comma-separated list of uncovered locations. */
function cappedUncoveredList(items: readonly string[]): string {
    const shown = items.slice(0, MAX_UNCOVERED_ITEMS).join(", ");
    const hidden = items.length - MAX_UNCOVERED_ITEMS;
    const more = hidden > 0 ? ` (+${hidden} more)` : "";
    return `${shown}${more}`;
}

/** One uncovered function as the failure suffix shows it. */
function uncoveredFunctionLabel({ name, line }: LcovUncoveredFunction): string {
    return line === null ? name : `${name} (line ${line})`;
}

/** The failure suffix naming uncovered locations for the failed metric. */
function uncoveredSuffix({
    metric,
    file,
}: {
    metric: string;
    file: LcovFileSummary;
}): string {
    if (metric === "line" && file.uncoveredLines.length > 0) {
        return `; uncovered lines: ${cappedUncoveredList(file.uncoveredLines.map(String))}`;
    }
    if (metric === "branch" && file.uncoveredBranchLines.length > 0) {
        return `; uncovered branch lines: ${cappedUncoveredList(file.uncoveredBranchLines.map(String))}`;
    }
    if (metric === "function" && file.uncoveredFunctions.length > 0) {
        return `; uncovered functions: ${cappedUncoveredList(file.uncoveredFunctions.map(uncoveredFunctionLabel))}`;
    }
    return "";
}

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
    fs,
}: {
    workingRoot: string;
    fs: Pick<FileSystem, "existsSync" | "readText">;
}): Promise<LcovReport | StepResult> {
    const lcovPath = join(workingRoot, LCOV_PATH);
    if (!fs.existsSync({ path: lcovPath })) {
        return failed({
            notice: `node-coverage: no coverage report at ${LCOV_PATH} — run coverage in a prior step or check command`,
        });
    }
    const content = await fs.readText({ path: lcovPath });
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

/** The files excluded from the per-file floor by a declared exclusion. */
function excludedFiles({
    files,
    coverage,
}: {
    files: readonly LcovFileSummary[];
    coverage: CoverageConfig;
}): Set<string> {
    const excluded = (coverage.exclude ?? []).map(globMatcher);
    return new Set(
        files
            .filter((file) => excluded.some((matches) => matches(file.path)))
            .map((file) => file.path),
    );
}

/** The declared adapter files the per-file check judges. */
function adapterFiles(purity: DefinedConfig["purity"]): Set<string> {
    return new Set(Object.keys(purity?.effects?.allow ?? {}));
}

/**
 * The per-file floors one report file is judged against: a declared adapter
 * floor replaces `fileMinimums` (and its migrations) for an adapter, and every
 * other file takes the file floor with any staged migration.
 *
 * @param input The coverage entry, purity policy, floors and date.
 * @param input.coverage The node coverage entry, carrying the adapter floor.
 * @param input.purity The resolved purity policy naming the adapters.
 * @param input.minimums The effective per-file floor.
 * @param input.migrations The retained coverage migrations.
 * @param input.today ISO date the gate is running.
 * @returns A resolver for one report file's effective minimums.
 */
function fileFloorResolver({
    coverage,
    purity,
    minimums,
    migrations,
    today,
}: {
    coverage: CoverageConfig;
    purity: DefinedConfig["purity"];
    minimums: CoverageMinimums;
    migrations: readonly LegacyMigration[] | undefined;
    today: string;
}): (file: LcovFileSummary) => CoverageMinimums {
    const adapters = adapterFiles(purity);
    const adapterMinimums = coverage.adapterMinimums;
    return (file) => {
        if (adapterMinimums !== undefined && adapters.has(file.path)) {
            return adapterMinimums;
        }
        return fileFloorsForFile({
            minimums,
            declared: coverage.fileMinimums,
            migrations,
            isLegacyFile: isBaseFile(file.path),
            today,
        });
    };
}

/** The per-file floor's failure result, or null when every checked file passes. */
function fileMinimumsFailure({
    files,
    coverage,
    purity,
    migrations,
    today,
}: {
    files: readonly LcovFileSummary[];
    coverage: CoverageConfig;
    purity: DefinedConfig["purity"];
    migrations: readonly LegacyMigration[] | undefined;
    today: string;
}): StepResult | null {
    const minimums: CoverageMinimums =
        coverage.fileMinimums ?? defaultFileMinimums();
    const exempt = excludedFiles({ files, coverage });
    const { pass, failedFiles, failures } = checkFileMinimums({
        files,
        minimums,
        minimumsForFile: fileFloorResolver({
            coverage,
            purity,
            minimums,
            migrations,
            today,
        }),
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

/** The count pair a report row carries for a coverage metric. */
function reportMetricCounts(
    file: LcovFileSummary,
    metric: CoverageMetric,
): { hit: number; found: number } {
    if (metric === "line") {
        return { hit: file.linesHit, found: file.linesFound };
    }
    if (metric === "branch") {
        return { hit: file.branchesHit, found: file.branchesFound };
    }
    return { hit: file.functionsHit, found: file.functionsFound };
}

/** The per-file verdict and the migration suffix for the pass notice. */
interface FileFloorOutcome {
    /** The failing result, or null when every checked file passes. */
    failure: StepResult | null;
    /** The migration notices, appended to a pass. */
    suffix: string;
    /**
     * Reported declared adapters on a declared adapter floor below the house
     * 100. The notice names the lowering so a reader can see it.
     */
    loweredAdapters: number;
}

/** Check the per-file floors, including every staged migration. */
function evaluateFileFloors({
    report,
    workingRoot,
    coverage,
    purity,
    migrations,
    retirement,
    notices,
    today,
}: {
    report: LcovReport;
    workingRoot: string;
    coverage: CoverageConfig;
    purity: DefinedConfig["purity"];
    migrations: readonly LegacyMigration[] | undefined;
    /** The notice for migrations the branch retired, or an empty string. */
    retirement: string;
    /** Advisory notices the report lifts (retired migrations). */
    notices: readonly StepNotice[];
    today: string;
}): FileFloorOutcome {
    const files = report.files.map((file) => ({
        ...file,
        path: normaliseCoveragePath({
            path: file.path,
            root: workingRoot,
            coverageRoot: coverage.root,
            paths: { isAbsolute, relative },
        }),
    }));
    const minimums: CoverageMinimums =
        coverage.fileMinimums ?? defaultFileMinimums();
    const exempt = excludedFiles({ files, coverage });
    const adapters = adapterFiles(purity);
    const excluded = (coverage.exclude ?? []).map(globMatcher);
    const adapterMinimums = coverage.adapterMinimums;
    const judgedAdapters = files.filter(
        (file) =>
            adapters.has(file.path) &&
            !excluded.some((matches) => matches(file.path)),
    );
    const adapterFloorLowered =
        adapterMinimums !== undefined &&
        (["line", "branch", "function"] as const).some(
            (metric) => (adapterMinimums[metric] ?? 100) < 100,
        );
    const loweredAdapters = adapterFloorLowered ? judgedAdapters.length : 0;
    const rows = files
        .filter(
            (file) =>
                !exempt.has(file.path) &&
                !(adapterMinimums !== undefined && adapters.has(file.path)),
        )
        .map((file) => ({
            file: file.path,
            isLegacyFile: isBaseFile(file.path),
            hit: (metric: CoverageMetric) =>
                reportMetricCounts(file, metric).hit,
            found: (metric: CoverageMetric) =>
                reportMetricCounts(file, metric).found,
        }));
    const gaps = migrationGaps({ files: rows, minimums, migrations });
    const suffix = `${migrationSuffix({ gaps, today })}${retirement}`;
    const failure = fileMinimumsFailure({
        files,
        coverage,
        purity,
        migrations,
        today,
    });
    if (failure !== null) {
        return {
            failure: {
                ...failure,
                notice: `${failure.notice ?? ""}${suffix}`,
                notices,
            },
            suffix,
            loweredAdapters,
        };
    }
    const stale = staleMigrationFailure({ prefix: "node-coverage", gaps });
    return {
        failure:
            stale === null
                ? null
                : {
                      ...stale,
                      notice: `${stale.notice ?? ""}${retirement}`,
                      notices,
                  },
        suffix,
        loweredAdapters,
    };
}

/**
 * The source-population verdict: every declared source file must appear in the
 * report, or carry a declared exclusion. A file no test loads is absent from a
 * v8 report and therefore has no per-file floor; this check closes that gap.
 * Absent `coverage.node.source` skips it.
 */
function sourcePopulationFailure({
    trackedFiles,
    coverage,
    report,
    workingRoot,
}: {
    trackedFiles: readonly string[];
    coverage: CoverageConfig;
    report: LcovReport;
    workingRoot: string;
}): StepResult | null {
    const failure = populationFailure({
        ecosystem: "node",
        trackedFiles,
        source: coverage.source,
        exclude: coverage.exclude,
        reportFiles: report.files.map((file) =>
            normaliseCoveragePath({
                path: file.path,
                root: workingRoot,
                coverageRoot: coverage.root,
                paths: { isAbsolute, relative },
            }),
        ),
        absentMessage:
            "not in the coverage report; report every source file in coverage.node.command (e.g. --test-coverage-include-all, or Vitest coverage.all), or declare it in coverage.node.exclude. A type-only module emits no runtime lines: move its types into a runtime module, or add a reviewed coverage exclusion if it must stay separate",
    });
    return failure === null
        ? null
        : failed({ ...failure, errors: [...failure.errors] });
}

/** One run's parsed report and the working root it came from, or a failure. */
type ReadCoverageOutcome =
    { report: LcovReport; workingRoot: string } | StepResult;

/** Run the command, read the report and enforce the aggregate floor. */
async function readAndCheckAggregate({
    ctx,
    trackedFiles,
    coverage,
    runner,
    fs,
    process,
}: {
    ctx: NodeCoverageRunContext;
    trackedFiles: string[];
    coverage: CoverageConfig;
    runner: Runner;
    fs: Pick<FileSystem, "existsSync" | "readText">;
    process: Pick<ProcessHost, "writeStderrLine">;
}): Promise<ReadCoverageOutcome> {
    const { workingRoot, failure } = await runScopedCommand({
        mode: ctx.mode,
        repoRoot: ctx.repoRoot,
        scratch: ctx.scratch,
        trackedFiles,
        command: coverage.command,
        runner,
        target: ctx.repoWritable === true ? "repo" : undefined,
        process,
    });
    if (failure !== null) {
        return failed({
            notice: `node-coverage: coverage command failed: ${failure}`,
        });
    }
    const parsed = await readReport({ workingRoot, fs });
    if (!isReport(parsed)) {
        return parsed;
    }
    const aggregate = aggregateFailure({ report: parsed, config: coverage });
    return aggregate ?? { report: parsed, workingRoot };
}

/**
 * The report's population, migration and floor verdicts, and the pass notice.
 * Split from the step so the command wiring and the report policy stay
 * separately readable.
 */
async function verifyCoverageReport({
    ctx,
    trackedFiles,
    coverage,
    config,
    report,
    workingRoot,
    fs,
    today,
}: {
    ctx: NodeCoverageRunContext;
    trackedFiles: string[];
    coverage: CoverageConfig;
    config: DefinedConfig;
    report: LcovReport;
    workingRoot: string;
    fs: Pick<FileSystem, "readText">;
    today: string;
}): Promise<StepResult> {
    // The report's membership is consumer-controlled; the declared source
    // population makes a missing module a finding, not an invisible gap.
    const population = sourcePopulationFailure({
        trackedFiles,
        coverage,
        report,
        workingRoot,
    });
    if (population !== null) {
        return population;
    }

    // A migration the working config no longer declares is a retirement, not a
    // stale migration. An absent working file is not a retirement signal.
    const workingConfig = await loadWorkingConfig({
        repoRoot: ctx.repoRoot,
        fs,
    });
    const { migrations, retirement, notices } = migrationsForRun({
        effective: config.legacyCodebase?.migrations,
        workingConfig,
        owned: isCoverageMigration,
    });

    // A declared adapter floor replaces the file floor for those files; the
    // purity rule already proves the declaration honest.
    const floors = evaluateFileFloors({
        report,
        workingRoot,
        coverage,
        purity: config.purity,
        migrations,
        retirement,
        notices,
        today,
    });
    if (floors.failure !== null) {
        return floors.failure;
    }

    const totals = report.totals;
    const metrics = [
        `${formatPercent({ numerator: totals.linesHit, denominator: totals.linesFound })}% line (${totals.linesHit}/${totals.linesFound})`,
    ];
    if (totals.branchesFound > 0) {
        metrics.push(
            `${formatPercent({ numerator: totals.branchesHit, denominator: totals.branchesFound })}% branch (${totals.branchesHit}/${totals.branchesFound})`,
        );
    }
    if (totals.functionsFound > 0) {
        metrics.push(
            `${formatPercent({ numerator: totals.functionsHit, denominator: totals.functionsFound })}% function (${totals.functionsHit}/${totals.functionsFound})`,
        );
    }
    const loweredAdapters = floors.loweredAdapters;
    const adapterNote =
        loweredAdapters > 0
            ? `; ${loweredAdapters} adapter file(s) on a floor below the house 100`
            : "";
    return passed({
        notice: `node-coverage: ${metrics.join(", ")}${adapterNote}${floors.suffix}`,
        notices,
    });
}

/**
 * Run Node.js coverage gate. Skips when no config entry. Repair (fix) skips —
 * coverage generation is verification (#65). No-fix runs the consumer's command
 * in a /tmp scratch copy of the git scope (a read-only verify cannot write a
 * report into the repo), then validates the report against the aggregate
 * minimums and the per-file minimums (the declared floor, or the low
 * `100/100/100` default). A file declared an effect adapter in
 * `purity.effects.allow` faces the declared `adapterMinimums`, when any, and
 * the file floor otherwise.
 */
export async function runNodeCoverageStep({
    ctx,
    trackedFiles,
    runner = run,
    fs = nodeFs,
    clock = nodeClock,
    process = nodeProcess,
}: {
    ctx: NodeCoverageRunContext;
    trackedFiles: string[];
    runner?: Runner;
    fs?: Pick<FileSystem, "existsSync" | "readText">;
    clock?: Pick<Clock, "todayIso">;
    process?: Pick<ProcessHost, "writeStderrLine">;
}): Promise<StepResult> {
    const config = await loadConfig({ repoRoot: ctx.repoRoot, fs });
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
    const outcome = await readAndCheckAggregate({
        ctx,
        trackedFiles,
        coverage: coverageConfig,
        runner,
        fs,
        process,
    });
    if (!("report" in outcome)) {
        return outcome;
    }
    const { report, workingRoot } = outcome;
    return verifyCoverageReport({
        ctx,
        trackedFiles,
        coverage: coverageConfig,
        config,
        report,
        workingRoot,
        fs,
        today: clock.todayIso(),
    });
}
