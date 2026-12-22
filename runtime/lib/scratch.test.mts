// Tests for runtime/lib/scratch.mts: the no-fix scratch workspace for the
// dotnet steps.
// Run: node --test runtime/lib/scratch.test.mts

import assert from "node:assert/strict";
import { appendFileSync, cpSync, existsSync, symlinkSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import { fixtureGitEnv, run } from "../../lib/proc.mts";
import {
    cleanupTempDirs,
    makeGitFixture,
    makeTempDir,
    recordingRunner,
} from "../test-helpers.mts";
import {
    cleanupScratch,
    ensureScratch,
    scratchGitRunner,
    snapshotTree,
} from "./scratch.mts";

afterEach(cleanupTempDirs);

test("ensureScratch copies the git-scoped file list into a fresh dir", async () => {
    // Arrange
    const repoRoot = await makeTempDir("quality-scratch-");
    await writeFile(join(repoRoot, "App.csproj"), "<Project/>");
    await writeFile(join(repoRoot, ".editorconfig"), "root = true\n");
    const scratch = { dir: null as string | null };
    try {
        // Act
        const dir = ensureScratch({
            scratch,
            repoRoot,
            files: ["App.csproj", ".editorconfig"],
        });

        // Assert
        assert.notEqual(dir, repoRoot);
        assert.equal(scratch.dir, dir);
        assert.ok(existsSync(join(dir, "App.csproj")));
        assert.equal(
            await readFile(join(dir, ".editorconfig"), "utf8"),
            "root = true\n",
        );
    } finally {
        cleanupScratch(scratch);
        await rm(repoRoot, { recursive: true, force: true });
    }
});

test("ensureScratch copies nested files preserving the tree", async () => {
    // Arrange
    const repoRoot = await makeTempDir("quality-scratch-");
    await mkdir(join(repoRoot, "src/Nested"), { recursive: true });
    await writeFile(join(repoRoot, "src/Nested/Deep.cs"), "namespace N;\n");
    const scratch = { dir: null as string | null };
    try {
        // Act
        const dir = ensureScratch({
            scratch,
            repoRoot,
            files: ["src/Nested/Deep.cs"],
        });

        // Assert
        assert.equal(
            await readFile(join(dir, "src/Nested/Deep.cs"), "utf8"),
            "namespace N;\n",
        );
    } finally {
        cleanupScratch(scratch);
        await rm(repoRoot, { recursive: true, force: true });
    }
});

test("ensureScratch reuses an existing scratch dir", async () => {
    // Arrange
    const repoRoot = await makeTempDir("quality-scratch-");
    await writeFile(join(repoRoot, "App.csproj"), "<Project/>");
    const scratch = { dir: null as string | null };
    try {
        const first = ensureScratch({
            scratch,
            repoRoot,
            files: ["App.csproj"],
        });

        // Act — a second call against the dir the first one made.
        const second = ensureScratch({
            scratch,
            repoRoot,
            files: ["App.csproj"],
        });

        // Assert
        assert.equal(second, first);
    } finally {
        cleanupScratch(scratch);
        await rm(repoRoot, { recursive: true, force: true });
    }
});

test("ensureScratch skips a stale path that no longer exists", async () => {
    // Arrange
    const repoRoot = await makeTempDir("quality-scratch-");
    await writeFile(join(repoRoot, "App.csproj"), "<Project/>");
    const scratch = { dir: null as string | null };
    try {
        // Act
        // A repair deleted Old.cs between the inventory snapshot and the
        // no-fix scratch copy; the stale path must not abort the copy (#62).
        const dir = ensureScratch({
            scratch,
            repoRoot,
            files: ["App.csproj", "Old.cs"],
        });

        // Assert
        assert.ok(existsSync(join(dir, "App.csproj")));
        assert.ok(!existsSync(join(dir, "Old.cs")));
    } finally {
        cleanupScratch(scratch);
        await rm(repoRoot, { recursive: true, force: true });
    }
});

test("ensureScratch re-copies a file the source changed mid-copy", async () => {
    // Arrange
    const repoRoot = await makeTempDir("quality-scratch-");
    const source = join(repoRoot, "App.csproj");
    await writeFile(source, "<Project/>\n");
    const scratch = { dir: null as string | null };
    let first = true;
    const copyFn: typeof cpSync = (from, to) => {
        cpSync(from, to);
        if (first) {
            first = false;
            appendFileSync(source, "<!-- repair landed -->\n");
        }
    };
    try {
        // Act
        const dir = ensureScratch({
            scratch,
            repoRoot,
            files: ["App.csproj"],
            copyFn,
        });

        // Assert
        assert.equal(
            await readFile(join(dir, "App.csproj"), "utf8"),
            "<Project/>\n<!-- repair landed -->\n",
        );
    } finally {
        cleanupScratch(scratch);
        await rm(repoRoot, { recursive: true, force: true });
    }
});

test("ensureScratch retries when a copy throws mid-copy", async () => {
    // Arrange
    const repoRoot = await makeTempDir("quality-scratch-");
    await writeFile(join(repoRoot, "App.csproj"), "<Project/>\n");
    const scratch = { dir: null as string | null };
    let first = true;
    const copyFn: typeof cpSync = (from, to) => {
        if (first) {
            first = false;
            throw new Error("source vanished mid-copy");
        }
        cpSync(from, to);
    };
    try {
        // Act
        const dir = ensureScratch({
            scratch,
            repoRoot,
            files: ["App.csproj"],
            copyFn,
        });

        // Assert
        assert.equal(
            await readFile(join(dir, "App.csproj"), "utf8"),
            "<Project/>\n",
        );
    } finally {
        cleanupScratch(scratch);
        await rm(repoRoot, { recursive: true, force: true });
    }
});

test("ensureScratch fails loudly when the source never stops changing", async () => {
    // Arrange
    const repoRoot = await makeTempDir("quality-scratch-");
    const source = join(repoRoot, "App.csproj");
    await writeFile(source, "<Project/>\n");
    const scratch = { dir: null as string | null };
    const copyFn: typeof cpSync = (from, to) => {
        cpSync(from, to);
        appendFileSync(source, "<!-- repair rewrites -->\n");
    };
    try {
        // Act & Assert
        assert.throws(
            () =>
                ensureScratch({
                    scratch,
                    repoRoot,
                    files: ["App.csproj"],
                    copyFn,
                }),
            /concurrent writer/u,
        );
    } finally {
        cleanupScratch(scratch);
        await rm(repoRoot, { recursive: true, force: true });
    }
});

test("snapshotTree records a symlink without descending it", async () => {
    // Arrange
    const root = await makeTempDir("quality-scratch-");
    await mkdir(join(root, "nested"));
    await writeFile(join(root, "nested/Deep.cs"), "namespace N;\n");
    // A self-referential link: following it would recurse until ELOOP.
    symlinkSync(".", join(root, "nested/loop"), "dir");
    try {
        // Act
        const snapshot = snapshotTree(root);

        // Assert
        assert.ok(snapshot.has("nested/loop"));
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("cleanupScratch removes the dir and clears the box", async () => {
    // Arrange
    const repoRoot = await makeTempDir("quality-scratch-");
    await writeFile(join(repoRoot, "App.csproj"), "<Project/>");
    const scratch = { dir: null as string | null };
    const dir = ensureScratch({ scratch, repoRoot, files: ["App.csproj"] });

    // Act
    cleanupScratch(scratch);

    // Assert
    assert.equal(scratch.dir, null);
    assert.ok(!existsSync(dir));
    await rm(repoRoot, { recursive: true, force: true });
});

test("cleanupScratch is a no-op for an empty box", () => {
    // Act & Assert
    // The contract is "no throw and no unlink attempt" for a box nothing was
    // ever created in, so the assertion is the absence of an error.
    assert.doesNotThrow(() => cleanupScratch({ dir: null }));
});

const LENT_GIT_ROWS = [
    { name: "scratchRoot", cwdOffset: "" },
    { name: "nestedScratchDir", cwdOffset: "/packages/a" },
] as const;

for (const row of LENT_GIT_ROWS) {
    test(`scratchGitRunner_${row.name}Child_getsLentGitEnvironment`, async () => {
        // Arrange
        const repoRoot = await makeTempDir("quality-scratch-git-");
        await mkdir(join(repoRoot, ".git"));
        const scratch = { dir: null as string | null };
        const scratchDir = ensureScratch({ scratch, repoRoot, files: [] });
        const { runner, calls } = recordingRunner();
        const wrapped = scratchGitRunner({ runner, repoRoot, scratch });
        try {
            // Act
            await wrapped({
                cmd: "sh",
                args: ["-c", "git status"],
                cwd: `${scratchDir}${row.cwdOffset}`,
                env: { PATH: "/bin" },
            });

            // Assert
            assert.deepEqual(calls.at(-1)?.env, {
                PATH: "/bin",
                GIT_DIR: join(repoRoot, ".git"),
                GIT_WORK_TREE: scratchDir,
                GIT_OPTIONAL_LOCKS: "0",
            });
        } finally {
            cleanupScratch(scratch);
        }
    });
}

// Why use multi-statement-act here: two scratch children prove one probe verdict serves the pass
test("scratchGitRunner_secondScratchChild_reusesProbeVerdict", async () => {
    // Arrange
    const repoRoot = await makeTempDir("quality-scratch-git-reuse-");
    await mkdir(join(repoRoot, ".git"));
    const scratch = { dir: null as string | null };
    const scratchDir = ensureScratch({ scratch, repoRoot, files: [] });
    const { runner, calls } = recordingRunner();
    const wrapped = scratchGitRunner({ runner, repoRoot, scratch });
    try {
        // Act — two scratch children in one pass.
        await wrapped({
            cmd: "sh",
            args: ["-c", "git status"],
            cwd: scratchDir,
        });
        await wrapped({ cmd: "sh", args: ["-c", "git log"], cwd: scratchDir });

        // Assert
        assert.deepEqual(
            calls.map((call) => call.cmd),
            ["git", "sh", "sh"],
        );
        assert.ok(
            calls
                .slice(1)
                .every((call) => call.env?.GIT_DIR === join(repoRoot, ".git")),
        );
    } finally {
        cleanupScratch(scratch);
    }
});

test("scratchGitRunner_repoChild_passesOptionsThrough", async () => {
    // Arrange
    const repoRoot = await makeTempDir("quality-scratch-git-repo-");
    await mkdir(join(repoRoot, ".git"));
    const scratch = { dir: null as string | null };
    ensureScratch({ scratch, repoRoot, files: [] });
    const { runner, calls } = recordingRunner();
    const wrapped = scratchGitRunner({ runner, repoRoot, scratch });
    const options = {
        cmd: "sh",
        args: ["-c", "echo repo"],
        cwd: repoRoot,
        env: { PATH: "/bin" },
    };
    try {
        // Act
        await wrapped(options);

        // Assert
        assert.deepEqual(calls, [options]);
    } finally {
        cleanupScratch(scratch);
    }
});

test("scratchGitRunner_siblingPrefixChild_passesOptionsThrough", async () => {
    // Arrange
    const repoRoot = await makeTempDir("quality-scratch-git-sibling-");
    await mkdir(join(repoRoot, ".git"));
    const scratch = { dir: null as string | null };
    const scratchDir = ensureScratch({ scratch, repoRoot, files: [] });
    const { runner, calls } = recordingRunner();
    const wrapped = scratchGitRunner({ runner, repoRoot, scratch });
    const options = {
        cmd: "sh",
        args: ["-c", "echo sibling"],
        cwd: `${scratchDir}-other`,
        env: { PATH: "/bin" },
    };
    try {
        // Act
        await wrapped(options);

        // Assert
        assert.deepEqual(calls, [options]);
    } finally {
        cleanupScratch(scratch);
    }
});

test("scratchGitRunner_undefinedCwd_passesOptionsThrough", async () => {
    // Arrange
    const repoRoot = await makeTempDir("quality-scratch-git-no-cwd-");
    await mkdir(join(repoRoot, ".git"));
    const scratch = { dir: null as string | null };
    ensureScratch({ scratch, repoRoot, files: [] });
    const { runner, calls } = recordingRunner();
    const wrapped = scratchGitRunner({ runner, repoRoot, scratch });
    const options = { cmd: "sh", args: ["-c", "echo anywhere"] };
    try {
        // Act
        await wrapped(options);

        // Assert
        assert.deepEqual(calls, [options]);
    } finally {
        cleanupScratch(scratch);
    }
});

test("scratchGitRunner_withoutScratchDir_passesOptionsThrough", async () => {
    // Arrange
    const repoRoot = await makeTempDir("quality-scratch-git-no-scratch-");
    const { runner, calls } = recordingRunner();
    const wrapped = scratchGitRunner({
        runner,
        repoRoot,
        scratch: { dir: null },
    });
    const options = {
        cmd: "sh",
        args: ["-c", "echo none"],
        cwd: `${repoRoot}/sub`,
        env: { PATH: "/bin" },
    };

    // Act
    await wrapped(options);

    // Assert
    assert.deepEqual(calls, [options]);
});

const UNUSABLE_GIT_ROWS = ["pointerFile", "absent"] as const;

for (const shape of UNUSABLE_GIT_ROWS) {
    test(`scratchGitRunner_${shape}Git_injectsNothing`, async () => {
        // Arrange
        const repoRoot = await makeTempDir("quality-scratch-git-shape-");
        if (shape === "pointerFile") {
            await writeFile(
                join(repoRoot, ".git"),
                "gitdir: /main/.git/worktrees/wt\n",
            );
        }
        const scratch = { dir: null as string | null };
        const scratchDir = ensureScratch({ scratch, repoRoot, files: [] });
        const { runner, calls } = recordingRunner();
        const wrapped = scratchGitRunner({ runner, repoRoot, scratch });
        const options = {
            cmd: "sh",
            args: ["-c", "git status"],
            cwd: scratchDir,
            env: { PATH: "/bin" },
        };
        try {
            // Act
            await wrapped(options);

            // Assert
            assert.deepEqual(calls, [options]);
        } finally {
            cleanupScratch(scratch);
        }
    });
}

// Why use multi-statement-act here: two scratch children prove a refused probe is not repeated
test("scratchGitRunner_failedProbe_injectsNothingAndIsNotRepeated", async () => {
    // Arrange
    const repoRoot = await makeTempDir("quality-scratch-git-probe-fail-");
    await mkdir(join(repoRoot, ".git"));
    const scratch = { dir: null as string | null };
    const scratchDir = ensureScratch({ scratch, repoRoot, files: [] });
    const { runner, calls } = recordingRunner({ git: { status: 128 } });
    const wrapped = scratchGitRunner({ runner, repoRoot, scratch });
    try {
        // Act — two scratch children after the refused probe.
        await wrapped({
            cmd: "sh",
            args: ["-c", "git status"],
            cwd: scratchDir,
            env: { PATH: "/bin" },
        });
        await wrapped({
            cmd: "sh",
            args: ["-c", "git log"],
            cwd: scratchDir,
            env: { PATH: "/bin" },
        });

        // Assert
        assert.deepEqual(
            calls.map((call) => call.cmd),
            ["git", "sh", "sh"],
        );
        assert.ok(
            calls.slice(1).every((call) => call.env?.GIT_DIR === undefined),
        );
    } finally {
        cleanupScratch(scratch);
    }
});

test("scratchGitRunner_inheritedEnvironment_isPreservedAlongsideLentVariables", async () => {
    // Arrange
    const repoRoot = await makeTempDir("quality-scratch-git-inherited-");
    await mkdir(join(repoRoot, ".git"));
    const scratch = { dir: null as string | null };
    const scratchDir = ensureScratch({ scratch, repoRoot, files: [] });
    const { runner, calls } = recordingRunner();
    const wrapped = scratchGitRunner({
        runner,
        repoRoot,
        scratch,
        environment: { all: () => ({ PATH: "/inherited" }) },
    });
    try {
        // Act
        await wrapped({
            cmd: "sh",
            args: ["-c", "git status"],
            cwd: scratchDir,
        });

        // Assert
        assert.deepEqual(calls.at(-1)?.env, {
            PATH: "/inherited",
            GIT_DIR: join(repoRoot, ".git"),
            GIT_WORK_TREE: scratchDir,
            GIT_OPTIONAL_LOCKS: "0",
        });
    } finally {
        cleanupScratch(scratch);
    }
});

test("scratchGitRunner_probe_invokesGitLsFilesInScratchWithLentEnvironment", async () => {
    // Arrange
    const repoRoot = await makeTempDir("quality-scratch-git-probe-shape-");
    await mkdir(join(repoRoot, ".git"));
    const scratch = { dir: null as string | null };
    const scratchDir = ensureScratch({ scratch, repoRoot, files: [] });
    const { runner, calls } = recordingRunner();
    const wrapped = scratchGitRunner({
        runner,
        repoRoot,
        scratch,
        environment: { all: () => ({ PATH: "/inherited" }) },
    });
    try {
        // Act
        await wrapped({
            cmd: "sh",
            args: ["-c", "git status"],
            cwd: scratchDir,
            env: { PATH: "/bin" },
        });

        // Assert
        assert.deepEqual(
            {
                cmd: calls[0]?.cmd,
                args: calls[0]?.args,
                env: calls[0]?.env,
            },
            {
                cmd: "git",
                args: ["-C", scratchDir, "ls-files"],
                env: {
                    PATH: "/inherited",
                    GIT_DIR: join(repoRoot, ".git"),
                    GIT_WORK_TREE: scratchDir,
                    GIT_OPTIONAL_LOCKS: "0",
                },
            },
        );
    } finally {
        cleanupScratch(scratch);
    }
});

// Why use multi-statement-act here: two scratch children prove a rejected probe is cached and not repeated
test("scratchGitRunner_rejectedProbe_injectsNothingAndIsNotRepeated", async () => {
    // Arrange
    const repoRoot = await makeTempDir("quality-scratch-git-probe-reject-");
    await mkdir(join(repoRoot, ".git"));
    const scratch = { dir: null as string | null };
    const scratchDir = ensureScratch({ scratch, repoRoot, files: [] });
    const calls: Array<{
        cmd: string;
        args?: string[];
        cwd?: string;
        env?: NodeJS.ProcessEnv;
    }> = [];
    const runner = (async (input: {
        cmd: string;
        args?: string[];
        cwd?: string;
        env?: NodeJS.ProcessEnv;
    }) => {
        calls.push(input);
        if (input.cmd === "git") {
            throw new Error("probe spawn failed");
        }
        return {
            status: 0,
            stdout: "",
            stderr: "",
            signal: null,
            timedOut: false,
            cancelled: false,
            truncated: false,
        };
    }) as typeof run;
    const wrapped = scratchGitRunner({ runner, repoRoot, scratch });
    try {
        // Act — two scratch children after the rejected probe.
        await wrapped({
            cmd: "sh",
            args: ["-c", "git status"],
            cwd: scratchDir,
            env: { PATH: "/bin" },
        });
        await wrapped({
            cmd: "sh",
            args: ["-c", "git log"],
            cwd: scratchDir,
            env: { PATH: "/bin" },
        });

        // Assert
        assert.deepEqual(
            calls.map((call) => call.cmd),
            ["git", "sh", "sh"],
        );
        assert.ok(calls.slice(1).every((call) => call.env?.PATH === "/bin"));
        assert.ok(
            calls.slice(1).every((call) => call.env?.GIT_DIR === undefined),
        );
    } finally {
        cleanupScratch(scratch);
    }
});

/** Create a committed fixture repo with git given an explicitly cleaned env. */
async function createScrubbedFixture({
    root,
    env,
}: {
    root: string;
    env: NodeJS.ProcessEnv;
}): Promise<string> {
    const git = async (args: string[]): Promise<string> => {
        const result = await run({
            cmd: "git",
            args: [
                "-c",
                "user.name=Fixture",
                "-c",
                "user.email=fixture@test",
                "-c",
                "commit.gpgsign=false",
                ...args,
            ],
            cwd: root,
            env,
        });
        assert.equal(
            result.status,
            0,
            `git ${args.join(" ")}: ${result.stderr}`,
        );
        return result.stdout.trim();
    };
    await git(["init", "-q", "-b", "main"]);
    await writeFile(join(root, "b.txt"), "b\n");
    await git(["add", "b.txt"]);
    await git(["commit", "-qm", "fixture"]);
    return git(["rev-parse", "HEAD"]);
}

test("fixtureGitEnv_gitInsideLentScratchContext_createsAndResolvesItsOwnFixture", async () => {
    // Arrange — capture the lent environment a scratch child receives.
    const checkout = await makeGitFixture({
        files: { "a.txt": "a\n" },
        prefix: "quality-scratch-lent-checkout-",
    });
    const scratch = { dir: null as string | null };
    const scratchDir = ensureScratch({
        scratch,
        repoRoot: checkout.dir,
        files: ["a.txt"],
    });
    const { runner: recorder, calls } = recordingRunner();
    const wrapped = scratchGitRunner({
        runner: recorder,
        repoRoot: checkout.dir,
        scratch,
    });
    const fixtureRoot = await makeTempDir("quality-scratch-lent-fixture-");
    try {
        await wrapped({
            cmd: "sh",
            args: ["-c", "true"],
            cwd: scratchDir,
            env: { PATH: "/usr/bin:/bin" },
        });
        const lentEnv = calls.at(-1)?.env ?? {};

        // Act
        const head = await createScrubbedFixture({
            root: fixtureRoot,
            env: fixtureGitEnv({ env: lentEnv }),
        });

        // Assert
        assert.equal(existsSync(join(fixtureRoot, ".git")), true);
        assert.notEqual(head, checkout.commit);
    } finally {
        cleanupScratch(scratch);
    }
});

test("scratchGitRunner_scratchGitRevParseHead_matchesCheckout", async () => {
    // Arrange — real git is the subject: the lent context reads the checkout.
    const fixture = await makeGitFixture({
        files: { "a.txt": "a\n" },
        prefix: "quality-scratch-real-git-",
    });
    const scratch = { dir: null as string | null };
    const scratchDir = ensureScratch({
        scratch,
        repoRoot: fixture.dir,
        files: ["a.txt"],
    });
    const wrapped = scratchGitRunner({
        runner: run,
        repoRoot: fixture.dir,
        scratch,
    });
    try {
        // Act
        const result = await wrapped({
            cmd: "git",
            args: ["rev-parse", "HEAD"],
            cwd: scratchDir,
        });

        // Assert
        assert.equal(result.status, 0);
        assert.equal(result.stdout.trim(), fixture.commit);
    } finally {
        cleanupScratch(scratch);
    }
});
