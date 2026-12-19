// core/perf-bench.mts — the pure half of the benchmark harness.
//
// Argument parsing, cold-volume selection, run statistics, comparison and the
// Markdown table live here so they are covered by the gate's suite without
// spawning a container. `tools/perf/bench.mts` is the effect adapter: it
// resolves metadata, spawns the gate and prints the rendered report.
// No filesystem, environment, subprocess or clock access.

import type { ParsedTimingLine } from "./timing-grammar.mts";

/** The result verbs the harness can benchmark. */
export type BenchVerb = "comply" | "verify" | "scan";

/** Parsed command-line options for one benchmark invocation. */
export interface BenchOptions {
    /** Checkout paths to benchmark; defaults to the invocation directory. */
    repos: string[];
    /** Runs per checkout (the first is cold-ish, the rest form the warm median). */
    runs: number;
    /** Gate verb to run. */
    verb: BenchVerb;
    /** Remove the two checkout-labelled pin volumes before the first run. */
    cold: boolean;
    /** Optional path to save the raw run document as JSON. */
    json?: string;
    /** Optional saved document to diff warm medians against. */
    compare?: string;
}

/** A parsed benchmark command: help or a run with options. */
export type BenchInvocation =
    { kind: "help" } | { kind: "run"; options: BenchOptions };

/** Host and checkout facts shown in the report header. */
export interface CheckoutMetadata {
    /** Resolved checkout path. */
    repo: string;
    /** Checkout HEAD commit. */
    head: string;
    /** Gate pin (launcher config version or shim tool pin hash). */
    pin: string;
    /** Launcher kind used (`shim` or `defined`). */
    launcher: string;
    /** Host CPU count. */
    cores: number;
    /** Host CPU model name. */
    cpu: string;
}

/** One gate run's parsed timing-channel entries and exit status. */
export interface ParsedBenchRun {
    /** One-based run number. */
    index: number;
    /** Process exit status; non-zero still carries timings when the gate ran. */
    status: number;
    /** Timing and cache entries parsed from stderr. */
    entries: readonly ParsedTimingLine[];
}

/** One checkout's raw runs. */
export interface CheckoutBench {
    /** Checkout identity and host facts. */
    metadata: CheckoutMetadata;
    /** Raw runs in execution order. */
    runs: readonly ParsedBenchRun[];
}

/** The raw benchmark document saved by `--json` and read by `--compare`. */
export interface BenchDocument {
    /** Document format version. */
    version: 1;
    /** Verb benchmarked for every checkout in the document. */
    verb: BenchVerb;
    /** Configured runs per checkout. */
    runsPerCheckout: number;
    /** Whether volumes were removed before the first run. */
    cold: boolean;
    /** Per-checkout raw runs. */
    checkouts: readonly CheckoutBench[];
}

/** One row of the timing table: first run and warm median for a label. */
export interface LabelSummary {
    /** Gate timing label. */
    label: string;
    /** Duration in the first run, or null when absent. */
    first: number | null;
    /** Median of runs after the first, or null when absent. */
    warmMedian: number | null;
}

const USAGE =
    "usage: node tools/perf/bench.mts [--repo <path>] ... [--runs N] [--verb comply|verify|scan] [--cold] [--json <file>] [--compare <file>]";

const BENCH_VERBS: ReadonlySet<BenchVerb> = new Set([
    "comply",
    "verify",
    "scan",
]);

/** Parsed command-line options as each flag is applied in order. */
export interface BenchParseState {
    /** Checkout paths collected so far. */
    repos: readonly string[];
    /** Runs per checkout. */
    runs: number;
    /** Gate verb to run. */
    verb: BenchVerb;
    /** Remove the two checkout-labelled pin volumes before the first run. */
    cold: boolean;
    /** Optional path to save the raw run document as JSON. */
    json?: string;
    /** Optional saved document to diff warm medians against. */
    compare?: string;
}

type FlagSpec =
    | {
          readonly kind: "flag";
          readonly apply: (state: BenchParseState) => BenchParseState;
      }
    | {
          readonly kind: "value";
          readonly missing: string;
          readonly apply: (
              state: BenchParseState,
              value: string,
          ) => BenchParseState;
      };

function parseRunCount({ value }: { value: string }): number {
    const valid =
        /^[1-9]\d*$/u.test(value) && Number.isSafeInteger(Number(value));
    if (!valid) {
        throw new Error(`--runs must be a positive integer: ${value}`);
    }
    return Number(value);
}

