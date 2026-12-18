// Tests for core/reflect-facts.mts: git boundary facts for `defined reflect`,
// driven by a scripted runner over the exact git commands the module issues.
// Run: node --test runtime/core/reflect-facts.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import type { run } from "../../lib/proc.mts";
import {
    BaseRefError,
    collectBoundaryFacts,
    parseCommitLog,
    resolveReflectBase,
} from "./reflect-facts.mts";

const BASE = "1".repeat(40);
const HEAD = "2".repeat(40);

interface Outcome {
    readonly status?: number;
    readonly stdout?: string;
    readonly stderr?: string;
}

type Runner = typeof run;

/** A runner that answers only the exact git invocations a scenario scripts. */
function scriptedRunner(outcomes: Record<string, Outcome>): {
    runner: Runner;
    calls: string[];
} {
    const calls: string[] = [];
    const runner = (async ({
        cmd,
        args = [],
    }: {
        cmd: string;
        args?: string[];
    }) => {
        const key = `${cmd} ${args.join(" ")}`;
        calls.push(key);
        const outcome = outcomes[key];
        if (outcome === undefined) {
            throw new Error(`unexpected command: ${key}`);
        }
        return {
            status: 0,
            stdout: "",
            stderr: "",
            signal: null,
            timedOut: false,
            cancelled: false,
            truncated: false,
            ...outcome,
        };
    }) as Runner;
    return { runner, calls };
}

const BASE_CMD = `git rev-parse --verify --quiet origin/HEAD^{commit}`;
const HEAD_CMD = "git rev-parse --verify --quiet HEAD^{commit}";
const BRANCH_CMD = "git symbolic-ref --quiet --short HEAD";
const LOG_CMD = `git log --reverse -z --format=%h%x1f%s --name-only ${BASE}..${HEAD}`;
const DIFF_CMD = `git diff --name-only -z ${BASE}...${HEAD}`;
const UPSTREAM_CMD = "git rev-parse --abbrev-ref --symbolic-full-name @{u}";
const AHEAD_CMD = "git rev-list --left-right --count @{u}...HEAD";
const STATUS_CMD = "git --no-optional-locks status --porcelain=v1 -z";

/** The minimal well-formed repo answers, overridable per scenario. */
function repoOutcomes(
    overrides: Record<string, Outcome> = {},
): Record<string, Outcome> {
    return {
        [BASE_CMD]: { stdout: `${BASE}\n` },
        [HEAD_CMD]: { stdout: `${HEAD}\n` },
        [BRANCH_CMD]: { stdout: "feat\n" },
        [LOG_CMD]: {
            stdout: `abc1234\x1fadds the verb\0\na file.txt\0two words.txt\0`,
        },
        [DIFF_CMD]: { stdout: "a file.txt\0two words.txt\0" },
        [UPSTREAM_CMD]: { stdout: "origin/feat\n" },
        [AHEAD_CMD]: { stdout: "0\t1\n" },
        [STATUS_CMD]: { stdout: "" },
        ...overrides,
    };
}

test("collectBoundaryFacts_returnsTheWholeBoundaryShape", async () => {
    // Arrange
    const { runner } = scriptedRunner(repoOutcomes());

    // Act
    const facts = await collectBoundaryFacts({ repoRoot: "/repo", runner });

    // Assert
    assert.deepEqual(facts, {
        branch: "feat",
        base: BASE,
        head: HEAD,
        commits: [
            {
                sha: "abc1234",
                subject: "adds the verb",
                files: ["a file.txt", "two words.txt"],
            },
        ],
        scopeFiles: ["a file.txt", "two words.txt"],
        publish: { upstream: "origin/feat", ahead: 1 },
        tree: { dirty: false, count: 0, files: [] },
    });
});

test("collectBoundaryFacts_issuesTheDocumentedGitCommands", async () => {
    // Arrange
    const { runner, calls } = scriptedRunner(repoOutcomes());

    // Act
    await collectBoundaryFacts({ repoRoot: "/repo", runner });

    // Assert
    assert.deepEqual(calls, [
        BASE_CMD,
        HEAD_CMD,
        BRANCH_CMD,
        LOG_CMD,
        DIFF_CMD,
        UPSTREAM_CMD,
        AHEAD_CMD,
        STATUS_CMD,
    ]);
});

