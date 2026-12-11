// lib/coverage-population.mts — the source population a coverage report must
// contain.
//
// The per-file floor only binds files the report already lists. A module no
// test loads is absent from a v8 report, so it has no floor at all; a coverage
// command can also exclude a file outright. This module compares a declared
// source population (`coverage.<eco>.source`) with the report's file list, so
// a file cannot leave the denominator silently. The exclusion list is
// base-owned by the ratchet: a branch may remove an exclusion, never add one.

import { globMatcher } from "./glob.mts";

/**
 * The tracked source files the report must contain.
 *
 * A file is in the population when it matches one `source` selector, matches
 * no `exclude` selector, and is a tracked path (the git inventory is the only
 * source of truth).
 *
 * @param input The tracked inventory, the source selectors and the exclusions.
 * @param input.trackedFiles The git inventory.
 * @param input.source Selectors for the files the report must contain.
 * @param input.exclude Selectors for declared exceptions.
 * @returns The matching repo-relative paths, in inventory order.
 */
export function sourcePopulation({
    trackedFiles,
    source,
    exclude = [],
}: {
    trackedFiles: readonly string[];
    source: readonly string[];
    exclude?: readonly string[];
}): string[] {
    const included = source.map(globMatcher);
    const excluded = exclude.map(globMatcher);
    return trackedFiles.filter(
        (file) =>
            included.some((matches) => matches(file)) &&
            !excluded.some((matches) => matches(file)),
    );
}

/**
 * True when no tracked file matches the declared source selectors. A selector
 * set that names nothing is an operator error, never a clean run: the check
 * would otherwise pass by measuring an empty population.
 *
 * @param input The tracked inventory and the source selectors.
 * @param input.trackedFiles The git inventory.
 * @param input.source Selectors for the files the report must contain.
 * @returns True when the selectors match no tracked file.
 */
export function sourceSelectorsMatchNothing({
    trackedFiles,
    source,
}: {
    trackedFiles: readonly string[];
    source: readonly string[];
}): boolean {
    return sourcePopulation({ trackedFiles, source }).length === 0;
}

/**
 * The population files the report does not contain.
 *
 * @param input The expected population and the report's normalised paths.
 * @param input.population The declared source population.
 * @param input.reportFiles The report's normalised paths.
 * @returns The absent paths, in population order.
 */
export function missingSourceFiles({
    population,
    reportFiles,
}: {
    population: readonly string[];
    reportFiles: readonly string[];
}): string[] {
    const present = new Set(reportFiles);
    return population.filter((file) => !present.has(file));
}
