// runtime/core/base-tree-git.mts — the git commands a materialised base tree runs.
//
// Pure command construction and output parsing over an injected runner: no
// spawn, no filesystem, no clock. lib/proc.mts's `run` is the production
// runner; keeping these apart from the base-tree adapter keeps its effect
// surface to the filesystem and extraction it genuinely owns.

import type { CommandResult, run } from "../../lib/proc.mts";

/** The injectable git/tar runner; production uses lib/proc.mts's `run`. */
export type BaseTreeRunner = typeof run;

/**
 * Run git, throwing with its stderr when the command fails.
 *
 * @param input The checkout, the arguments and the command runner.
 * @param input.repoRoot The checkout to run git in.
 * @param input.args The arguments passed to git.
 * @param input.runner The command runner.
 * @param input.what A short label naming the operation in the failure message.
 * @returns The successful command result.
 * @throws When git exits non-zero.
 */
export async function runGit({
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

/**
 * Resolve any ref to its commit SHA, failing loudly when it does not exist.
 *
 * @param input The checkout, the ref and the command runner.
 * @param input.repoRoot The checkout to resolve against.
 * @param input.ref The commit or ref to resolve.
 * @param input.runner The command runner.
 * @returns The full commit SHA the ref names.
 * @throws When the ref does not resolve to a commit.
 */
export async function resolveCommit({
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

/**
 * The base revision's tracked paths, NUL-delimited so odd names survive.
 *
 * @param input The checkout, the commit and the command runner.
 * @param input.repoRoot The checkout to list from.
 * @param input.commit The commit whose tree is listed.
 * @param input.runner The command runner.
 * @returns The repo-relative tracked paths in git order.
 * @throws When git exits non-zero.
 */
export async function listFiles({
    repoRoot,
    commit,
    runner,
}: {
    repoRoot: string;
    commit: string;
    runner: BaseTreeRunner;
}): Promise<string[]> {
    const result = await runGit({
        repoRoot,
        args: ["ls-tree", "-r", "-z", "--name-only", commit],
        runner,
        what: `ls-tree ${commit}`,
    });
    return result.stdout.split("\0").filter((path) => path !== "");
}
