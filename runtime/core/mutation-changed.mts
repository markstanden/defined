// core/mutation-changed.mts — the pure half of the changed-module mutation job.
//
// The job is separate from `verify` because a read-only verify runs in a
// scratch copy with no `.git`: it cannot compute a changed-file list. This
// module answers the two questions the job asks before it runs Stryker:
// which changed files are in the mutate scope, and which survivors are new
// against the base revision's ledger. No filesystem, no git, no Stryker.

import { globMatcher } from "../core/glob.mts";
import { compareSurvivors, type Survivor } from "../core/mutation-report.mts";

/** True when a repo-relative path is in the audit's mutate scope. */
export function isMutatedPath({
    path,
    mutate,
}: {
    /** Repo-relative path. */
    path: string;
    /** The mutate selectors, `!`-prefixed for exclusions. */
    mutate: readonly string[];
}): boolean {
    const includes = mutate
        .filter((selector) => !selector.startsWith("!"))
        .map(globMatcher);
    const excludes = mutate
        .filter((selector) => selector.startsWith("!"))
        .map((selector) => globMatcher(selector.slice(1)));
    return (
        includes.some((matches) => matches(path)) &&
        !excludes.some((matches) => matches(path))
    );
}

/**
 * The changed files the audit can mutate.
 *
 * @param input The changed paths and the mutate selectors.
 * @param input.changedFiles The paths the diff names.
 * @param input.mutate The mutate selectors, `!`-prefixed for exclusions.
 * @returns The paths in the mutate scope, in changed order.
 */
export function changedModules({
    changedFiles,
    mutate,
}: {
    changedFiles: readonly string[];
    mutate: readonly string[];
}): string[] {
    return changedFiles.filter((path) => isMutatedPath({ path, mutate }));
}

/**
 * The survivors a change adds, restricted to the modules it touched. A
 * survivor present in the base ledger is grandfathered; a moved survivor is
 * unchanged because identity ignores line and column.
 *
 * @param input The base ledger, the current ledger and the changed modules.
 * @param input.baseline The base revision's survivor ledger.
 * @param input.current The changed run's survivor ledger.
 * @param input.modules The modules the change touched.
 * @returns The added survivors in those modules, in current-ledger order.
 */
export function newSurvivors({
    baseline,
    current,
    modules,
}: {
    baseline: readonly Survivor[];
    current: readonly Survivor[];
    modules: readonly string[];
}): Survivor[] {
    const touched = new Set(modules);
    return compareSurvivors(baseline, current).added.filter((survivor) =>
        touched.has(survivor.file),
    );
}
