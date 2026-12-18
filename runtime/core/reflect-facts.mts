// runtime/core/reflect-facts.mts — the git facts a reflection report states.
//
// Pure command construction and output parsing over an injected runner: no
// spawn, no filesystem, no clock. `lib/proc.mts`'s `run` is the production
// runner; keeping these apart lets the reflect verb's facts be table-tested
// without a repository.

import type { CommandResult } from "../../lib/proc.mts";
import {
    resolveCommit,
    runGit,
    type BaseTreeRunner,
} from "./base-tree-git.mts";

/** The base ref `reflect` falls back to when no `--base` is named. */
export const REFLECT_BASE_FALLBACK = "origin/HEAD";

/** A `--base`/`DEFINED_BASE_REF` ref that does not resolve: a usage error. */
export class BaseRefError extends Error {}

/** One commit in the reflected range, with the files it changed. */
export interface CommitFact {
    /** Abbreviated commit SHA as git prints it (`%h`). */
    sha: string;
    /** The commit's one-line subject. */
    subject: string;
    /** Repo-relative paths the commit touched, in git order; empty for a merge/empty commit. */
    files: string[];
}

/** How much of the branch the upstream already carries. */
export interface PublishState {
    /** The tracked upstream ref, or null when the branch has none. */
    upstream: string | null;
    /** Commits on HEAD the upstream does not have. */
    ahead: number;
}

/** The working tree's uncommitted state at collection time. */
export interface DirtyState {
    /** True when at least one path is modified, staged, untracked or conflicted. */
    dirty: boolean;
    /** Number of changed paths (a staged rename counts once). */
    count: number;
    /** The changed paths in status order. */
    files: string[];
}

/** Everything `reflect` states from git about the effort boundary. */
export interface BoundaryFacts {
    /** Current branch name, or null when HEAD is detached. */
    branch: string | null;
    /** Resolved full SHA of the base revision. */
    base: string;
    /** Resolved full SHA of HEAD. */
    head: string;
    /** Commits in `base..HEAD`, oldest first. */
    commits: CommitFact[];
    /** Paths changed `base...HEAD` (three-dot: since the merge base). */
    scopeFiles: string[];
    /** Upstream tracking ref and unpushed commit count. */
    publish: PublishState;
    /** Working tree dirtiness at collection time. */
    tree: DirtyState;
}

/**
 * Resolve a base ref to a commit SHA, or fail loudly naming the ref.
 *
 * @param input The checkout, optional base ref and runner.
 * @param input.repoRoot The checkout to resolve against.
 * @param input.baseRef The ref to resolve; defaults to `origin/HEAD`.
 * @param input.runner The command runner.
 * @returns The full base commit SHA.
 * @throws When the ref does not resolve to a commit.
 */
