// core/tree-snapshot.mts — the stat identity snapshots a copy is bracketed by.
//
// Pure: maps in, a verdict out. lib/scratch.mts builds the snapshots (fs) and
// owns the retry; this module owns the comparison.

/** One source subtree's stat identity, keyed by its relative path. */
export type TreeSnapshot = ReadonlyMap<string, string>;

/** The snapshot identity recorded for a path missing at the stat moment. */
export const MISSING_SNAPSHOT = "missing";

/**
 * Whether two snapshots differ: the copy they bracket is unprovable.
 *
 * @param before The source's identity before the copy.
 * @param after The source's identity after the copy.
 * @returns True when any entry appeared, vanished or changed.
 */
export function treeChanged(
    before: TreeSnapshot,
    after: TreeSnapshot,
): boolean {
    if (before.size !== after.size) {
        return true;
    }
    for (const [path, identity] of before) {
        if (after.get(path) !== identity) {
            return true;
        }
    }
    return false;
}

/**
 * Paths whose stat identity changed between two snapshots of the same list,
 * in `after` order, ignoring entries missing after the window.
 *
 * @param input The before and after snapshots.
 * @param input.before The snapshot before the watched work.
 * @param input.after The snapshot after the watched work.
 * @returns Relative paths that appeared or changed and still exist.
 */
export function changedPaths({
    before,
    after,
}: {
    before: TreeSnapshot;
    after: TreeSnapshot;
}): string[] {
    const changed: string[] = [];
    for (const [path, identity] of after) {
        if (identity !== MISSING_SNAPSHOT && before.get(path) !== identity) {
            changed.push(path);
        }
    }
    return changed;
}