function parseBenchVerb({ value }: { value: string }): BenchVerb {
    if (!BENCH_VERBS.has(value as BenchVerb)) {
        throw new Error(
            `unknown verb '${value}' — expected comply, verify or scan`,
        );
    }
    return value as BenchVerb;
}

const FLAG_SPECS: Record<string, FlagSpec> = {
    "--repo": {
        kind: "value",
        missing: "--repo needs a path",
        apply: (state, value) => ({
            ...state,
            repos: [...state.repos, value],
        }),
    },
    "--runs": {
        kind: "value",
        missing: "--runs needs a value",
        apply: (state, value) => ({
            ...state,
            runs: parseRunCount({ value }),
        }),
    },
    "--verb": {
        kind: "value",
        missing: "--verb needs a value",
        apply: (state, value) => ({
            ...state,
            verb: parseBenchVerb({ value }),
        }),
    },
    "--json": {
        kind: "value",
        missing: "--json needs a file path",
        apply: (state, value) => ({ ...state, json: value }),
    },
    "--compare": {
        kind: "value",
        missing: "--compare needs a file path",
        apply: (state, value) => ({ ...state, compare: value }),
    },
    "--cold": {
        kind: "flag",
        apply: (state) => ({ ...state, cold: true }),
    },
};

function flagSpec(flag: string): FlagSpec | undefined {
    return Object.hasOwn(FLAG_SPECS, flag) ? FLAG_SPECS[flag] : undefined;
}

/**
 * Apply one benchmark flag to a parse state, returning the next state without
 * writing the input. A value flag requires `value`; `--cold` ignores it.
 *
 * @param input The current state and the flag to apply.
 * @param input.state The parse state to transition from.
 * @param input.flag The flag name, such as `--runs`.
 * @param input.value The flag's value, when the flag takes one.
 * @returns The next parse state.
 * @throws When the flag is unknown, a value flag's value is missing, or the
 * value is invalid.
 */
export function applyBenchFlag({
    state,
    flag,
    value,
}: {
    state: BenchParseState;
    flag: string;
    value?: string;
}): BenchParseState {
    const spec = flagSpec(flag);
    if (spec === undefined) {
        throw new Error(`unexpected argument: ${flag}`);
    }
    if (spec.kind === "flag") {
        return spec.apply(state);
    }
    if (value === undefined) {
        throw new Error(spec.missing);
    }
    return spec.apply(state, value);
}

function benchOptions({
    state,
    cwd,
}: {
    state: BenchParseState;
    cwd: string;
}): BenchOptions {
    return {
        repos: state.repos.length === 0 ? [cwd] : [...state.repos],
        runs: state.runs,
        verb: state.verb,
        cold: state.cold,
        ...(state.json === undefined ? {} : { json: state.json }),
        ...(state.compare === undefined ? {} : { compare: state.compare }),
    };
}

/**
 * The harness usage line.
 *
 * @returns The one-line usage text.
 */
export function benchUsage(): string {
    return USAGE;
}

/**
 * Parse benchmark command-line arguments. `--repo` is repeatable; absent
 * repos default to `cwd`. Throws a concise Error on invalid input.
 *
 * @param input The raw arguments and invocation directory.
 * @param input.argv Arguments after the script name.
 * @param input.cwd Directory used when no `--repo` is given.
 * @returns Help or the parsed run options.
 * @throws When an argument is unknown or a value is missing/invalid.
 */
export function parseBenchArgs({
    argv,
    cwd,
}: {
    argv: readonly string[];
    cwd: string;
}): BenchInvocation {
    if (argv.includes("--help") || argv.includes("-h")) {
        return { kind: "help" };
    }
    let state: BenchParseState = {
        repos: [],
        runs: 3,
        verb: "verify",
        cold: false,
    };
    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index]!;
        const takesValue = flagSpec(arg)?.kind === "value";
        const value = takesValue ? argv[index + 1] : undefined;
        state = applyBenchFlag({ state, flag: arg, value });
        if (takesValue) {
            index += 1;
        }
    }
    return { kind: "run", options: benchOptions({ state, cwd }) };
}

/**
 * Select the pin-keyed volumes to remove for `--cold`: only the `defined-node-`
 * and `defined-cache-` volumes from the engine's label-filtered listing.
 *
 * @param input The engine's volume names for this checkout's label.
 * @param input.names The candidate volume names.
 * @returns The volume names safe to remove.
 */
