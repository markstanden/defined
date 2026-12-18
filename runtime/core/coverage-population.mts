// core/coverage-population.mts — the source population a coverage report must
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

/** One `coverage/source` diagnostic, before a step wraps it in `failed`. */
export interface SourceDiagnostic {
    /** The diagnostic kind every coverage finding carries. */
    readonly kind: "finding";
    /** The file the finding names. */
    readonly file: string;
    /** Always 0: the finding is file-level. */
    readonly line: 0;
    /** Always 0: the finding is file-level. */
    readonly column: 0;
    /** The coverage rule id. */
    readonly rule: "coverage/source";
    /** The remedy sentence. */
    readonly message: string;
}

/** The source-population verdict: a notice and diagnostics, or null when clean. */
export interface PopulationFailure {
    /** The step notice naming the count. */
    readonly notice: string;
    /** One diagnostic per absent source file, or one for the config. */
    readonly errors: readonly SourceDiagnostic[];
}

/**
 * The source-population failure for either coverage ecosystem: an absent
 * declared file, or a selector set that matches nothing. Absent `source` is a
 * clean null.
 *
 * @param input The tracked inventory, the ecosystem, the declared source and
 *   exclusions, the report's normalised paths, and the ecosystem's remedy text.
 * @param input.ecosystem The coverage key (`node` or `dotnet`).
 * @param input.trackedFiles The git inventory.
 * @param input.source The declared source selectors, or undefined when absent.
 * @param input.exclude The declared exceptions to `source`.
 * @param input.reportFiles The report's normalised paths.
 * @param input.absentMessage The remedy sentence naming that ecosystem's keys.
 * @returns The failure to wrap in `failed`, or null when the population is met.
 */
export function populationFailure({
    ecosystem,
    trackedFiles,
    source,
    exclude,
    reportFiles,
    absentMessage,
}: {
    ecosystem: "node" | "dotnet";
    trackedFiles: readonly string[];
    source: readonly string[] | undefined;
    exclude?: readonly string[];
    reportFiles: readonly string[];
    absentMessage: string;
}): PopulationFailure | null {
    if (source === undefined) {
        return null;
    }
    const label = `${ecosystem}-coverage`;
    if (sourceSelectorsMatchNothing({ trackedFiles, source })) {
        return {
            notice: `${label}: coverage.${ecosystem}.source matches no tracked file`,
            errors: [
                {
                    kind: "finding",
                    file: ".defined.json",
                    line: 0,
                    column: 0,
                    rule: "coverage/source",
                    message:
                        "the declared source selectors match no tracked file; correct the glob or remove the key",
                },
            ],
        };
    }
    const population = sourcePopulation({ trackedFiles, source, exclude });
    const missing = missingSourceFiles({ population, reportFiles });
    if (missing.length === 0) {
        return null;
    }
    return {
        notice: `${label}: ${missing.length} source ${missing.length === 1 ? "file is" : "files are"} absent from the report`,
        errors: missing.map((file) => ({
            kind: "finding",
            file,
            line: 0,
            column: 0,
            rule: "coverage/source",
            message: absentMessage,
        })),
    };
}
