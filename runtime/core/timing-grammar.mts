// core/timing-grammar.mts — the pure grammar of the opt-in `--timings` channel.
//
// `lib/timings.mts` owns the effectful sinks (stderr and the monotonic clock)
// and re-exports this parser so callers keep one import home. Keeping the
// parser in a pure sibling keeps the adapter-surface rule satisfied and lets
// the benchmark harness test the grammar without touching effects.

import type { ResultVerb } from "./argv.mts";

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

/** One parsed `defined: identity sha=<sha> host=<host> [dirty=<yes|no>]` line. */
export interface IdentityEntry {
    /** Discriminator for the run identity metadata line. */
    kind: "identity";
    /** Tested commit SHA, or `unknown` when HEAD could not resolve. */
    sha: string;
    /** Host machine name supplied by the launcher, or `unknown`. */
    host: string;
    /** Working-tree state at run time; absent on records written before it was recorded. */
    dirty?: boolean;
}

/** One parsed `defined: formatters node=<id> dotnet=<id>` line. */
export interface FormattersEntry {
    /** Discriminator for the resolved-formatters metadata line. */
    kind: "formatters";
    /** Resolved node formatter id (gate-owned name). */
    node: string;
    /** Resolved dotnet formatter id (gate-owned name). */
    dotnet: string;
}

/** One recognised line from the opt-in `--timings` channel. */
export type ParsedTimingLine =
    TimingEntry | CacheEntry | IdentityEntry | FormattersEntry;

/** A persisted `--timings` run record: channel entries and the stdout verdict. */
export interface RunRecord {
    /** Recognised `defined:` channel lines, in the order they were emitted. */
    entries: ParsedTimingLine[];
    /** The single stdout result line the run printed, or null when absent. */
    verdict: string | null;
}

const TIMING_LINE = /^defined: timing (.+) (\d+)ms$/u;
const CACHE_LINE = /^defined: cache (.+) hit=(\d+) miss=(\d+)$/u;
const IDENTITY_LINE =
    /^defined: identity sha=(\S+) host=(\S+)(?: dirty=(yes|no))?$/u;
const FORMATTERS_LINE = /^defined: formatters node=(\S+) dotnet=(\S+)$/u;

/**
 * Parse the opt-in `--timings` line grammar from captured stderr text.
 * Unrecognised lines (launcher notices, build output) are ignored. The timing
 * label is matched greedily from the right so spaces and slashes survive.
 *
 * @param input The captured stderr text.
 * @param input.text The captured stderr text, split on LF or CRLF.
 * @returns Recognised timing, cache, identity and formatters entries in their
 *   original order.
 */
export function parseTimingLines({
    text,
}: {
    text: string;
}): ParsedTimingLine[] {
    const parsed: ParsedTimingLine[] = [];
    for (const line of text.split(/\r?\n/u)) {
        const entry = parseChannelLine({ line });
        if (entry !== undefined) {
            parsed.push(entry);
        }
    }
    return parsed;
}

/** Parse one `defined:` channel line, or undefined when it matches no grammar. */
function parseChannelLine({
    line,
}: {
    line: string;
}): ParsedTimingLine | undefined {
    const identity = IDENTITY_LINE.exec(line);
    if (identity !== null) {
        const dirty = identity[3];
        return {
            kind: "identity",
            sha: identity[1]!,
            host: identity[2]!,
            ...(dirty === undefined ? {} : { dirty: dirty === "yes" }),
        };
    }
    const formatters = FORMATTERS_LINE.exec(line);
    if (formatters !== null) {
        return {
            kind: "formatters",
            node: formatters[1]!,
            dotnet: formatters[2]!,
        };
    }
    const timing = TIMING_LINE.exec(line);
    if (timing !== null) {
        return {
            kind: "timing",
            label: timing[1]!,
            ms: Number(timing[2]),
        };
    }
    const cache = CACHE_LINE.exec(line);
    if (cache === null) {
        return undefined;
    }
    return {
        kind: "cache",
        step: cache[1]!,
        hits: Number(cache[2]),
        misses: Number(cache[3]),
    };
}

/**
 * Parse a persisted run record: the `defined:` channel lines the run emitted
 * on stderr plus its single stdout result line. The verdict is the last
 * non-empty line when it is not itself a channel line; a record with no
 * verdict line reports `null` rather than inventing one.
 *
 * @param input The recorded text.
 * @param input.text The file contents.
 * @returns The parsed channel entries in order and the verdict line.
 */
export function parseRunRecord({ text }: { text: string }): RunRecord {
    const entries = parseTimingLines({ text });
    const lines = text.split(/\r?\n/u).filter((line) => line.trim() !== "");
    const last = lines.at(-1)?.trim();
    const verdict =
        last === undefined || last.startsWith("defined: ") ? null : last;
    return { entries, verdict };
}

/**
 * The cache-volume filename that holds one verb's last timed run.
 *
 * @param input The verb the record belongs to.
 * @param input.verb The recorded verb.
 * @returns The flat filename inside the cache directory.
 */
export function runRecordFileName({ verb }: { verb: ResultVerb }): string {
    return `run-${verb}.log`;
}
