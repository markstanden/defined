// core/audit-scope.mts — the git changed-file scope for `defined audit --diff`.
//
// Pure command construction and NUL-safe output parsing over an injected
// runner: base and merge-base resolution, tracked changes against the working
// tree, and untracked non-ignored files.

import {
    resolveCommit,
    runGit,
    type BaseTreeRunner,
} from "./base-tree-git.mts";
import { resolveReflectBase } from "./reflect-facts.mts";

/** One changed file from git's name-status or untracked listing. */
export interface ChangedFile {
    /** Git status code (`A`, `M`, `D`, `T`, …) or `?` for untracked. */
    status: string;
    /** Repo-relative path. */
    path: string;
}

/** The changed-file scope for a `--diff` audit. */
export interface DiffScope {
    /** Resolved base commit SHA. */
    base: string;
    /** Merge-base SHA between the base and HEAD. */
    mergeBase: string;
    /** Resolved HEAD commit SHA. */
    head: string;
    /** Changed entries in git output order, untracked files last. */
    entries: ChangedFile[];
}

/**
 * Parse `git diff --name-status -z --no-renames` output into status/path rows.
 *
 * @param input The NUL-delimited diff stdout.
 * @param input.text Raw stdout.
 * @returns Entries in git order.
 */
export function parseNameStatus({ text }: { text: string }): ChangedFile[] {
    const tokens = text.split("\0");
    const entries: ChangedFile[] = [];
    for (let index = 0; index + 1 < tokens.length; index += 2) {
        const status = tokens[index]!;
        const path = tokens[index + 1]!;
        if (status === "" || path === "") {
            continue;
        }
        entries.push({ status, path });
    }
    return entries;
}

/**
 * Parse `git ls-files -o --exclude-standard -z` output into untracked entries.
 *
 * @param input The NUL-delimited stdout.
 * @param input.text Raw stdout.
 * @returns Untracked entries in git order.
 */
export function parseUntrackedFiles({ text }: { text: string }): ChangedFile[] {
    return text
        .split("\0")
        .filter((path) => path !== "")
        .map((path) => ({ status: "?", path }));
}

/**
 * Resolve the `--diff` scope: base and merge-base SHAs, HEAD, and every file
 * changed in the working tree or untracked since the merge base.
 *
 * @param input The checkout, optional base ref and command runner.
 * @param input.repoRoot The checkout to inspect.
 * @param input.baseRef Explicit base ref; defaults to `origin/HEAD`.
 * @param input.runner Git command runner.
 * @returns The resolved scope and changed entries.
 * @throws When the base ref does not resolve or a git command fails.
 */
export async function collectDiffScope({
    repoRoot,
    baseRef,
    runner,
}: {
    repoRoot: string;
    baseRef?: string;
    runner: BaseTreeRunner;
}): Promise<DiffScope> {
    const base = await resolveReflectBase({ repoRoot, baseRef, runner });
    const head = await resolveCommit({ repoRoot, ref: "HEAD", runner });
    const mergeBase = (
        await runGit({
            repoRoot,
            args: ["merge-base", base, "HEAD"],
            runner,
            what: `merge-base ${base} HEAD`,
        })
    ).stdout.trim();
    const diff = await runGit({
        repoRoot,
        args: [
            "--no-optional-locks",
            "diff",
            "--name-status",
            "-z",
            "--no-renames",
            mergeBase,
        ],
        runner,
        what: `diff --name-status ${mergeBase}`,
    });
    const untracked = await runGit({
        repoRoot,
        args: ["ls-files", "-o", "--exclude-standard", "-z"],
        runner,
        what: "ls-files -o --exclude-standard",
    });
    return {
        base,
        mergeBase,
        head,
        entries: [
            ...parseNameStatus({ text: diff.stdout }),
            ...parseUntrackedFiles({ text: untracked.stdout }),
        ],
    };
}

/**
 * The changed paths that still exist for marker scanning; deleted files are
 * listed in the scope but skipped.
 *
 * @param input The changed entries.
 * @param input.entries Changed entries from the diff scope.
 * @returns Repo-relative paths in entry order.
 */
export function markerScanFiles({
    entries,
}: {
    entries: readonly ChangedFile[];
}): string[] {
    return entries
        .filter((entry) => entry.status !== "D")
        .map((entry) => entry.path);
}