export function coldVolumesToRemove({
    names,
}: {
    names: readonly string[];
}): string[] {
    return names.filter(
        (name) =>
            name.startsWith("defined-node-") ||
            name.startsWith("defined-cache-"),
    );
}

/**
 * Median of a number list; empty returns null. Even counts average the two
 * middle values.
 *
 * @param input The numbers to summarise.
 * @param input.values The unsorted numbers.
 * @returns The median, or null for an empty list.
 */
export function median({
    values,
}: {
    values: readonly number[];
}): number | null {
    if (values.length === 0) {
        return null;
    }
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    if (sorted.length % 2 === 1) {
        return sorted[middle]!;
    }
    return (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function collectLabelValues({ checkout }: { checkout: CheckoutBench }): {
    labels: string[];
    values: Map<string, Map<number, number>>;
} {
    const labels: string[] = [];
    const values = new Map<string, Map<number, number>>();
    for (let runIndex = 0; runIndex < checkout.runs.length; runIndex += 1) {
        const run = checkout.runs[runIndex]!;
        for (const entry of run.entries) {
            if (entry.kind !== "timing") {
                continue;
            }
            let byRun = values.get(entry.label);
            if (byRun === undefined) {
                byRun = new Map<number, number>();
                values.set(entry.label, byRun);
                labels.push(entry.label);
            }
            byRun.set(runIndex, entry.ms);
        }
    }
    return { labels, values };
}

function warmValues({
    byRun,
    runCount,
}: {
    byRun: ReadonlyMap<number, number>;
    runCount: number;
}): number[] {
    const warm: number[] = [];
    for (let runIndex = 1; runIndex < runCount; runIndex += 1) {
        const value = byRun.get(runIndex);
        if (value !== undefined) {
            warm.push(value);
        }
    }
    return warm;
}

/**
 * Summarise one checkout's runs: first-run duration and median of the warm
 * runs (all runs after the first), in first-seen label order. Cache lines are
 * not timing labels and are ignored here.
 *
 * @param input The checkout to summarise.
 * @param input.checkout The checkout's raw runs.
 * @returns One row per timing label.
 */
export function summariseCheckout({
    checkout,
}: {
    checkout: CheckoutBench;
}): LabelSummary[] {
    const { labels, values } = collectLabelValues({ checkout });
    return labels.map((label) => {
        const byRun = values.get(label)!;
        return {
            label,
            first: byRun.get(0) ?? null,
            warmMedian: median({
                values: warmValues({
                    byRun,
                    runCount: checkout.runs.length,
                }),
            }),
        };
    });
}

interface CheckoutSummary {
    metadata: CheckoutMetadata;
    rows: LabelSummary[];
}

type RowsByLabel = Map<string, LabelSummary>;

function summariseDocument({
    document,
}: {
    document: BenchDocument;
}): CheckoutSummary[] {
    return document.checkouts.map((checkout) => ({
        metadata: checkout.metadata,
        rows: summariseCheckout({ checkout }),
    }));
}

function rowsAsMap({ rows }: { rows: readonly LabelSummary[] }): RowsByLabel {
    return new Map(rows.map((row) => [row.label, row] as const));
}

function baselineMaps({
    baseline,
}: {
    baseline?: BenchDocument;
}): Map<string, RowsByLabel> {
    if (baseline === undefined) {
        return new Map();
    }
    const entries: [string, RowsByLabel][] = baseline.checkouts.map(
        (checkout) => [
            checkout.metadata.repo,
            rowsAsMap({ rows: summariseCheckout({ checkout }) }),
        ],
    );
    return new Map(entries);
}

function labelsInOrder({
    summaries,
}: {
    summaries: readonly CheckoutSummary[];
}): string[] {
    const labels: string[] = [];
    for (const summary of summaries) {
        for (const row of summary.rows) {
            if (!labels.includes(row.label)) {
                labels.push(row.label);
            }
        }
    }
    return labels;
}

function metadataTableLines({
    summaries,
}: {
    summaries: readonly CheckoutSummary[];
}): string[] {
    return [
        "| checkout | HEAD | pin | launcher | cores | CPU |",
        "| --- | --- | --- | --- | ---: | --- |",
        ...summaries.map(
            ({ metadata }) =>
                `| ${metadata.repo} | ${metadata.head} | ${metadata.pin} | ${metadata.launcher} | ${metadata.cores} | ${metadata.cpu} |`,
        ),
    ];
}

function columnHeaders({
    summaries,
    comparing,
}: {
    summaries: readonly CheckoutSummary[];
    comparing: boolean;
}): string {
    return summaries
        .flatMap(({ metadata }) =>
            comparing
                ? [
                      `${metadata.repo} first`,
                      `${metadata.repo} warm median`,
                      `${metadata.repo} Δ warm`,
                  ]
                : [`${metadata.repo} first`, `${metadata.repo} warm median`],
        )
        .join(" | ");
}

function alignmentCells({
    summaries,
    comparing,
}: {
    summaries: readonly CheckoutSummary[];
    comparing: boolean;
}): string {
    const cells = comparing ? ["---:", "---:", "---:"] : ["---:", "---:"];
    return summaries.flatMap(() => cells).join(" | ");
}

function formatDuration(value: number | null): string {
    if (value === null) {
        return "—";
    }
    return Number.isInteger(value) ? `${value}ms` : `${value.toFixed(1)}ms`;
}

function formatDelta(value: number | null): string {
    if (value === null) {
        return "—";
    }
    const duration = formatDuration(value);
    return value > 0 ? `+${duration}` : duration;
}

function baselineRowFor({
    baselineByRepo,
    repo,
    label,
}: {
    baselineByRepo: ReadonlyMap<string, RowsByLabel>;
    repo: string;
    label: string;
}): LabelSummary | undefined {
    const rows = baselineByRepo.get(repo);
    if (rows === undefined) {
        return undefined;
    }
    return rows.get(label);
}

function warmDelta({
    current,
    baseline,
}: {
    current: LabelSummary | undefined;
    baseline: LabelSummary | undefined;
}): number | null {
    if (current === undefined || baseline === undefined) {
        return null;
    }
    if (current.warmMedian === null || baseline.warmMedian === null) {
        return null;
    }
    return current.warmMedian - baseline.warmMedian;
}

function renderCells({
    label,
    summaries,
    rowsByCheckout,
    baselineByRepo,
    comparing,
}: {
    label: string;
    summaries: readonly CheckoutSummary[];
    rowsByCheckout: readonly RowsByLabel[];
    baselineByRepo: ReadonlyMap<string, RowsByLabel>;
    comparing: boolean;
}): string[] {
    return summaries.flatMap(({ metadata }, index) => {
        const row = rowsByCheckout[index]!.get(label);
        const first = formatDuration(row?.first ?? null);
        const warm = formatDuration(row?.warmMedian ?? null);
        if (!comparing) {
            return [first, warm];
        }
        const baseline = baselineRowFor({
            baselineByRepo,
            repo: metadata.repo,
            label,
        });
        return [
            first,
            warm,
            formatDelta(warmDelta({ current: row, baseline })),
        ];
    });
}

/**
 * Render the benchmark document as Markdown: a metadata header naming each
 * checkout's HEAD, pin, launcher, core count and CPU, then one table with a
 * row per label and first/warm-median columns per checkout. With a baseline,
 * a signed warm-median delta column is added per checkout.
 *
 * @param input The current document and optional baseline document.
 * @param input.document The current benchmark document.
 * @param input.baseline Saved document to compare warm medians against.
 * @returns The Markdown report, ending in a newline.
 */
export function renderBenchmark({
    document,
    baseline,
}: {
    document: BenchDocument;
    baseline?: BenchDocument;
}): string {
    const summaries = summariseDocument({ document });
    const rowsByCheckout = summaries.map((summary) =>
        rowsAsMap({ rows: summary.rows }),
    );
    const baselineByRepo = baselineMaps({ baseline });
    const comparing = baseline !== undefined;
    const lines = [
        "# Defined gate benchmark",
        "",
        `Verb: ${document.verb}; runs per checkout: ${document.runsPerCheckout}; cold volumes: ${document.cold ? "yes" : "no"}.`,
        "",
        ...metadataTableLines({ summaries }),
        "",
        `| label | ${columnHeaders({ summaries, comparing })} |`,
        `| --- | ${alignmentCells({ summaries, comparing })} |`,
        ...labelsInOrder({ summaries }).map(
            (label) =>
                `| ${label} | ${renderCells({
                    label,
                    summaries,
                    rowsByCheckout,
                    baselineByRepo,
                    comparing,
                }).join(" | ")} |`,
        ),
        "",
    ];
    return lines.join("\n");
}
