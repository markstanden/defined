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

/** Monotonic elapsed-time source; injected so this module stays pure. */
export interface MonotonicClock {
    /** Monotonic milliseconds since process start; never a wall clock. */
    monotonicNow(): number;
}

/**
 * Build a timings sink that formats the optional identity line and rounded
 * duration lines to the injected sink.
 *
 * @param input The sink and optional run identity.
 * @param input.sink Receives each timing-channel line.
 * @param input.identity Run identity metadata; omitted writes no identity line.
 * @returns A timings sink writing to `input.sink`.
 */
export function createTimings({
    sink,
    identity,
}: {
    sink: (line: string) => void;
    identity?: TimingIdentity;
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