export async function resolveReflectBase({
    repoRoot,
    baseRef,
    runner,
}: {
    repoRoot: string;
    baseRef?: string;
    runner: BaseTreeRunner;
}): Promise<string> {
    const ref = baseRef ?? REFLECT_BASE_FALLBACK;
    const result = await runner({
        cmd: "git",
        args: ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`],
        cwd: repoRoot,
    });
    const sha = result.stdout.trim();
    if (result.status !== 0 || sha === "") {
        throw new BaseRefError(
            `base ref "${ref}" does not resolve to a commit in ${repoRoot}`,
        );
    }
    return sha;
}

/**
 * Current branch name, or null when `symbolic-ref` fails or prints nothing
 * (detached HEAD).
 */
async function currentBranch({
    repoRoot,
    runner,
}: {
    repoRoot: string;
    runner: BaseTreeRunner;
}): Promise<string | null> {
    const result = await runner({
        cmd: "git",
        args: ["symbolic-ref", "--quiet", "--short", "HEAD"],
        cwd: repoRoot,
    });
    if (result.status !== 0) {
        return null;
    }
    const name = result.stdout.trim();
    return name === "" ? null : name;
}

/** One commit header token: `<abbrev-sha>\x1f<subject>`. */
function commitFromHeader({ token }: { token: string }): CommitFact {
    const separator = token.indexOf("\x1f");
    return {
        sha: token.slice(0, separator),
        subject: token.slice(separator + 1),
        files: [],
    };
}

/** A file token: git prefixes the first path of a commit with one newline. */
function stripFirstNewline({ token }: { token: string }): string {
    return token.startsWith("\n") ? token.slice(1) : token;
}

/**
 * Parse `git log --reverse -z --format=%h%x1f%s --name-only` output: each
 * commit is a header token carrying SHA and subject, followed by its changed
 * paths as NUL-terminated tokens (the first path of a commit is prefixed by a
 * newline separator). A stray path token before the first header is ignored.
 *
 * @param input The captured log stdout.
 * @param input.text The NUL-delimited git output.
 * @returns Commits in the order git printed them, files per commit.
 */
export function parseCommitLog({ text }: { text: string }): CommitFact[] {
    const commits: CommitFact[] = [];
    let current: CommitFact | null = null;
    for (const token of text.split("\0")) {
        if (token === "") {
            continue;
        }
        if (token.includes("\x1f")) {
            current = commitFromHeader({ token });
            commits.push(current);
            continue;
        }
        if (current !== null) {
            current.files.push(stripFirstNewline({ token }));
        }
    }
    return commits;
}

/**
 * Parse `git status --porcelain=v1 -z` output: `XY path` tokens, followed by a
 * bare original path after a staged rename, which counts once as the new path.
 *
 * @param input The captured status stdout.
 * @param input.text The NUL-delimited status output.
 * @returns The working tree's dirty state.
 */
export function parseStatusPorcelain({ text }: { text: string }): DirtyState {
    const tokens = text.split("\0").filter((token) => token !== "");
    const files: string[] = [];
    for (let index = 0; index < tokens.length; index += 1) {
        const token = tokens[index]!;
        if (token.startsWith("R")) {
            index += 1;
        }
        files.push(token.slice(3));
    }
    return { dirty: files.length > 0, count: files.length, files };
}

/**
 * Commits between two revisions, oldest first, with each commit's changed
 * files.
 */
async function commitRange({
    repoRoot,
    base,
    head,
    runner,
}: {
    repoRoot: string;
    base: string;
    head: string;
    runner: BaseTreeRunner;
}): Promise<CommitFact[]> {
    const result = await runGit({
        repoRoot,
        args: [
            "log",
            "--reverse",
            "-z",
            "--format=%h%x1f%s",
            "--name-only",
            `${base}..${head}`,
        ],
        runner,
        what: `log ${base}..${head}`,
    });
    return parseCommitLog({ text: result.stdout });
}

/** Paths changed since the merge base of base and head. */
async function scopeSinceBase({
    repoRoot,
    base,
    head,
    runner,
}: {
    repoRoot: string;
    base: string;
    head: string;
    runner: BaseTreeRunner;
}): Promise<string[]> {
    const result = await runGit({
        repoRoot,
        args: ["diff", "--name-only", "-z", `${base}...${head}`],
        runner,
        what: `diff ${base}...${head}`,
    });
    return result.stdout.split("\0").filter((path) => path !== "");
}

/** Read the branch's upstream tracking ref, or null when it tracks none. */
async function upstreamRef({
    repoRoot,
    runner,
}: {
    repoRoot: string;
    runner: BaseTreeRunner;
}): Promise<string | null> {
    const result: CommandResult = await runner({
        cmd: "git",
        args: ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
        cwd: repoRoot,
    });
    if (result.status !== 0) {
        return null;
    }
    return result.stdout.trim();
}

/** Count the HEAD commits the upstream does not carry. */
async function aheadCount({
    repoRoot,
    runner,
}: {
    repoRoot: string;
    runner: BaseTreeRunner;
}): Promise<number> {
    const result = await runGit({
        repoRoot,
        args: ["rev-list", "--left-right", "--count", "@{u}...HEAD"],
        runner,
        what: "rev-list --left-right --count @{u}...HEAD",
    });
    const match = /^(\d+)\t(\d+)\s*$/u.exec(result.stdout);
    if (match === null) {
        throw new Error(
            `git rev-list --left-right --count @{u}...HEAD returned unexpected output: ${result.stdout.trim()}`,
        );
    }
    return Number(match[2]);
}

/** The branch's publish state: upstream name and unpushed commit count. */
async function publishState({
    repoRoot,
    runner,
}: {
    repoRoot: string;
    runner: BaseTreeRunner;
}): Promise<PublishState> {
    const upstream = await upstreamRef({ repoRoot, runner });
    if (upstream === null) {
        return { upstream: null, ahead: 0 };
    }
    return { upstream, ahead: await aheadCount({ repoRoot, runner }) };
}

/** Read the working tree's uncommitted state without refreshing the index. */
async function treeState({
    repoRoot,
    runner,
}: {
    repoRoot: string;
    runner: BaseTreeRunner;
}): Promise<DirtyState> {
    const result = await runGit({
        repoRoot,
        args: ["--no-optional-locks", "status", "--porcelain=v1", "-z"],
        runner,
        what: "status",
    });
    return parseStatusPorcelain({ text: result.stdout });
}

/**
 * Collect the git boundary facts for a reflection: branch, base, head,
 * commits with files, three-dot scope, publish state and tree dirtiness.
 *
 * @param input The checkout, optional base ref and command runner.
 * @param input.repoRoot The checkout to read.
 * @param input.baseRef The base ref; defaults to `origin/HEAD`.
 * @param input.runner The command runner.
 * @returns The collected boundary facts.
 * @throws When the base ref does not resolve or a git command fails.
 */
export async function collectBoundaryFacts({
    repoRoot,
    baseRef,
    runner,
}: {
    repoRoot: string;
    baseRef?: string;
    runner: BaseTreeRunner;
}): Promise<BoundaryFacts> {
    const base = await resolveReflectBase({ repoRoot, baseRef, runner });
    const head = await resolveCommit({ repoRoot, ref: "HEAD", runner });
    const branch = await currentBranch({ repoRoot, runner });
    const commits = await commitRange({ repoRoot, base, head, runner });
    const scopeFiles = await scopeSinceBase({ repoRoot, base, head, runner });
    const publish = await publishState({ repoRoot, runner });
    const tree = await treeState({ repoRoot, runner });
    return { branch, base, head, commits, scopeFiles, publish, tree };
}
