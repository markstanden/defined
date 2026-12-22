// lib/scratch.mts — no-fix scratch workspace for steps that must write.
//
// Several steps write into the working tree: the node family restores
// node_modules/ and coverage reports, the dotnet family writes obj/, bin/ and
// TestResults/, and tofu init writes .terraform/ + a lock file. That is fine
// under `comply` (rw mount), but a read-only `verify` — local `defined verify`
// and every CI run mount the repo read-only — cannot write in place (findings
// #10, #20; issue #43), and the tofu module checks must never dirty a
// consumer's tracked lock file in any mode. Those steps instead work in a
// scratch copy of the repo's git scope under /tmp: identical content, writable
// filesystem, repo mount untouched. Shared caches (the named volumes) are
// unchanged.
//
// The copy is stability-bracketed on its source (the scan-vs-comply race and
// the guard are recorded in docs/runtime/warm-copy-stability.md).
//
// A child whose cwd is the scratch root or under it is lent the checkout's git
// context by `scratchGitRunner` (`GIT_DIR=<checkout>/.git`,
// `GIT_WORK_TREE=<scratch>`, `GIT_OPTIONAL_LOCKS=0`) after a probe: `.git` must
// be a directory and `git ls-files` in the scratch must succeed. A refused
// probe injects nothing. `GIT_DIR` wins over repository discovery and is
// inherited by descendants, so a test creating its own fixture repository must
// run its git commands with those three variables removed from the child env
// (`fixtureGitEnv` in lib/proc.mts); placing the fixture under the system temp
// dir alone is not enough.

import type { run } from "../../lib/proc.mts";

import { dirname, join } from "node:path";

import {
    MISSING_SNAPSHOT,
    treeChanged,
    type TreeSnapshot,
} from "../core/tree-snapshot.mts";
import { nodeEnv, type Environment } from "./adapters/env.mts";
import { nodeFs, type FileSystem } from "./adapters/fs.mts";

type Runner = typeof run;

/** Mutable box shared by the write-capable steps so one scratch serves a pass. */
export interface Scratch {
    /** Absolute scratch root; null until `ensureScratch` creates it. */
    dir: string | null;
}

/** How many copy attempts a drifting source gets before the pass errors. */
const SCRATCH_ATTEMPTS = 3;

/**
 * The stat identity of every entry under `root`, keyed by relative path.
 * A copy is faithful only when this map is identical before and after it; a
 * concurrent writer changes an entry, an mtime or a size in between.
 *
 * `lstat` is deliberate: a symlink is recorded as itself and never descended,
 * so a workspace link cannot walk the bracket into another tree or a cycle.
 *
 * @param root Absolute subtree root.
 * @returns Entry path → `mtimeMs:size`.
 */
export function snapshotTree(root: string): TreeSnapshot {
    const entries = new Map<string, string>();
    walkTree(root, "", entries);
    return entries;
}

/** Record one subtree level and recurse into real directories only. */
function walkTree(
    root: string,
    relative: string,
    entries: Map<string, string>,
): void {
    const absolute = relative === "" ? root : join(root, relative);
    const stats = nodeFs.lstatSync({ path: absolute });
    entries.set(relative, `${stats.mtimeMs}:${stats.size}`);
    if (!stats.isDirectory()) {
        return;
    }
    for (const name of nodeFs.readdirSync({ path: absolute })) {
        walkTree(root, relative === "" ? name : `${relative}/${name}`, entries);
    }
}

/**
 * The stat identity of exactly the listed files, keyed by relative path. A
 * missing file is recorded as missing, so the #62 skip (a path deleted since
 * the inventory) stays stable across a bracket while an appearing file is
 * drift.
 *
 * @param input The snapshot request.
 * @param input.root Repository root the paths are relative to.
 * @param input.files Relative file paths.
 * @returns Entry path → `mtimeMs:size` or `missing`.
 */
