// lib/base-tree.mts — the base revision's config and source, for the ratchet.
//
// The gate stops trusting the branch: it reads `.defined.json` at the base
// revision and merges it with the working config (lib/ratchet.mts), and the
// staged-migration guard derives its legacy set from the base tree's source.
// This module resolves that revision and materialises it once per run into a
// temporary directory, so the pure detectors see the base's files without the
// step scratch needing a `.git` directory at all.
//
// The base revision comes from `DEFINED_BASE_REF` when set (CI passes the PR
// base or the previous main tip) and falls back to `origin/HEAD` locally. A
// fallback that cannot resolve returns null — only the caller can tell first
// adoption from a broken checkout — but an explicit `DEFINED_BASE_REF` that
// does not resolve is an error: a silently skipped guard is worse than a
// failed run.
//
// The tree is copied with `git archive` + `tar` (the extraction, not the
// object store) so every detector reads ordinary files. The archive is tracked
// in `files`, the config is exposed as text, and every read is confined to a
// path the base revision actually tracks. Two git limits are recorded rather
// than worked around: `git archive` honours `export-ignore` and does not
// recurse into submodules, so such a tracked path has no extracted content and
// reads as null. That is the stricter direction for the guard — a missing base
// file cannot grandfather a finding — never a weaker one.

import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile as readTextFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { run, type CommandResult } from "../../lib/proc.mts";

/** The environment variable that names the base revision in CI. */
export const BASE_REF_ENV = "DEFINED_BASE_REF";

/** The local fallback: the remote's default branch. */
const FALLBACK_REF = "origin/HEAD";

/** The config file the ratchet reads from the base revision. */
const CONFIG_FILE = ".defined.json";

/** The injectable git/tar runner; production uses lib/proc.mts's `run`. */
export type BaseTreeRunner = typeof run;

/** One materialised base revision: its config and read-only source access. */
export interface BaseTree {
    /** The resolved base commit SHA the tree was extracted from. */
    commit: string;
    /** Absolute path of the extracted tree; removed by `dispose`. */
    dir: string;
    /** Repo-relative tracked paths at the base, in git order. */
    files: readonly string[];
    /** The base `.defined.json` text, or null when the base has none. */
    configText: string | null;
    /**
     * Read one base-revision file as UTF-8.
     *
     * @param path A repo-relative path.
     * @returns The base content, or null when the path is absent from the
     *   extracted base tree (untracked there, `export-ignore`d, or a submodule).
     */
    readFile(path: string): Promise<string | null>;
    /** Remove the extracted tree. */
    dispose(): Promise<void>;
}

/**
 * Resolve the base revision to a commit SHA.
 *
 * @param input The checkout and the ref source.
 * @param input.repoRoot The checkout to resolve against.
 * @param input.env The environment naming `DEFINED_BASE_REF`; defaults to the
 *   process environment.
 * @param input.runner The command runner; defaults to the real one.
 * @returns The resolved commit SHA, or null when the fallback ref is absent
 *   (first adoption or a checkout with no remote).
 * @throws When an explicit `DEFINED_BASE_REF` does not resolve.
 */
