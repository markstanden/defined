// lib/timings.mts — opt-in monotonic timings for the gate (issue #71).
//
// The stdout contract is exactly one JSON result line and instrumentation never
// touches it: timings are human-readable lines on stderr, opt-in via
// `--timings`. Every duration comes from a monotonic clock (`performance.now`),
// so cold and warm runs compare without wall-clock skew. Labels are gate-owned
// phase/step names — never command text, arguments or environment — so no
// command credential can reach the log. The optional identity line carries the
// tested commit SHA and host machine name before the first duration. Cache
// hit/miss metrics arrive with the caches (#67/#68).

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

// The channel grammar lives in a pure sibling module; re-exported here so
// `runtime/lib/timings.mts` stays the one home for the timing channel API.
import { writeStderrLine } from "./adapters/process.mts";
export {
    parseRunRecord,
    parseTimingLines,
    runRecordFileName,
    type CacheEntry,
    type IdentityEntry,
    type ParsedTimingLine,
    type RunRecord,
    type TimingEntry,
} from "../core/timing-grammar.mts";

/** Monotonic milliseconds since process start; never a wall clock. */
export function now(): number {
    return performance.now();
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
    identity,
}: {
    sink?: (line: string) => void;
    identity?: TimingIdentity;
} = {}): Timings {
    if (identity !== undefined) {
        const dirty =
            identity.dirty === undefined
                ? ""
                : ` dirty=${identity.dirty ? "yes" : "no"}`;
        sink(
            `defined: identity sha=${identity.sha} host=${identity.host}${dirty}`,
        );
    }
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