export function snapshotFiles({
    root,
    files,
}: {
    root: string;
    files: readonly string[];
}): TreeSnapshot {
    const entries = new Map<string, string>();
    for (const relative of files) {
        try {
            const stats = nodeFs.lstatSync({ path: join(root, relative) });
            entries.set(relative, `${stats.mtimeMs}:${stats.size}`);
        } catch {
            entries.set(relative, MISSING_SNAPSHOT);
        }
    }
    return entries;
}

/**
 * Return the scratch dir, creating it (and copying the git-scoped file list)
 * on first use. `files` are relative paths from repoRoot — exactly the gate's
 * file list — so the scratch is a faithful copy of the repo's git content.
 *
 * A read-only pass must copy a stable snapshot: the listed files are bracketed
 * by their stat identities, and a copy that raced a concurrent writer (a
 * comply repair) is discarded and retried. A source that never stabilises
 * throws — an errored pass naming the concurrent writer — so a torn scratch
 * never reads as a compliance finding.
 *
 * @param root0 the parameter object
 * @param root0.scratch The shared scratch box.
 * @param root0.repoRoot Repository root to copy from.
 * @param root0.files Relative paths to copy.
 * @param root0.copyFn The copy seam; tests inject a copy that races the source.
 * @returns The scratch directory.
 */
export function ensureScratch({
    scratch,
    repoRoot,
    files,
    copyFn = (from, to) => nodeFs.copySync({ from, to }),
}: {
    scratch?: Scratch;
    repoRoot: string;
    files: string[];
    copyFn?: (from: string, to: string) => void;
}): string {
    if (scratch?.dir) {
        return scratch.dir;
    }
    for (let attempt = 1; attempt <= SCRATCH_ATTEMPTS; attempt++) {
        const dir = nodeFs.makeTempDirSync({
            parent: nodeEnv.tmpdir(),
            prefix: "defined-scratch-",
        });
        if (copyStable({ dir, repoRoot, files, copyFn })) {
            if (scratch) {
                scratch.dir = dir;
            }
            return dir;
        }
        nodeFs.removeTreeSync({ path: dir });
    }
    throw new Error(
        `scratch copy could not be stabilised: a concurrent writer (comply or a repair) is mutating ${repoRoot}; retry when it finishes`,
    );
}

/** Copy the listed files, then prove the source did not change underneath. */
function copyStable({
    dir,
    repoRoot,
    files,
    copyFn,
}: {
    dir: string;
    repoRoot: string;
    files: string[];
    copyFn: (from: string, to: string) => void;
}): boolean {
    const before = snapshotFiles({ root: repoRoot, files });
    try {
        for (const relative of files) {
            const src = join(repoRoot, relative);
            // A repair may have deleted or renamed a path since the inventory
            // was taken, so copy only what still exists: a stale path must
            // degrade to "absent from the copy", never abort the whole no-fix
            // pass (#62).
            if (!nodeFs.existsSync({ path: src })) {
                continue;
            }
            const dest = join(dir, relative);
            nodeFs.mkdirSync({ path: dirname(dest) });
            copyFn(src, dest);
        }
    } catch {
        // A file vanishing mid-copy is drift, not a hard error: discard the
        // attempt and let the retry copy the settled source.
        return false;
    }
    return !treeChanged(before, snapshotFiles({ root: repoRoot, files }));
}

/**
 * The directory a write-capable step should work in: the repo itself for fix
 * mode, the shared /tmp scratch copy for no-fix. Every step that touches the
 * working tree (formatting, checks, coverage, dotnet builds) calls this, so a
 * pass has exactly one working root and dependency restore lands where the
 * commands that need it will look (issue #40).
 *
 * A caller that must keep a report in the repo (the coverage artifact SonarQube
 * reads, on a write-capable `comply`) branches to `repoRoot` itself, so this
 * function has no mode flag beyond fix/no-fix.
 */
export function resolveWorkingRoot({
    mode,
    repoRoot,
    scratch,
    files,
    target,
}: {
    mode: "fix" | "no-fix";
    repoRoot: string;
    scratch?: Scratch;
    files: string[];
    /** Explicit working tree; absent follows the mode (fix in the repo). */
    target?: "repo" | "scratch";
}): string {
    const chosen = target ?? (mode === "fix" ? "repo" : "scratch");
    return chosen === "repo"
        ? repoRoot
        : ensureScratch({ scratch, repoRoot, files });
}

