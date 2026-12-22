// runtime/lib/timings.mts — timing-channel shell: stderr sink and node clock.
//
// The pure line grammar lives in core/timing-grammar.mts and the channel
// formatting/measurement decisions live in core/timings.mts; this shell wires
// the stderr adapter and node clock and re-exports the API callers import.

import {
    createTimings as createCoreTimings,
    measure as measureWithClock,
    type ResolvedFormatters,
    type Timings,
    type TimingIdentity,
} from "../core/timings.mts";
import { nodeClock } from "./adapters/clock.mts";
import { writeStderrLine } from "./adapters/process.mts";

export {
    parseRunRecord,
    parseTimingLines,
    runRecordFileName,
    type CacheEntry,
    type FormattersEntry,
    type IdentityEntry,
    type ParsedTimingLine,
    type RunRecord,
    type TimingEntry,
} from "../core/timing-grammar.mts";
export {
    createFormatterTally,
    formatterId,
    RESOLVED_FORMATTERS,
} from "../core/timings.mts";
export type {
    FormatterMode,
    FormatterRow,
    FormatterTally,
    ResolvedFormatters,
    Timings,
    TimingIdentity,
} from "../core/timings.mts";

/** Monotonic milliseconds since process start; never a wall clock. */
export function now(): number {
    return nodeClock.monotonicNow();
}

function writeToStderr(line: string): void {
    writeStderrLine({ line });
}

/**
 * Build a timings sink writing stderr by default.
 *
 * @param input Optional sink and run metadata.
 * @param input.sink Defaults to writing each line to stderr.
 * @param input.identity Optional run identity metadata.
 * @param input.formatters Optional resolved formatter pair.
 * @returns A timings sink.
 */
export function createTimings({
    sink = writeToStderr,
    identity,
    formatters,
}: {
    sink?: (line: string) => void;
    identity?: TimingIdentity;
    formatters?: ResolvedFormatters;
} = {}): Timings {
    return createCoreTimings({ sink, identity, formatters });
}

/**
 * Time `fn` under `label` through the node monotonic clock, reporting its
 * duration even when it throws. With no timings object the run is untouched.
 *
 * @param timings Timings sink, or undefined when instrumentation is off.
 * @param label Gate-owned phase/step label.
 * @param fn Work to time.
 * @returns The work's result.
 */
export async function measure<T>(
    timings: Timings | undefined,
    label: string,
    fn: () => T | Promise<T>,
): Promise<T> {
    return measureWithClock({ timings, label, clock: nodeClock, fn });
}