export async function resolveBaseRef({
    repoRoot,
    env = process.env,
    runner = run,
}: {
    repoRoot: string;
    env?: NodeJS.ProcessEnv;
    runner?: BaseTreeRunner;
}): Promise<string | null> {
    const explicit = env[BASE_REF_ENV]?.trim() ?? "";
    const ref = explicit === "" ? FALLBACK_REF : explicit;
    const result = await runner({
        cmd: "git",
        args: ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`],
        cwd: repoRoot,
    });
    if (result.status === 0 && result.stdout.trim() !== "") {
        return result.stdout.trim();
    }
    if (explicit !== "") {
        throw new Error(
            `${BASE_REF_ENV} "${explicit}" does not resolve to a commit in ${repoRoot}`,
        );
    }
    return null;
}

/** Run git, throwing with its stderr when the command fails. */
async function git({
    repoRoot,
    args,
    runner,
    what,
}: {
    repoRoot: string;
    args: string[];
    runner: BaseTreeRunner;
    what: string;
}): Promise<CommandResult> {
    const result = await runner({ cmd: "git", args, cwd: repoRoot });
    if (result.status !== 0) {
        const detail = (result.stderr || result.stdout).trim() || "no output";
        throw new Error(
            `git ${what} failed (exit ${result.status}): ${detail}`,
        );
    }
    return result;
}

/** Resolve any ref to its commit SHA, failing loudly when it does not exist. */
async function resolveCommit({
    repoRoot,
    ref,
    runner,
}: {
    repoRoot: string;
    ref: string;
    runner: BaseTreeRunner;
}): Promise<string> {
    const result = await runner({
        cmd: "git",
        args: ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`],
        cwd: repoRoot,
    });
    if (result.status !== 0 || result.stdout.trim() === "") {
        const detail = (result.stderr || result.stdout).trim() || "no output";
        throw new Error(
            `git rev-parse --verify "${ref}" did not resolve (exit ${result.status}): ${detail}`,
        );
    }
    return result.stdout.trim();
}

/** Extract the commit's tree into `dir` through a temporary tar archive. */
async function extractTree({
    repoRoot,
    dir,
    root,
    commit,
    runner,
}: {
    repoRoot: string;
    dir: string;
    root: string;
    commit: string;
    runner: BaseTreeRunner;
}): Promise<void> {
    const archive = join(root, "base.tar");
    await git({
        repoRoot,
        args: ["archive", "--format=tar", `--output=${archive}`, commit],
        runner,
        what: `archive ${commit}`,
    });
    const result = await runner({
        cmd: "tar",
        args: ["--extract", "--file", archive, "--directory", dir],
    });
    if (result.status !== 0) {
        const detail = (result.stderr || result.stdout).trim() || "no output";
        throw new Error(
            `tar extraction of ${commit} failed (exit ${result.status}): ${detail}`,
        );
    }
    await rm(archive, { force: true });
}

/** The base revision's tracked paths, NUL-delimited so odd names survive. */
async function listFiles({
    repoRoot,
    commit,
    runner,
}: {
    repoRoot: string;
    commit: string;
    runner: BaseTreeRunner;
}): Promise<string[]> {
    const result = await git({
        repoRoot,
        args: ["ls-tree", "-r", "-z", "--name-only", commit],
        runner,
        what: `ls-tree ${commit}`,
    });
    return result.stdout.split("\0").filter((path) => path !== "");
}

/**
 * Materialise a commit's tree once for the ratchet and the pure detectors.
 *
 * @param input The checkout, the base ref and the command runner.
 * @param input.repoRoot The checkout to read.
 * @param input.commit The base commit or ref to resolve and extract.
 * @param input.runner The command runner; defaults to the real one.
 * @returns The materialised tree; the caller must `dispose` it.
 * @throws When the ref does not resolve or the extraction fails.
 */
export async function materialiseBaseTree({
    repoRoot,
    commit,
    runner = run,
}: {
    repoRoot: string;
    commit: string;
    runner?: BaseTreeRunner;
}): Promise<BaseTree> {
    const resolved = await resolveCommit({ repoRoot, ref: commit, runner });
    const root = await mkdtemp(join(tmpdir(), "defined-base-"));
    try {
        const dir = join(root, "tree");
        await mkdir(dir, { recursive: true });
        await extractTree({ repoRoot, dir, root, commit: resolved, runner });
        const files = await listFiles({
            repoRoot,
            commit: resolved,
            runner,
        });
        const tracked = new Set(files);
        const readTracked = async (path: string): Promise<string | null> => {
            const absolute = join(dir, path);
            return tracked.has(path) && existsSync(absolute)
                ? readTextFile(absolute, "utf8")
                : null;
        };
        return {
            commit: resolved,
            dir,
            files,
            configText: await readTracked(CONFIG_FILE),
            readFile: readTracked,
            dispose: () => rm(root, { recursive: true, force: true }),
        };
    } catch (error) {
        await rm(root, { recursive: true, force: true });
        throw error;
    }
}
