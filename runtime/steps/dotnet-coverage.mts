// steps/dotnet-coverage.mts — .NET coverage gate: parse Cobertura, enforce minimums.
//
// Tools:    none (runs the consumer's coverage command; parses Cobertura)
// Config:   .defined.json "coverage.dotnet" — command, aggregate minimums,
//           optional per-file minimums, the source population (`source`,
//           `exclude`, `root`), and `reports` globs to merge Cobertura files. An absent `fileMinimums` defaults to
//           `{ line: min(80, aggregate line) }`, so omitting it no longer
//           disables the per-file check. Cobertura class records supply the
//           per-file line and branch counts; a summary-only report carries no
//           per-file data and is judged on the aggregate alone. `satisfies` is
//           node-only: .NET has no equivalent of a `node.checks` entry, so the
//           config parse rejects it under this ecosystem.
// Fix:      none — coverage generation is verification, so repair skips and it
//           runs once in the no-fix pass (#65)
// No-fix:   runs the consumer's coverage command and validates the report. A
//           read-only verify runs it in a /tmp scratch copy of the git scope
//           (it cannot write into the repo); a write-capable comply keeps the
//           report in the repo, where a scanner reads it
// Skip:     dotnet disabled by .defined.json, no .defined.json entry for
//           "dotnet", or no Cobertura XML found
//
// Detection is config-driven: the step only activates when .defined.json
// includes a "coverage.dotnet" entry. The consumer provides the shell command
// to generate coverage reports; the gate parses the resulting Cobertura XML
// and enforces line/branch minimums.
// The runner is injected so tests need no host binaries.

import { isAbsolute, join, relative, resolve } from "node:path";

import { nodeClock, type Clock } from "../lib/adapters/clock.mts";
import { nodeFs, type FileSystem } from "../lib/adapters/fs.mts";
import { nodeProcess, type ProcessHost } from "../lib/adapters/process.mts";
import {
    failed,
    passed,
    skipped,
    type StepNotice,
    type StepResult,
} from "../core/step-result.mts";
import { escapeRegex } from "../core/regex-escape.mts";
import { formatPercent, normaliseCoveragePath } from "../core/coverage.mts";
import { runScopedCommand } from "../lib/scoped-command.mts";
import { populationFailure } from "../core/coverage-population.mts";
import { globMatcher, isGlob } from "../core/glob.mts";
import { compareStrings } from "../core/purity.mts";
import { cappedLineFileMinimums } from "../core/ratchet.mts";
import {
    cleanupScratch,
    resolveWorkingRoot,
    snapshotFiles,
    type Scratch,
} from "../lib/scratch.mts";
import { changedPaths, type TreeSnapshot } from "../core/tree-snapshot.mts";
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
    coverageMigration,
    fileFloorsForFile,
    isCoverageMigration,
    migrationGaps,
    migrationSuffix,
    migrationsForRun,
    staleMigrationFailure,
    type CoverageMetric,
} from "../core/migrations.mts";

