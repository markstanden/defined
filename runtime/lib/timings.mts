// lib/timings.mts — opt-in monotonic timings for the gate (issue #71).
//
// The stdout contract is exactly one JSON result line and instrumentation never
// touches it: timings are human-readable lines on stderr, opt-in via
// `--timings`. Every duration comes from a monotonic clock (`performance.now`),
// so cold and warm runs compare without wall-clock skew. Labels are gate-owned
// phase/step names — never command text, arguments or environment — so no
// command credential can reach the log. Cache hit/miss metrics arrive with the
// caches (#67/#68); this module is the basic step/phase baseline first.

/** Destination for timing lines; the gate reports to stderr. */
export interface Timings {
    /** Record one labelled phase/step duration in milliseconds. */
    record(label: string, ms: number): void;
}

// The channel grammar lives in a pure sibling module; re-exported here so
// `runtime/lib/timings.mts` stays the one home for the timing channel API.
export {
    parseTimingLines,
    type CacheEntry,
    type ParsedTimingLine,
    type TimingEntry,
} from "./timing-grammar.mts";

/** Monotonic milliseconds since process start; never a wall clock. */
export function now(): number {
    return performance.now();
}

/**
 * Format an instant as its UTC ISO date (`YYYY-MM-DD`), the grammar migration
 * deadlines use.
 *
 * @param input Optional clock seam.
 * @param input.now Supplies the instant (defaults to the current time).
 * @returns The UTC date portion.
 */
export function todayIso({
    now = () => new Date(),
}: {
    now?: () => Date;
} = {}): string {
    return now().toISOString().slice(0, 10);
}

/**
 * Write one newline-terminated line to stderr.
 *
 * @param input The line to write.
 * @param input.line Line text without a trailing newline.
 */
export function writeStderrLine({ line }: { line: string }): void {
    process.stderr.write(`${line}\n`);
}

function writeToStderr(line: string): void {
    writeStderrLine({ line });
}

/**
 * A timings sink. Durations are rounded to whole milliseconds: they guide
 * optimisation, they are not a billing record.
 *
 * Why use adapter-surface here: the default `sink` references the effectful
 * `writeToStderr` local without calling it, so the reach model cannot follow
 * the wiring. The seam is deliberate: tests inject a sink, the gate writes
 * stderr, and the alternative — a caller-supplied default at every site —
 * would spread the same wiring across every step.
 */
export function createTimings({
    sink = writeToStderr,
}: {
    sink?: (line: string) => void;
} = {}): Timings {
    return {
        record(label, ms) {
            sink(`defined: timing ${label} ${Math.round(ms)}ms`);
        },
    };
}

/**
 * Time `fn` under `label`, reporting its duration even when it throws. With no
 * timings object the run is untouched — instrumentation is free when off.
 */
export async function measure<T>(
    timings: Timings | undefined,
    label: string,
    fn: () => T | Promise<T>,
): Promise<T> {
    if (!timings) {
        return fn();
    }
    const start = now();
    try {
        return await fn();
    } finally {
        timings.record(label, now() - start);
    }
}
