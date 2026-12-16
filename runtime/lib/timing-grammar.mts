// lib/timing-grammar.mts — the pure grammar of the opt-in `--timings` channel.
//
// `lib/timings.mts` owns the effectful sinks (stderr and the monotonic clock)
// and re-exports this parser so callers keep one import home. Keeping the
// parser in a pure sibling keeps the adapter-surface rule satisfied and lets
// the benchmark harness test the grammar without touching effects.

/** One parsed `defined: timing <label> <ms>ms` line. */
export interface TimingEntry {
    /** Discriminator for a duration line. */
    kind: "timing";
    /** Gate-owned phase/step label; may contain spaces and slashes. */
    label: string;
    /** Duration in whole milliseconds. */
    ms: number;
}

/** One parsed `defined: cache <step> hit=<n> miss=<m>` line. */
export interface CacheEntry {
    /** Discriminator for a cache metric line. */
    kind: "cache";
    /** Gate-owned step id. */
    step: string;
    /** Cache lookups satisfied this run. */
    hits: number;
    /** Cache lookups recomputed this run. */
    misses: number;
}

/** One recognised line from the opt-in `--timings` channel. */
export type ParsedTimingLine = TimingEntry | CacheEntry;

const TIMING_LINE = /^defined: timing (.+) (\d+)ms$/u;
const CACHE_LINE = /^defined: cache (.+) hit=(\d+) miss=(\d+)$/u;

/**
 * Parse the opt-in `--timings` line grammar from captured stderr text.
 * Unrecognised lines (launcher notices, build output) are ignored. The timing
 * label is matched greedily from the right so spaces and slashes survive.
 *
 * @param input The captured stderr text.
 * @param input.text The captured stderr text, split on LF or CRLF.
 * @returns Recognised timing and cache entries in their original order.
 */
export function parseTimingLines({
    text,
}: {
    text: string;
}): ParsedTimingLine[] {
    const parsed: ParsedTimingLine[] = [];
    for (const line of text.split(/\r?\n/u)) {
        const timing = TIMING_LINE.exec(line);
        if (timing !== null) {
            parsed.push({
                kind: "timing",
                label: timing[1]!,
                ms: Number(timing[2]),
            });
            continue;
        }
        const cache = CACHE_LINE.exec(line);
        if (cache !== null) {
            parsed.push({
                kind: "cache",
                step: cache[1]!,
                hits: Number(cache[2]),
                misses: Number(cache[3]),
            });
        }
    }
    return parsed;
}