test("collectBoundaryFacts_usesAnExplicitBaseRefOverTheFallback", async () => {
    // Arrange
    const mainSha = "3".repeat(40);
    const outcomes = repoOutcomes({
        [`git rev-parse --verify --quiet main^{commit}`]: {
            stdout: `${mainSha}\n`,
        },
    });
    delete outcomes[BASE_CMD];
    delete outcomes[LOG_CMD];
    delete outcomes[DIFF_CMD];
    outcomes[
        `git log --reverse -z --format=%h%x1f%s --name-only ${mainSha}..${HEAD}`
    ] = { stdout: "" };
    outcomes[`git diff --name-only -z ${mainSha}...${HEAD}`] = { stdout: "" };
    const { runner, calls } = scriptedRunner(outcomes);

    // Act
    const facts = await collectBoundaryFacts({
        repoRoot: "/repo",
        baseRef: "main",
        runner,
    });

    // Assert
    assert.equal(facts.base, mainSha);
    assert.equal(calls[0], "git rev-parse --verify --quiet main^{commit}");
});

test("resolveReflectBase_whenTheRefDoesNotResolve_rejectsNamingIt", async () => {
    // Arrange
    const { runner } = scriptedRunner({
        [`git rev-parse --verify --quiet nope^{commit}`]: {
            status: 128,
            stderr: "fatal: Needed a single revision\n",
        },
    });

    // Act & Assert
    await assert.rejects(
        () =>
            resolveReflectBase({
                repoRoot: "/repo",
                baseRef: "nope",
                runner,
            }),
        (err: unknown) =>
            err instanceof BaseRefError &&
            err.message ===
                'base ref "nope" does not resolve to a commit in /repo',
    );
});

test("resolveReflectBase_whenStdoutIsEmpty_rejectsEvenOnExitZero", async () => {
    // Arrange
    const { runner } = scriptedRunner({
        [`git rev-parse --verify --quiet origin/HEAD^{commit}`]: {
            stdout: "  \n",
        },
    });

    // Act & Assert
    await assert.rejects(
        () => resolveReflectBase({ repoRoot: "/repo", runner }),
        /base ref "origin\/HEAD" does not resolve to a commit in \/repo/u,
    );
});

test("collectBoundaryFacts_whenHeadIsDetached_reportsNoBranch", async () => {
    // Arrange
    const { runner } = scriptedRunner(
        repoOutcomes({
            [BRANCH_CMD]: { status: 1, stdout: "" },
        }),
    );

    // Act
    const facts = await collectBoundaryFacts({ repoRoot: "/repo", runner });

    // Assert
    assert.equal(facts.branch, null);
});

test("collectBoundaryFacts_whenBranchOutputIsBlank_reportsNoBranch", async () => {
    // Arrange
    const { runner } = scriptedRunner(
        repoOutcomes({
            [BRANCH_CMD]: { status: 0, stdout: "  \n" },
        }),
    );

    // Act
    const facts = await collectBoundaryFacts({ repoRoot: "/repo", runner });

    // Assert
    assert.equal(facts.branch, null);
});

test("collectBoundaryFacts_parsesEmptyCommitsAndOddNamesInOrder", async () => {
    // Arrange
    const log = [
        "aaa1111\x1fempty  commit\0",
        "bbb2222\x1fsecond commit\0\n",
        "quo'te.txt\0\ttab\tname.txt\0",
        "ccc3333\x1fthird commit\0",
    ].join("");
    const { runner } = scriptedRunner(
        repoOutcomes({ [LOG_CMD]: { stdout: log } }),
    );

    // Act
    const facts = await collectBoundaryFacts({ repoRoot: "/repo", runner });

    // Assert
    assert.deepEqual(facts.commits, [
        { sha: "aaa1111", subject: "empty  commit", files: [] },
        {
            sha: "bbb2222",
            subject: "second commit",
            files: ["quo'te.txt", "\ttab\tname.txt"],
        },
        { sha: "ccc3333", subject: "third commit", files: [] },
    ]);
});

