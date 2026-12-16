// lib/cache-metrics.mts — the pure half of the content cache.
//
// Content identity (sha256, the labelled identity hash) and the hit/miss
// metric line: no filesystem, no environment, no clock. The cache adapter in
// lib/cache.mts owns the reads, the writes and the root.

import { createHash } from "node:crypto";

/** sha256 hex of a string or byte buffer. */
export function sha256Hex({ data }: { data: string | Buffer }): string {
    return createHash("sha256").update(data).digest("hex");
}

/**
 * Relative module specifiers a config imports, deduplicated in source order.
 * A config that reaches a file outside the hashed set cannot be keyed by its
 * own bytes alone, so the cache bypasses it.
 *
 * @param input the config source text
 * @param input.content full config source
 * @returns the relative specifiers found
 */
export function relativeImportSpecifiers({
    content,
}: {
    content: string;
}): string[] {
    const pattern =
        /\b(?:from|import|require)\b\s*(?:\(\s*)?["'](\.\.?\/[^"']*)["']/gu;
    const specifiers = new Set<string>();
    for (const match of content.matchAll(pattern)) {
        specifiers.add(match[1]!);
    }
    return [...specifiers];
}

/**
 * A stable identity hash from labelled parts. Keys are sorted, so part order
 * never changes the digest; the values must carry every input that can change a
 * result (tool/plugin versions, effective config, ignore policy, env).
 */
export function identityHash({
    parts,
}: {
    parts: Record<string, string>;
}): string {
    const canonical = Object.keys(parts)
        // Explicit code-unit comparator (not localeCompare, which is
        // locale-dependent): the sort only needs to be deterministic and
        // order-independent, and it matches the default sort's ordering.
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
        .map((key) => `${key}\u0000${parts[key]}`)
        .join("\u0001");
    return sha256Hex({ data: canonical });
}

/**
 * Emit the cache hit/miss metric for a step. A no-op without a `notify` sink:
 * cache metrics ride the same opt-in `--timings` channel as phase durations
 * (#71), never the stdout result contract.
 */
export function reportCacheMetric({
    notify,
    step,
    cache,
}: {
    notify?: (line: string) => void;
    step: string;
    cache: { hits: number; misses: number };
}): void {
    notify?.(`defined: cache ${step} hit=${cache.hits} miss=${cache.misses}`);
}