/** The git variables lent to children whose cwd is inside the scratch. */
function scratchGitVariables({
    repoRoot,
    scratchDir,
}: {
    repoRoot: string;
    scratchDir: string;
}): NodeJS.ProcessEnv {
    return {
        GIT_DIR: join(repoRoot, ".git"),
        GIT_WORK_TREE: scratchDir,
        GIT_OPTIONAL_LOCKS: "0",
    };
}

/** True when a child working directory is the scratch root or below it. */
function isWithinScratch({
    cwd,
    scratchDir,
}: {
    cwd: string | undefined;
    scratchDir: string;
}): boolean {
    if (cwd === undefined) {
        return false;
    }
    return cwd === scratchDir || cwd.startsWith(`${scratchDir}/`);
}

/**
 * Probe whether the checkout's `.git` is a real directory and git accepts the
 * lent context in the scratch copy. A refusal keeps today's no-git behaviour.
 */
async function probeScratchGit({
    runner,
    repoRoot,
    scratchDir,
    fs,
    environment,
}: {
    runner: Runner;
    repoRoot: string;
    scratchDir: string;
    fs: Pick<FileSystem, "statSync">;
    environment: Pick<Environment, "all">;
}): Promise<boolean> {
    try {
        if (!fs.statSync({ path: join(repoRoot, ".git") }).isDirectory()) {
            return false;
        }
    } catch {
        return false;
    }
    try {
        const result = await runner({
            cmd: "git",
            args: ["-C", scratchDir, "ls-files"],
            env: {
                ...environment.all(),
                ...scratchGitVariables({ repoRoot, scratchDir }),
            },
        });
        return result.status === 0;
    } catch {
        return false;
    }
}

/**
 * Wrap a pass runner so children whose cwd is inside the scratch copy see the
 * checkout's git history: `GIT_DIR=<checkout>/.git`, `GIT_WORK_TREE=<scratch>`
 * and `GIT_OPTIONAL_LOCKS=0`, after a one-time probe. Any other cwd, a pointer
 * `.git` or a refused probe leaves the child environment untouched.
 *
 * @param input The underlying runner, checkout root, scratch box and fs port.
 * @param input.runner The pass runner to wrap.
 * @param input.repoRoot The checkout root that owns `.git`.
 * @param input.scratch The pass's shared scratch box.
 * @param input.fs Filesystem port for the `.git` shape check.
 * @param input.environment Environment source for inherited variables.
 * @returns A runner that lends git context only to scratch-cwd children.
 */
export function scratchGitRunner({
    runner,
    repoRoot,
    scratch,
    fs = nodeFs,
    environment = nodeEnv,
}: {
    runner: Runner;
    repoRoot: string;
    scratch: Scratch;
    fs?: Pick<FileSystem, "statSync">;
    environment?: Pick<Environment, "all">;
}): Runner {
    let probe: Promise<boolean> | undefined;
    return async (options, spawnFn) => {
        const scratchDir = scratch.dir;
        if (
            scratchDir === null ||
            !isWithinScratch({ cwd: options.cwd, scratchDir })
        ) {
            return runner(options, spawnFn);
        }
        probe ??= probeScratchGit({
            runner,
            repoRoot,
            scratchDir,
            fs,
            environment,
        });
        if (!(await probe)) {
            return runner(options, spawnFn);
        }
        return runner(
            {
                ...options,
                env: {
                    ...(options.env ?? environment.all()),
                    ...scratchGitVariables({ repoRoot, scratchDir }),
                },
            },
            spawnFn,
        );
    };
}

/** Remove a scratch dir created by ensureScratch. No-op when none exists. */
export function cleanupScratch(scratch: Scratch | null | undefined): void {
    if (scratch?.dir) {
        nodeFs.removeTreeSync({ path: scratch.dir });
        scratch.dir = null;
    }
}