export interface DotNetCoverageRunContext {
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

const COBERTURA_NAME = "coverage.cobertura.xml";

/** The .NET test-host line naming a framework runtime the image lacks. */
const MISSING_RUNTIME_RE =
    /Framework:\s*['"]Microsoft\.NETCore\.App['"],\s*version\s*['"]([^'"]+)['"]/u;

/** The command-failure notice, naming a missing runtime when the host reports one. */
function coverageFailureNotice({
    failure,
    output,
}: {
    failure: string;
    output: string | null;
}): string {
    const match = output === null ? null : MISSING_RUNTIME_RE.exec(output);
    return match === null
        ? `dotnet-coverage: coverage command failed: ${failure}`
        : `dotnet-coverage: coverage command failed: missing runtime Microsoft.NETCore.App ${match[1]} — the gate image does not carry this framework; retarget the test project or exclude it from coverage.dotnet.command`;
}

/**
 * An exact non-negative decimal rate as a Cobertura report writes it:
 * `value / 10^scale` (`"0.29"` is `{ value: 29n, scale: 2 }`). Keeping the
 * decimal exact lets the minimum comparison stay in integer arithmetic —
 * `0.29 * 100` is 28.999999999999996 as a double.
 */
export interface CoberturaRate {
    /** Unscaled digits: `"0.29"` -> `29n`. */
    value: bigint;
    /** Decimal places: `"0.29"` -> `2`. */
    scale: number;
}

export interface CoberturaSummary {
    /** Line coverage rate, parsed from a Cobertura XML file. */
    lineRate: CoberturaRate;
    /** Branch coverage rate; undefined when the report omits it. */
    branchRate: CoberturaRate | undefined;
}

/** A zero rate, used when the report carries no rate attribute. */
const ZERO_RATE: CoberturaRate = { value: 0n, scale: 0 };

/** The decimal form a Cobertura `*-rate` attribute uses. */
const RATE_RE = /^\d+(?:\.(\d+))?$/u;

/**
 * Parse a Cobertura rate attribute exactly. Returns undefined when the
 * attribute is absent or not the plain decimal the Cobertura schema writes;
 * an unsupported form (for example an exponent) is treated as no usable rate
 * rather than interpreted, so it fails as a missing-data report.
 */
export function parseRate(attr: string | undefined): CoberturaRate | undefined {
    if (attr === undefined) {
        return undefined;
    }
    const text = attr.trim();
    const match = RATE_RE.exec(text);
    if (match === null) {
        return undefined;
    }
    return {
        value: BigInt(text.replace(".", "")),
        scale: match[1]?.length ?? 0,
    };
}

/** A decimal rate derived from merged file counts, truncated at ten places. */
const COUNT_RATE_SCALE = 10;

function rateFromCounts({
    hit,
    found,
}: {
    hit: number;
    found: number;
}): CoberturaRate {
    if (found <= 0) {
        return ZERO_RATE;
    }
    let value = (BigInt(hit) * 10n ** BigInt(COUNT_RATE_SCALE)) / BigInt(found);
    let scale = COUNT_RATE_SCALE;
    while (scale > 0 && value % 10n === 0n) {
        value /= 10n;
        scale -= 1;
    }
    return { value, scale };
}

/** The rate as written in the report, for a failure message (`"0.29"`). */
function rateText({ value, scale }: CoberturaRate): string {
    const digits = value.toString().padStart(scale + 1, "0");
    if (scale === 0) {
        return digits;
    }
    return `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
}

/** The rate as a floored percentage string (`"0.85"` -> `"85.0"`). */
function formatRate(rate: CoberturaRate): string {
    return formatPercent({
        numerator: rate.value,
        denominator: 10n ** BigInt(rate.scale),
    });
}

/** The branch clause for the pass notice, or empty when Cobertura reports none. */
function branchRateSuffix(summary: CoberturaSummary): string {
    return summary.branchRate === undefined
        ? ""
        : `, ${formatRate(summary.branchRate)}% branch`;
}

/**
 * Parse a Cobertura XML document. Extracts `line-rate` and `branch-rate` from
 * the root `<coverage>` element as exact decimals. Returns a zero line rate
 * when the rates are absent.
 */
export function parseCobertura({
    content,
}: {
    content: string;
}): CoberturaSummary {
    const lineRate = parseRate(extractAttribute(content, "line-rate"));
    const branchRate = parseRate(extractAttribute(content, "branch-rate"));
    return {
        lineRate: lineRate ?? ZERO_RATE,
        branchRate,
    };
}

/**
 * Extract a single attribute value from the first tag in an XML string.
 * Handles single/double quotes and decimal forms. Returns undefined when the
 * attribute is not present.
 */
function extractAttribute(xml: string, name: string): string | undefined {
    const re = new RegExp(
        String.raw`${escapeRegex(name)}\s*=\s*["']([^"']*)["']`,
        "u",
    );
    const match = re.exec(xml);
    return match?.[1];
}

function decodeXml(value: string): string {
    return value
        .replaceAll("&quot;", '"')
        .replaceAll("&apos;", "'")
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&amp;", "&");
}

function encodeXml(value: string): string {
    return value
        .replaceAll("&", "&amp;")
        .replaceAll('"', "&quot;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;");
}

/** The first `<sources><source>` root, or null when the report has none. */
function firstCoberturaSourceRoot(content: string): string | null {
    const sources = /<sources>([\s\S]*?)<\/sources>/u.exec(content);
    if (sources === null) {
        return null;
    }
    const source = /<source>([^<]*)<\/source>/u.exec(sources[1] as string);
    return source === null ? null : decodeXml(source[1] as string);
}

function absoluteSourcePath({
    fileName,
    sourceRoot,
    workingRoot,
}: {
    fileName: string;
    sourceRoot: string;
    workingRoot: string;
}): string {
    const forward = fileName.replaceAll("\\", "/");
    if (forward.startsWith("file://")) {
        return resolve(forward.slice("file://".length));
    }
    if (isAbsolute(forward) || /^[A-Za-z]:\//u.test(forward)) {
        return resolve(forward);
    }
    const root = sourceRoot.replaceAll("\\", "/").replace(/^file:\/\//u, "");
    if (root === "" || isAbsolute(root) || /^[A-Za-z]:\//u.test(root)) {
        return resolve(root === "" ? workingRoot : root, forward);
    }
    return resolve(workingRoot, root, forward);
}

/**
 * Rebase Cobertura class filenames onto the working root.
 *
 * A report that declares `\u003csources>\u003csource>…` may write class filenames
 * relative to that root (coverlet's OS-root-relative form) or absolute; both
 * are resolved and rewritten to a repo-relative path when inside
 * `workingRoot`. Without a source root, or for a path outside the working
 * root, the XML is returned untouched.
 *
 * @param input content and working root
 * @param input.content Cobertura XML text
 * @param input.workingRoot repo or scratch root the paths should be relative to
 * @returns XML with in-root class filenames rebased on `workingRoot`
 */
export function rebaseCoberturaFilenames({
    content,
    workingRoot,
}: {
    content: string;
    workingRoot: string;
}): string {
    const sourceRoot = firstCoberturaSourceRoot(content);
    if (sourceRoot === null) {
        return content;
    }
    return content.replace(/<class\b[^>]*>/gu, (tag) => {
        const raw = extractAttribute(tag, "filename");
        if (raw === undefined) {
            return tag;
        }
        const absolute = absoluteSourcePath({
            fileName: decodeXml(raw),
            sourceRoot,
            workingRoot,
        });
        const relativePath = relative(workingRoot, absolute).replaceAll(
            "\\",
            "/",
        );
        if (relativePath === "" || relativePath.startsWith("..")) {
            return tag;
        }
        return tag.replace(
            /(\bfilename=)(["'])[^"']*\2/u,
            `$1"${encodeXml(relativePath)}"`,
        );
    });
}

/** One source file's line and branch counters, merged across its classes. */
export interface CoberturaFileSummary {
    /** Repo-style path exactly as the report writes it, normalised to `/`. */
    readonly path: string;
    /** Instrumented lines the report tracks for this file. */
    readonly linesFound: number;
    /** Instrumented lines actually executed. */
    readonly linesHit: number;
    /** Branch outcomes the report tracks for this file. */
    readonly branchesFound: number;
    /** Branch outcomes actually taken. */
    readonly branchesHit: number;
}

/** A class element, its attributes and its body. */
const CLASS_RE = /<class\b([^>]*)>([\s\S]*?)<\/class>/gu;

/** A `<lines>` block; the last one in a class is the class-level union. */
const LINES_BLOCK_RE = /<lines>([\s\S]*?)<\/lines>/gu;

/** One `<line>` element and its attributes. */
const LINE_TAG_RE = /<line\b([^>]*)\/?>/gu;

/** The covered/total pair a Cobertura `condition-coverage` writes. */
const CONDITION_PAIR_RE = /\((\d+)\s*\/\s*(\d+)\)/u;

/** One line's merged coverage detail within a file. */
interface FileLineDetail {
    /** Any class covering the line marks it covered. */
    covered: boolean;
    /** Branch outcomes taken on the line. */
    branchHit: number;
    /** Branch outcomes recorded on the line. */
    branchFound: number;
}

/**
 * A report path with Windows separators and a `file://` scheme normalised away.
 *
 * @param raw The path as the report wrote it.
 * @returns The path with `/` separators; empty when the report wrote none.
 */
function normaliseCoberturaPath(raw: string | undefined): string {
    if (raw === undefined) {
        return "";
    }
    const withoutScheme = raw.startsWith("file://")
        ? raw.slice("file://".length)
        : raw;
    const forward = withoutScheme.replaceAll("\\", "/");
    return forward.startsWith("./") ? forward.slice(2) : forward;
}

/** A class's direct `<lines>` block: the union, after every method block. */
function classLinesBlock(body: string): string {
    const blocks = [...body.matchAll(LINES_BLOCK_RE)].map((match) => match[1]!);
    return blocks.at(-1) ?? "";
}

/** The branch covered/total pair on a line, or zeros when it records none. */
function conditionPairs(attrs: string): { hit: number; found: number } {
    const text = extractAttribute(attrs, "condition-coverage");
    if (text === undefined) {
        return { hit: 0, found: 0 };
    }
    const match = CONDITION_PAIR_RE.exec(text);
    if (match === null) {
        return { hit: 0, found: 0 };
    }
    return { hit: Number(match[1]), found: Number(match[2]) };
}

/** One parsed class: its file and the class-level line detail. */
interface ParsedClass {
    /** Normalised filename. */
    readonly file: string;
    /** Line number → merged detail. */
    readonly lines: Map<number, FileLineDetail>;
}

/** One `<line>` element's line number and detail, or null when malformed. */
function parseLine(attrs: string): {
    number: number;
    detail: FileLineDetail;
} | null {
    const number = Number(extractAttribute(attrs, "number"));
    if (!Number.isInteger(number)) {
        return null;
    }
    const covered = Number(extractAttribute(attrs, "hits") ?? "0") > 0;
    const condition = conditionPairs(attrs);
    return {
        number,
        detail: {
            covered,
            branchHit: condition.hit,
            branchFound: condition.found,
        },
    };
}

/** Merge one line's detail into a file: any cover or branch wins. */
function mergeLine(
    lines: Map<number, FileLineDetail>,
    number: number,
    detail: FileLineDetail,
): void {
    const existing = lines.get(number) ?? {
        covered: false,
        branchHit: 0,
        branchFound: 0,
    };
    lines.set(number, {
        covered: existing.covered || detail.covered,
        branchHit: Math.max(existing.branchHit, detail.branchHit),
        branchFound: Math.max(existing.branchFound, detail.branchFound),
    });
}

/** One class element's file and line detail, or null when it names no file. */
function parseClass({
    attrs,
    body,
}: {
    attrs: string;
    body: string;
}): ParsedClass | null {
    const file = normaliseCoberturaPath(extractAttribute(attrs, "filename"));
    if (file === "") {
        return null;
    }
    const lines = new Map<number, FileLineDetail>();
    for (const lineMatch of classLinesBlock(body).matchAll(LINE_TAG_RE)) {
        const parsed = parseLine(lineMatch[1]!);
        if (parsed !== null) {
            mergeLine(lines, parsed.number, parsed.detail);
        }
    }
    return { file, lines };
}

/** A file's counters from its merged line detail. */
function summariseFile({
    path,
    lines,
}: {
    path: string;
    lines: Map<number, FileLineDetail>;
}): CoberturaFileSummary {
    let linesHit = 0;
    let branchesHit = 0;
    let branchesFound = 0;
    for (const line of lines.values()) {
        if (line.covered) {
            linesHit += 1;
        }
        branchesHit += line.branchHit;
        branchesFound += line.branchFound;
    }
    return {
        path,
        linesFound: lines.size,
        linesHit,
        branchesFound,
        branchesHit,
    };
}

/**
 * Parse the per-file coverage Cobertura's `<class>` records carry. Classes are
 * merged by `filename`: a line any class covered counts as covered, and the
 * class-level `<lines>` block (not the per-method duplicates) supplies the
 * counts. Line and branch detail is merged rather than summed, so a file split
 * across classes is judged once.
 *
 * @param input The report content.
 * @param input.content Full Cobertura XML text.
 * @returns One record per filename, in first-appearance order; empty for a
 *   summary-only report.
 */
export function parseCoberturaFiles({
    content,
}: {
    content: string;
}): CoberturaFileSummary[] {
    const byPath = new Map<string, Map<number, FileLineDetail>>();
    collectCoberturaLines({ content, byPath });
    return [...byPath].map(([path, lines]) => summariseFile({ path, lines }));
}

/** Merge one report's class records into a shared filename → line map. */
function collectCoberturaLines({
    content,
    byPath,
}: {
    content: string;
    byPath: Map<string, Map<number, FileLineDetail>>;
}): void {
    for (const classMatch of content.matchAll(CLASS_RE)) {
        const parsed = parseClass({
            attrs: classMatch[1]!,
            body: classMatch[2]!,
        });
        if (parsed === null) {
            continue;
        }
        const lines = byPath.get(parsed.file) ?? new Map();
        for (const [number, detail] of parsed.lines) {
            mergeLine(lines, number, detail);
        }
        byPath.set(parsed.file, lines);
    }
}

/** A merged Cobertura report's aggregate summary and per-file records. */
export interface MergedCobertura {
    /** Aggregate rate derived from the merged per-file counters. */
    readonly summary: CoberturaSummary;
    /** Per-file records merged by filename across the reports. */
    readonly files: CoberturaFileSummary[];
}

/** The aggregate summary from merged file counters. */
function summaryFromFiles({
    files,
}: {
    files: readonly CoberturaFileSummary[];
}): CoberturaSummary {
    let linesFound = 0;
    let linesHit = 0;
    let branchesFound = 0;
    let branchesHit = 0;
    for (const file of files) {
        linesFound += file.linesFound;
        linesHit += file.linesHit;
        branchesFound += file.branchesFound;
        branchesHit += file.branchesHit;
    }
    return {
        lineRate: rateFromCounts({ hit: linesHit, found: linesFound }),
        branchRate:
            branchesFound === 0
                ? undefined
                : rateFromCounts({
                      hit: branchesHit,
                      found: branchesFound,
                  }),
    };
}

/**
 * Merge several Cobertura reports by filename as a line-level union: a line
 * covered or a branch outcome taken by any report counts, and each line is
 * counted once. The aggregate summary is derived from the merged files.
 *
 * @param input The report XML contents to merge.
 * @param input.contents One string per report.
 * @returns The merged summary and per-file records.
 */
export function parseCoberturaReports({
    contents,
}: {
    contents: readonly string[];
}): MergedCobertura {
    const byPath = new Map<string, Map<number, FileLineDetail>>();
    for (const content of contents) {
        collectCoberturaLines({ content, byPath });
    }
    const files = [...byPath].map(([path, lines]) =>
        summariseFile({ path, lines }),
    );
    return { summary: summaryFromFiles({ files }), files };
}

/**
 * Compare one rate against its minimum exactly, returning a failure message or
 * null. Cobertura rates are decimal strings, so the comparison is integer
 * arithmetic on the unscaled value — `rate * 100 >= minimum` as a float can
 * fail at an exact boundary (0.29 * 100 is 28.999999999999996).
 */
function compareRate({
    label,
    rate,
    minimum,
}: {
    label: string;
    rate: CoberturaRate;
    minimum: number;
}): string | null {
    const found = 10n ** BigInt(rate.scale);
    if (rate.value * 100n >= BigInt(minimum) * found) {
        return null;
    }
    return `${label}: ${formatRate(rate)}% (${rateText(rate)}) < ${minimum}% minimum`;
}

/**
 * Compare a Cobertura summary against the configured minimums.
 *
 * @param root0 the parameter object
 * @param root0.summary parsed Cobertura rates, exact decimals
 * @param root0.minimums configured per-metric floors, integer percentages
 * @returns pass=false with one failure message per metric below its floor
 */
export function checkMinimums({
    summary,
    minimums,
}: {
    summary: CoberturaSummary;
    minimums: CoverageMinimums;
}): {
    /** False when any tracked metric sits below its minimum. */
    pass: boolean;
    /** One per failed metric: `line/branch: <pct>% (<rate>) < <minimum>% minimum`. */
    failures: string[];
} {
    const failures = [
        ...lineFailures({ summary, minimums }),
        ...branchFailures({ summary, minimums }),
        ...functionFailures({ minimums }),
    ];
    return { pass: failures.length === 0, failures };
}

/** The line-coverage failure, or none when the metric is undeclared or met. */
function lineFailures({
    summary,
    minimums,
}: {
    summary: CoberturaSummary;
    minimums: CoverageMinimums;
}): string[] {
    if (minimums.line === undefined) {
        return [];
    }
    const failure = compareRate({
        label: "line",
        rate: summary.lineRate,
        minimum: minimums.line,
    });
    return failure === null ? [] : [failure];
}

/** The branch-coverage failure, including a report with no branch data. */
function branchFailures({
    summary,
    minimums,
}: {
    summary: CoberturaSummary;
    minimums: CoverageMinimums;
}): string[] {
    if (minimums.branch === undefined) {
        return [];
    }
    if (summary.branchRate === undefined) {
        return [
            `branch: report has no branch-rate data (minimum ${minimums.branch}%)`,
        ];
    }
    const failure = compareRate({
        label: "branch",
        rate: summary.branchRate,
        minimum: minimums.branch,
    });
    return failure === null ? [] : [failure];
}

/**
 * The function-coverage failure. Cobertura XML from coverlet does not expose a
 * single function-rate attribute; function-level coverage is not a stable
 * top-level metric we can aggregate reliably, so a configured function minimum
 * cannot be satisfied: fail loudly rather than silently ignore it.
 */
function functionFailures({
    minimums,
}: {
    minimums: CoverageMinimums;
}): string[] {
    return minimums.function === undefined
        ? []
        : [
              `function: report format has no function coverage (minimum ${minimums.function}%)`,
          ];
}

function effectiveMinimums(
    configMinimums: CoverageMinimums | undefined,
): CoverageMinimums {
    if (configMinimums === undefined) {
        return { line: 80 };
    }
    return configMinimums;
}

/** The most failing files one per-file notice names before counting the rest. */
const MAX_FILE_FAILURES = 10;

/** One file's failed metric, shaped for a step diagnostic. */
interface PerFileFailure {
    /** Repo-relative file the metric belongs to. */
    readonly file: string;
    /** The metric label: `line` or `branch`. */
    readonly metric: "line" | "branch";
    /** Counts the report recorded. */
    readonly hit: number;
    /** Instruments the report tracked. */
    readonly found: number;
    /** The configured minimum percentage. */
    readonly minimum: number;
    /** One line: metric, percentage, pair, floor and the work needed. */
    readonly message: string;
}

/** A report path as a repo-relative path, mapped through the declared root. */
function reportPath({
    path,
    root,
    coverageRoot,
}: {
    path: string;
    root: string;
    coverageRoot?: string;
}): string {
    return normaliseCoveragePath({
        path: normaliseCoberturaPath(path),
        root,
        coverageRoot,
        paths: { isAbsolute, relative },
    });
}

/** One metric comparison: the failure, or null when the file passes it. */
function compareFileMetric({
    file,
    metric,
    hit,
    found,
    minimum,
}: {
    file: string;
    metric: "line" | "branch";
    hit: number;
    found: number;
    minimum: number;
}): PerFileFailure | null {
    if (found === 0 || hit * 100 >= minimum * found) {
        return null;
    }
    const needed = Math.ceil((minimum * found) / 100) - hit;
    return {
        file,
        metric,
        hit,
        found,
        minimum,
        message: `${metric} ${formatPercent({ numerator: hit, denominator: found })}% (${hit}/${found}) < ${minimum}% minimum — ${needed} more ${metric} hit${needed === 1 ? "" : "s"} needed`,
    };
}

/** Every per-file metric failure, capped so one report stays readable. */
function checkPerFile({
    files,
    minimums,
    minimumsForFile = () => minimums,
}: {
    files: readonly CoberturaFileSummary[];
    minimums: CoverageMinimums;
    /** Override the floor per file, for a staged migration. */
    minimumsForFile?: (file: CoberturaFileSummary) => CoverageMinimums;
}): {
    /** False when any checked file sits below a per-file minimum. */
    pass: boolean;
    /** Count of files below the floor, before the diagnostic cap. */
    failedFiles: number;
    /** One per failed metric of the first files, in report order. */
    failures: PerFileFailure[];
} {
    const perFile = files
        .map((file) => {
            const floors = minimumsForFile(file);
            return [
                floors.line === undefined
                    ? null
                    : compareFileMetric({
                          file: file.path,
                          metric: "line",
                          hit: file.linesHit,
                          found: file.linesFound,
                          minimum: floors.line,
                      }),
                floors.branch === undefined
                    ? null
                    : compareFileMetric({
                          file: file.path,
                          metric: "branch",
                          hit: file.branchesHit,
                          found: file.branchesFound,
                          minimum: floors.branch,
                      }),
            ].filter((failure): failure is PerFileFailure => failure !== null);
        })
        .filter((failures) => failures.length > 0);
    return {
        pass: perFile.length === 0,
        failedFiles: perFile.length,
        failures: perFile.slice(0, MAX_FILE_FAILURES).flat(),
    };
}

/** The count pair a per-file record carries for a coverage metric. */
function reportMetricCounts(
    file: CoberturaFileSummary,
    metric: CoverageMetric,
): { hit: number; found: number } {
    if (metric === "line") {
        return { hit: file.linesHit, found: file.linesFound };
    }
    if (metric === "branch") {
        return { hit: file.branchesHit, found: file.branchesFound };
    }
    return { hit: 0, found: 0 };
}

/**
 * The per-file floor's failure result, or null when every checked file passes.
 * The floor is the declared `fileMinimums`, else the low
 * `min(80, aggregate line)` default. Cobertura has no per-file function metric,
 * so a declared per-file function floor fails loudly rather than passing
 * unproven. `files` carry repo-relative paths and already exclude any declared
 * exclusion.
 */
function perFileFailure({
    files,
    coverage,
    migrations,
    today,
}: {
    files: readonly CoberturaFileSummary[];
    coverage: CoverageConfig;
    migrations: readonly LegacyMigration[] | undefined;
    today: string;
}): StepResult | null {
    const minimums: CoverageMinimums =
        coverage.fileMinimums ??
        cappedLineFileMinimums({ minimums: coverage.minimums });
    const functionMigration = coverageMigration({
        migrations,
        metric: "function",
    });
    if (minimums.function !== undefined || functionMigration !== undefined) {
        const floor = minimums.function ?? Number(functionMigration?.to ?? 0);
        return failed({
            notice: `dotnet-coverage: per-file function: report format has no per-file function coverage (minimum ${floor}%)`,
        });
    }
    const { pass, failedFiles, failures } = checkPerFile({
        files,
        minimums,
        minimumsForFile: (file) =>
            fileFloorsForFile({
                minimums,
                declared: coverage.fileMinimums,
                migrations,
                isLegacyFile: isBaseFile(file.path),
                today,
            }),
    });
    return pass
        ? null
        : failed({
              notice: `dotnet-coverage: per-file: ${failedFiles} ${failedFiles === 1 ? "file" : "files"} below the floor`,
              errors: failures.map((failure) => ({
                  kind: "finding" as const,
                  file: failure.file,
                  line: 0,
                  column: 0,
                  rule: `coverage/${failure.metric}`,
                  message: failure.message,
              })),
          });
}

type DotNetCoverageFs = Pick<
    FileSystem,
    "readText" | "existsSync" | "list" | "isFileSync"
>;

/** Recursively list files under `dir`, relative to `root`. */
async function filesUnder({
    root,
    dir,
    fs,
}: {
    root: string;
    dir: string;
    fs: Pick<FileSystem, "list">;
}): Promise<string[]> {
    let entries;
    try {
        entries = await fs.list({ path: dir });
    } catch {
        return [];
    }
    const files: string[] = [];
    for (const entry of entries) {
        if (entry.name === ".git" || entry.name === "node_modules") {
            continue;
        }
        const full = join(dir, entry.name);
        if (entry.isDirectory) {
            files.push(...(await filesUnder({ root, dir: full, fs })));
        } else if (entry.isFile) {
            files.push(relative(root, full).replaceAll("\\", "/"));
        }
    }
    return files;
}

/** The literal directory prefix of a report selector, or `.`. */
function reportBase(selector: string): string {
    const literal: string[] = [];
    for (const segment of selector.split("/")) {
        if (isGlob(segment)) {
            break;
        }
        literal.push(segment);
    }
    return literal.join("/") || ".";
}

/** One report selector's matching files, sorted by the caller. */
async function selectorMatches({
    workingRoot,
    selector,
    fs,
}: {
    workingRoot: string;
    selector: string;
    fs: Pick<FileSystem, "existsSync" | "list" | "isFileSync">;
}): Promise<string[]> {
    if (!isGlob(selector)) {
        const full = join(workingRoot, selector);
        return fs.isFileSync({ path: full }) ? [selector] : [];
    }
    const base = reportBase(selector);
    const basePath = join(workingRoot, base);
    if (!fs.existsSync({ path: basePath })) {
        return [];
    }
    const matches = globMatcher(selector);
    return (await filesUnder({ root: workingRoot, dir: basePath, fs })).filter(
        matches,
    );
}

/** Every report file matched by the selectors, deduped and sorted. */
async function reportPaths({
    workingRoot,
    selectors,
    fs,
}: {
    workingRoot: string;
    selectors: readonly string[];
    fs: Pick<FileSystem, "existsSync" | "list" | "isFileSync">;
}): Promise<string[]> {
    const found = new Set<string>();
    for (const selector of selectors) {
        for (const path of await selectorMatches({
            workingRoot,
            selector,
            fs,
        })) {
            found.add(path);
        }
    }
    return [...found].sort(compareStrings);
}

/** The stale-report advisory sentence, naming every ignored report. */
function staleNotice({ stale }: { stale: readonly string[] }): string {
    return `dotnet-coverage: ignored ${stale.length} stale report(s) not written by this run: ${stale.join(", ")}`;
}

/** Default Cobertura report paths, in precedence order. */
const DEFAULT_REPORT_PATHS = [
    COBERTURA_NAME,
    `TestResults/${COBERTURA_NAME}`,
] as const;

/** A merged report plus any pre-existing reports ignored as stale. */
interface LoadedCobertura extends MergedCobertura {
    readonly ignored: readonly string[];
}

/** The fresh subset of `paths` and the stale remainder since `before`. */
function splitFreshReports({
    workingRoot,
    paths,
    before,
}: {
    workingRoot: string;
    paths: string[];
    before: TreeSnapshot;
}): { usable: string[]; stale: string[] } {
    const fresh = new Set(
        changedPaths({
            before,
            after: snapshotFiles({ root: workingRoot, files: paths }),
        }),
    );
    return {
        usable: paths.filter((path) => fresh.has(path)),
        stale: paths.filter((path) => !fresh.has(path)),
    };
}

/** Load the configured `coverage.dotnet.reports` selectors. */
async function loadConfiguredReports({
    workingRoot,
    reports,
    before,
    fs,
}: {
    workingRoot: string;
    reports: readonly string[];
    before: TreeSnapshot;
    fs: DotNetCoverageFs;
}): Promise<StepResult | LoadedCobertura> {
    const paths = await reportPaths({ workingRoot, selectors: reports, fs });
    if (paths.length === 0) {
        return failed({
            notice: `dotnet-coverage: coverage.dotnet.reports matched no report files: ${reports.join(", ")}`,
        });
    }
    const { usable, stale } = splitFreshReports({
        workingRoot,
        paths,
        before,
    });
    if (usable.length === 0) {
        return failed({
            notice: `dotnet-coverage: coverage.dotnet.reports matched no report files written by this run: ${reports.join(", ")}; ${staleNotice({ stale })}`,
        });
    }
    const contents: string[] = [];
    for (const path of usable) {
        contents.push(
            rebaseCoberturaFilenames({
                content: await fs.readText({
                    path: resolve(workingRoot, path),
                }),
                workingRoot,
            }),
        );
    }
    const merged = parseCoberturaReports({ contents });
    if (merged.files.length === 0) {
        return failed({
            notice: `dotnet-coverage: coverage.dotnet.reports matched no per-file Cobertura records${
                stale.length === 0 ? "" : `; ${staleNotice({ stale })}`
            }`,
        });
    }
    return { ...merged, ignored: stale };
}

/** Load the default Cobertura report path or TestResults fallback. */
async function loadDefaultReport({
    workingRoot,
    before,
    fs,
}: {
    workingRoot: string;
    before: TreeSnapshot;
    fs: DotNetCoverageFs;
}): Promise<StepResult | LoadedCobertura> {
    const missingNotice = `dotnet-coverage: no coverage report at ${COBERTURA_NAME} (or TestResults/coverage.cobertura.xml) — coverage.dotnet.command must write the report during this run; reports present before it are stale`;
    const existing: string[] = DEFAULT_REPORT_PATHS.filter((path) =>
        fs.existsSync({ path: join(workingRoot, path) }),
    );
    if (existing.length === 0) {
        return failed({ notice: missingNotice });
    }
    const { usable, stale } = splitFreshReports({
        workingRoot,
        paths: [...DEFAULT_REPORT_PATHS],
        before,
    });
    const report = usable[0];
    if (report === undefined) {
        return failed({
            notice: `${missingNotice}; ${staleNotice({ stale: existing })}`,
        });
    }
    const content = rebaseCoberturaFilenames({
        content: await fs.readText({ path: resolve(workingRoot, report) }),
        workingRoot,
    });
    const summary = parseCobertura({ content });
    const ignoredStale = stale.filter((path) => existing.includes(path));
    if (summary.lineRate.value === 0n && summary.branchRate === undefined) {
        return failed({
            notice:
                ignoredStale.length === 0
                    ? "dotnet-coverage: Cobertura XML contains no coverage data"
                    : `dotnet-coverage: Cobertura XML contains no coverage data; ${staleNotice({ stale: ignoredStale })}`,
        });
    }
    return {
        summary,
        files: parseCoberturaFiles({ content }),
        ignored: ignoredStale,
    };
}

/**
 * Locate, read and parse the Cobertura report: `coverage.cobertura.xml` at
 * the working root or under TestResults/, or the files named by
 * `coverage.dotnet.reports`. Reports unchanged since before the command are
 * stale and ignored, named in the notice. Returns the failed result when the
 * report is missing, stale, or contains no coverage data.
 */
async function loadCoberturaSummary({
    workingRoot,
    reports,
    before,
    fs,
}: {
    workingRoot: string;
    reports?: readonly string[];
    before: TreeSnapshot;
    fs: DotNetCoverageFs;
}): Promise<StepResult | LoadedCobertura> {
    return reports !== undefined
        ? loadConfiguredReports({ workingRoot, reports, before, fs })
        : loadDefaultReport({ workingRoot, before, fs });
}

/** The effective coverage entry, or the clean skip when there is none. */
function coverageEntry(config: DefinedConfig): CoverageConfig | StepResult {
    if (config.dotnet?.disable === true) {
        return skipped({
            notice: "dotnet-coverage: disabled by .defined.json",
        });
    }
    return (
        config.coverage?.dotnet ??
        skipped({
            notice: "dotnet-coverage: no coverage.dotnet entry in .defined.json",
        })
    );
}

/** The stale-report suffix for a result notice, or empty when none. */
function staleSuffixFor({ ignored }: { ignored: readonly string[] }): string {
    return ignored.length === 0 ? "" : `; ${staleNotice({ stale: ignored })}`;
}

/** Snapshot report candidates in the working root before the command. */
async function snapshotReportTargets({
    workingRoot,
    coverageConfig,
    fs,
}: {
    workingRoot: string;
    coverageConfig: CoverageConfig;
    fs: DotNetCoverageFs;
}): Promise<TreeSnapshot> {
    const files =
        coverageConfig.reports === undefined
            ? [...DEFAULT_REPORT_PATHS]
            : await reportPaths({
                  workingRoot,
                  selectors: coverageConfig.reports,
                  fs,
              });
    return snapshotFiles({ root: workingRoot, files });
}

/**
 * Run the .NET coverage step (see the module header): the consumer's command
 * runs in fix mode only, writing the report into the repo; no-fix parses the
 * Cobertura report and enforces the configured minimums against the scratch
 * copy, so a read-only verify never writes. The aggregate is checked first,
 * then the per-file floor over the class records.
 *
 * @param root0 the parameter object
 * @param root0.ctx invocation context (mode, repoRoot, scratch)
 * @param root0.trackedFiles the gate's git-scoped file list
 * @param root0.runner the process runner; injectable for tests
 * @param root0.fs filesystem port slice; injectable for tests
 * @param root0.clock clock port slice; injectable for tests
 * @param root0.process stderr sink for bounded failure output; injectable for tests
 */
export async function runDotNetCoverageStep({
    ctx,
    trackedFiles,
    runner = run,
    fs = nodeFs,
    clock = nodeClock,
    process = nodeProcess,
}: {
    ctx: DotNetCoverageRunContext;
    trackedFiles: string[];
    runner?: Runner;
    fs?: DotNetCoverageFs;
    clock?: Pick<Clock, "todayIso">;
    process?: Pick<ProcessHost, "writeStderrLine">;
}): Promise<StepResult> {
    const config = await loadConfig({ repoRoot: ctx.repoRoot, fs });
    const entry = coverageEntry(config);
    if (!("command" in entry)) {
        return entry;
    }
    const coverageConfig = entry;

    // Repair (#65): coverage generation is verification, not mutation; it runs
    // once, in the authoritative no-fix pass.
    if (ctx.mode === "fix") {
        return skipped({
            notice: "dotnet-coverage: deferred to verification",
        });
    }

    // Read-only verify cannot write a report into /repo, so no-fix runs the
    // consumer's command against a scratch copy of the git scope (shared with
    // the dotnet step via ctx.scratch) and validates the scratch report. A
    // write-capable comply instead keeps the report in the repo.
    const ownsScratch = ctx.scratch === undefined;
    const scratch: Scratch = ctx.scratch ?? { dir: null };
    try {
        const workingRoot = resolveWorkingRoot({
            mode: ctx.mode,
            repoRoot: ctx.repoRoot,
            scratch,
            files: trackedFiles,
            target: ctx.repoWritable === true ? "repo" : undefined,
        });
        return await runCoveragePass({
            ctx,
            trackedFiles,
            coverageConfig,
            config,
            workingRoot,
            scratch,
            runner,
            fs,
            clock,
            process,
        });
    } finally {
        if (ownsScratch) {
            cleanupScratch(scratch);
        }
    }
}

/** Run the consumer command in one resolved root and evaluate its report. */
async function runCoveragePass({
    ctx,
    trackedFiles,
    coverageConfig,
    config,
    workingRoot,
    scratch,
    runner,
    fs,
    clock,
    process,
}: {
    ctx: DotNetCoverageRunContext;
    trackedFiles: string[];
    coverageConfig: CoverageConfig;
    config: DefinedConfig;
    workingRoot: string;
    scratch: Scratch;
    runner: Runner;
    fs: DotNetCoverageFs;
    clock: Pick<Clock, "todayIso">;
    process: Pick<ProcessHost, "writeStderrLine">;
}): Promise<StepResult> {
    const before = await snapshotReportTargets({
        workingRoot,
        coverageConfig,
        fs,
    });
    const target = ctx.repoWritable === true ? "repo" : undefined;
    const { failure, output } = await runScopedCommand({
        mode: ctx.mode,
        repoRoot: ctx.repoRoot,
        scratch,
        trackedFiles,
        command: coverageConfig.command,
        runner,
        target,
        process,
    });
    if (failure !== null) {
        return failed({
            notice: coverageFailureNotice({ failure, output }),
        });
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
    return evaluateCobertura({
        workingRoot,
        trackedFiles,
        coverageConfig,
        migrations,
        retirement,
        notices,
        today: clock.todayIso(),
        before,
        fs,
    });
}

/**
 * The source-population verdict: every declared source file must appear in the
 * report, or carry a declared exclusion. A Cobertura report can omit a project
 * entirely when the command does not instrument it, so the floor never sees it;
 * this check closes that gap. Absent `coverage.dotnet.source` skips it.
 */
function sourcePopulationFailure({
    trackedFiles,
    coverage,
    reportFiles,
    notices,
}: {
    trackedFiles: readonly string[];
    coverage: CoverageConfig;
    /** Report paths, already repo-relative. */
    reportFiles: readonly string[];
    /** Advisory notices a failure keeps in the report. */
    notices: readonly StepNotice[];
}): StepResult | null {
    if (coverage.source !== undefined && reportFiles.length === 0) {
        return failed({
            notice: "dotnet-coverage: coverage.dotnet.source cannot be proven from a summary-only report — enable per-file Cobertura class records or remove source",
            notices,
        });
    }
    const failure = populationFailure({
        ecosystem: "dotnet",
        trackedFiles,
        source: coverage.source,
        exclude: coverage.exclude,
        reportFiles,
        absentMessage:
            "not in the coverage report; add the project to the coverage command, or declare it in coverage.dotnet.exclude",
    });
    return failure === null
        ? null
        : failed({ ...failure, errors: [...failure.errors] });
}

/**
 * Validate the generated Cobertura report against the configured minimums:
 * a missing/empty report or a below-minimum metric is a failure, otherwise a
 * pass naming the achieved line coverage. After the aggregate passes, the
 * declared source population and the per-file floor (declared, or the low
 * default) are checked over the class records; a summary-only report has no
 * per-file data and is judged on the aggregate alone.
 */
/** The per-file floor and stale-migration verdict plus the final suffix. */
function fileFloorVerdict({
    files,
    coverageConfig,
    migrations,
    retirement,
    notices,
    today,
    staleSuffix,
}: {
    files: readonly CoberturaFileSummary[];
    coverageConfig: CoverageConfig;
    migrations: readonly LegacyMigration[] | undefined;
    retirement: string;
    notices: readonly StepNotice[];
    today: string;
    staleSuffix: string;
}): { failure: StepResult | null; suffix: string } {
    const floors: CoverageMinimums =
        coverageConfig.fileMinimums ??
        cappedLineFileMinimums({ minimums: coverageConfig.minimums });
    const gaps = migrationGaps({
        files: files.map((file) => ({
            file: file.path,
            isLegacyFile: isBaseFile(file.path),
            hit: (metric: CoverageMetric) =>
                reportMetricCounts(file, metric).hit,
            found: (metric: CoverageMetric) =>
                reportMetricCounts(file, metric).found,
        })),
        minimums: floors,
        migrations,
    });
    const perFile = perFileFailure({
        files,
        coverage: coverageConfig,
        migrations,
        today,
    });
    if (perFile !== null) {
        return {
            failure: {
                ...perFile,
                notice: `${perFile.notice ?? ""}${migrationSuffix({
                    gaps,
                    today,
                })}${retirement}${staleSuffix}`,
                notices,
            },
            suffix: "",
        };
    }
    const stale = staleMigrationFailure({ prefix: "dotnet-coverage", gaps });
    if (stale !== null) {
        return {
            failure: {
                ...stale,
                notice: `${stale.notice ?? ""}${retirement}${staleSuffix}`,
                notices,
            },
            suffix: "",
        };
    }
    return { failure: null, suffix: migrationSuffix({ gaps, today }) };
}

async function evaluateCobertura({
    workingRoot,
    trackedFiles,
    coverageConfig,
    migrations,
    retirement,
    notices,
    today,
    before,
    fs,
}: {
    workingRoot: string;
    trackedFiles: readonly string[];
    coverageConfig: CoverageConfig;
    migrations: readonly LegacyMigration[] | undefined;
    /** The notice for migrations the branch retired, or an empty string. */
    retirement: string;
    /** Advisory notices the report lifts (retired migrations). */
    notices: readonly StepNotice[];
    today: string;
    before: TreeSnapshot;
    fs: DotNetCoverageFs;
}): Promise<StepResult> {
    const loaded = await loadCoberturaSummary({
        workingRoot,
        reports: coverageConfig.reports,
        before,
        fs,
    });
    if (!("summary" in loaded)) {
        return loaded;
    }
    const { summary, files } = loaded;
    const staleSuffix = staleSuffixFor({ ignored: loaded.ignored });

    const minimums = effectiveMinimums(coverageConfig.minimums);
    const { pass, failures } = checkMinimums({ summary, minimums });

    if (!pass) {
        return failed({
            notice: `dotnet-coverage: ${failures.join("; ")}${staleSuffix}`,
            notices,
        });
    }

    const normalised = files.map((file) => ({
        ...file,
        path: reportPath({
            path: file.path,
            root: workingRoot,
            coverageRoot: coverageConfig.root,
        }),
    }));
    const population = sourcePopulationFailure({
        trackedFiles,
        coverage: coverageConfig,
        reportFiles: normalised.map((file) => file.path),
        notices,
    });
    if (population !== null) {
        return {
            ...population,
            notice: `${population.notice ?? ""}${staleSuffix}`,
        };
    }

    const excluded = (coverageConfig.exclude ?? []).map(globMatcher);
    const judged = normalised.filter(
        (file) => !excluded.some((matches) => matches(file.path)),
    );
    const outcome = fileFloorVerdict({
        files: judged,
        coverageConfig,
        migrations,
        retirement,
        notices,
        today,
        staleSuffix,
    });
    if (outcome.failure !== null) {
        return outcome.failure;
    }

    return passed({
        notice: `dotnet-coverage: ${formatRate(summary.lineRate)}% line${branchRateSuffix(summary)}${outcome.suffix}${retirement}${staleSuffix}`,
        notices,
    });
}