test("parseCommitLog_ignoresAPathTokenBeforeTheFirstHeader", () => {
    // Act
    const commits = parseCommitLog({
        text: "stray.txt\0abc1234\x1fadds the verb\0\nkept.txt\0",
    });

    // Assert
    assert.deepEqual(commits, [
        { sha: "abc1234", subject: "adds the verb", files: ["kept.txt"] },
    ]);
});

test("collectBoundaryFacts_withAnEmptyRange_reportsNoCommitsOrScope", async () => {
    // Arrange
    const { runner } = scriptedRunner(
        repoOutcomes({
            [LOG_CMD]: { stdout: "" },
            [DIFF_CMD]: { stdout: "" },
        }),
    );

    // Act
    const facts = await collectBoundaryFacts({ repoRoot: "/repo", runner });

    // Assert
    assert.deepEqual(facts.commits, []);
    assert.deepEqual(facts.scopeFiles, []);
});

test("collectBoundaryFacts_withoutAnUpstream_reportsLocalOnly", async () => {
    // Arrange
    const outcomes = repoOutcomes({
        [UPSTREAM_CMD]: {
            status: 128,
            stderr: "fatal: no upstream configured for branch 'feat'\n",
        },
    });
    delete outcomes[AHEAD_CMD];
    const { runner, calls } = scriptedRunner(outcomes);

    // Act
    const facts = await collectBoundaryFacts({ repoRoot: "/repo", runner });

    // Assert
    assert.deepEqual(facts.publish, { upstream: null, ahead: 0 });
    assert.equal(
        calls.includes(AHEAD_CMD),
        false,
        "no rev-list without an upstream",
    );
});

test("collectBoundaryFacts_whenTheBranchIsPushed_reportsZeroAhead", async () => {
    // Arrange
    const { runner } = scriptedRunner(
        repoOutcomes({ [AHEAD_CMD]: { stdout: "2\t0\n" } }),
    );

    // Act
    const facts = await collectBoundaryFacts({ repoRoot: "/repo", runner });

    // Assert
    assert.deepEqual(facts.publish, { upstream: "origin/feat", ahead: 0 });
});

test("collectBoundaryFacts_whenRevListOutputIsMalformed_rejects", async () => {
    // Arrange
    const { runner } = scriptedRunner(
        repoOutcomes({ [AHEAD_CMD]: { stdout: "unexpected\n" } }),
    );

    // Act & Assert
    await assert.rejects(
        () => collectBoundaryFacts({ repoRoot: "/repo", runner }),
        /git rev-list --left-right --count @\{u\}\.\.\.HEAD returned unexpected output: unexpected/u,
    );
});

test("collectBoundaryFacts_parsesDirtyStatusEntriesAndStagedRename", async () => {
    // Arrange
    const status = [
        " M a file.txt",
        "R  renamed file.txt",
        "new file.txt",
        "?? untracked.txt",
    ].join("\0");
    const { runner } = scriptedRunner(
        repoOutcomes({ [STATUS_CMD]: { stdout: `${status}\0` } }),
    );

    // Act
    const facts = await collectBoundaryFacts({ repoRoot: "/repo", runner });

    // Assert
    assert.deepEqual(facts.tree, {
        dirty: true,
        count: 3,
        files: ["a file.txt", "renamed file.txt", "untracked.txt"],
    });
});

test("collectBoundaryFacts_whenStatusFails_rejectsNamingTheStep", async () => {
    // Arrange
    const { runner } = scriptedRunner(
        repoOutcomes({
            [STATUS_CMD]: { status: 128, stderr: "fatal: not a git repo\n" },
        }),
    );

    // Act & Assert
    await assert.rejects(
        () => collectBoundaryFacts({ repoRoot: "/repo", runner }),
        /git status failed \(exit 128\): fatal: not a git repo/u,
    );
});
