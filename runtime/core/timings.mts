// core/timings.mts — the pure timing channel: line formatting and measurement.
//
// The shell (`runtime/lib/timings.mts`) owns the stderr sink and the monotonic
// clock read; these decisions take both as injected ports, so formatting and
// duration arithmetic are tested without ambient effects.

/** Destination for timing lines; the gate reports to stderr. */
export interface Timings {
    /** Record one labelled phase/step duration in milliseconds. */
    record(label: string, ms: number): void;
}

/** Identity metadata for one timed run: tested commit SHA, host and tree state. */
export interface TimingIdentity {
    /** Tested commit SHA, or `unknown` when HEAD could not resolve. */
    readonly sha: string;
    /** Host machine name supplied by the launcher, or `unknown`. */
    readonly host: string;
    /** Working-tree state at run time; omitted when git status could not resolve. */
    readonly dirty?: boolean;
}

/** Formatter ids a timed run resolved, as gate-owned names. */
export interface ResolvedFormatters {
    /** Resolved node formatter id, e.g. `prettier`. */
    readonly node: string;
    /** Resolved dotnet formatter id, e.g. `dotnet-format`. */
    readonly dotnet: string;
}

/** Gate-owned formatter ids shared by the command table and resolved pair. */
const PRETTIER_ID = "prettier";
const DOTNET_FORMAT_ID = "dotnet-format";

/** Formatters resolved by default: the house node and dotnet formatters. */
export const RESOLVED_FORMATTERS: ResolvedFormatters = {
    node: PRETTIER_ID,
    dotnet: DOTNET_FORMAT_ID,
};

/** One formatter process shape recognised by its command and optional first arg. */
export interface FormatterRow {
    /** Gate-owned formatter id recorded in timing labels. */
    readonly id: string;
    /** Executable name the formatter is invoked with. */
    readonly cmd: string;
    /** Required first argument; omitted matches any arguments. */
    readonly arg0?: string;
}

/** Prefix of the timing label a formatter process is recorded under. */
export const FORMATTER_TIMING_PREFIX = "formatter/";

/** Formatter command and first-argument table, in report order. */
export const FORMATTERS: readonly FormatterRow[] = [
    { id: PRETTIER_ID, cmd: "prettier" },
    { id: "oxfmt", cmd: "oxfmt" },
    { id: DOTNET_FORMAT_ID, cmd: "dotnet", arg0: "format" },
];

/**
 * The gate-owned formatter id for a child command, or undefined when the
 * command is not a formatter invocation.
 *
 * @param input The command and its arguments.
 * @param input.cmd The executable name.
 * @param input.args The argument vector; its first entry selects a shaped row.
 * @returns The formatter id, or undefined for a non-formatter command.
 */
export function formatterId({
    cmd,
    args = [],
}: {
    cmd: string;
    args?: readonly string[];
}): string | undefined {
    const row = FORMATTERS.find(
        (candidate) =>
            candidate.cmd === cmd &&
            (candidate.arg0 === undefined || candidate.arg0 === args[0]),
    );
    return row?.id;
}

/** Monotonic elapsed-time source; injected so this module stays pure. */
export interface MonotonicClock {
    /** Monotonic milliseconds since process start; never a wall clock. */
    monotonicNow(): number;
}

/**
 * Build a timings sink that formats the optional identity and formatters
 * metadata lines and rounded duration lines to the injected sink.
 *
 * @param input The sink and optional run metadata.
 * @param input.sink Receives each timing-channel line.
 * @param input.identity Run identity metadata; omitted writes no identity line.
 * @param input.formatters Resolved formatter pair; omitted writes no formatters line.
 * @returns A timings sink writing to `input.sink`.
 */
export function createTimings({
    sink,
    identity,
    formatters,
}: {
    sink: (line: string) => void;
    identity?: TimingIdentity;
    formatters?: ResolvedFormatters;
}): Timings {
    if (identity !== undefined) {
        let dirty = "";
        if (identity.dirty !== undefined) {
            dirty = identity.dirty ? " dirty=yes" : " dirty=no";
        }
        sink(
            `defined: identity sha=${identity.sha} host=${identity.host}${dirty}`,
        );
    }
    if (formatters !== undefined) {
        sink(
            `defined: formatters node=${formatters.node} dotnet=${formatters.dotnet}`,
        );
    }
    return {
        record(label, ms) {
            sink(`defined: timing ${label} ${Math.round(ms)}ms`);
        },
    };
}

/**
 * Time `fn` under `label` with an injected monotonic clock, reporting its
 * duration even when it throws. With no timings object the work runs untouched
 * and the clock is never read.
 *
 * @param input The timings sink, label, clock and work.
 * @param input.timings Timings sink, or undefined when instrumentation is off.
 * @param input.label Gate-owned phase/step label.
 * @param input.clock Monotonic clock source used for the elapsed duration.
 * @param input.fn Work to time.
 * @returns The work's result.
 */
export async function measure<T>({
    timings,
    label,
    clock,
    fn,
}: {
    timings: Timings | undefined;
    label: string;
    clock: MonotonicClock;
    fn: () => T | Promise<T>;
}): Promise<T> {
    if (!timings) {
        return fn();
    }
    const start = clock.monotonicNow();
    try {
        return await fn();
    } finally {
        timings.record(label, clock.monotonicNow() - start);
    }
}

/** Pass mode a formatter tally reports its durations under. */
export type FormatterMode = "fix" | "no-fix";

/** Aggregates formatter-process durations for one pass. */
export interface FormatterTally {
    /** Time one formatter invocation under its id, summing into the pass total. */
    time<T>({ id, fn }: { id: string; fn: () => T | Promise<T> }): Promise<T>;
    /** Emit one `<mode>` timing line per formatter seen, in table order. */
    flush({ timings, mode }: { timings: Timings; mode: FormatterMode }): void;
}

/**
 * Build a tally that sums repeated formatter invocations by id with an injected
 * monotonic clock, emitting nothing until `flush`.
 *
 * @param input The clock source used for each invocation's elapsed duration.
 * @param input.clock Monotonic clock; never read when no invocation is timed.
 * @returns A tally that records per-formatter totals on `flush`.
 */
export function createFormatterTally({
    clock,
}: {
    clock: MonotonicClock;
}): FormatterTally {
    const totals = new Map<string, number>();
    const collector: Timings = {
        record(label, ms) {
            totals.set(label, (totals.get(label) ?? 0) + ms);
        },
    };
    return {
        time({ id, fn }) {
            return measure({ timings: collector, label: id, clock, fn });
        },
        flush({ timings, mode }) {
            for (const row of FORMATTERS) {
                const ms = totals.get(row.id);
                if (ms !== undefined) {
                    timings.record(
                        `${FORMATTER_TIMING_PREFIX}${mode}/${row.id}`,
                        ms,
                    );
                }
            }
        },
    };
}
