// Tests for lib/base-tree.mts: the base revision's config and source tree.
// Run: node --test runtime/lib/base-tree.test.mts
//
// The ratchet and the staged-migration guard read the config and the source at
// the base revision. These tests drive a real temporary git repository (no
// network, signing disabled repo-locally) so the plumbing is exercised, not
// mocked away.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, test } from "node:test";

import { run } from "../../lib/proc.mts";
import { cleanupTempDirs, makeTempDir } from "../test-helpers.mts";
import {
    BASE_REF_ENV,
    materialiseBaseTree,
    resolveBaseRef,
} from "./base-tree.mts";

afterEach(cleanupTempDirs);

/** Git in a fixture repo: signing and identity pinned, failures loud. */
async function git({
    dir,
    args,
}: {
    dir: string;
    args: string[];
}): Promise<string> {
    const result = await run({
        cmd: "git",
        args: [
            "-c",
            "user.name=Gate Test",
            "-c",
            "user.email=gate@example.com",
            "-c",
            "commit.gpgsign=false",
            ...args,
        ],
        cwd: dir,
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
}

async function writeRepoFile({
    dir,
    path,
    content,
}: {
    dir: string;
    path: string;
    content: string;
}): Promise<void> {
    await mkdir(join(dir, dirname(path)), { recursive: true });
    await writeFile(join(dir, path), content);
}

/** A fresh repo with one commit, optionally publishing origin/HEAD. */
async function makeRepo({
    files,
    originHead = false,
}: {
    files: Record<string, string>;
    originHead?: boolean;
}): Promise<{ dir: string; commit: string }> {
    const dir = await makeTempDir("defined-base-");
    await git({ dir, args: ["init", "-q", "-b", "main"] });
    for (const [path, content] of Object.entries(files)) {
        await writeRepoFile({ dir, path, content });
    }
    await git({ dir, args: ["add", "-A"] });
    await git({ dir, args: ["commit", "-qm", "base"] });
    const commit = await git({ dir, args: ["rev-parse", "HEAD"] });
    if (originHead) {
        await git({
            dir,
            args: [
                "symbolic-ref",
                "refs/remotes/origin/HEAD",
                "refs/heads/main",
            ],
        });
    }
    return { dir, commit };
}

test("resolveBaseRef resolves an explicit base ref to a commit", async () => {
    // Arrange
    const { dir, commit } = await makeRepo({ files: { "a.txt": "a\n" } });

    // Act
    const resolved = await resolveBaseRef({
        repoRoot: dir,
        env: { [BASE_REF_ENV]: commit },
    });

    // Assert
    assert.equal(resolved, commit);
});

test("resolveBaseRef falls back to origin/HEAD", async () => {
    // Arrange
    const { dir, commit } = await makeRepo({
        files: { "a.txt": "a\n" },
        originHead: true,
    });

    // Act
    const resolved = await resolveBaseRef({ repoRoot: dir, env: {} });

    // Assert
    assert.equal(resolved, commit);
});

test("resolveBaseRef reports no base when neither ref exists", async () => {
    // Arrange
    const { dir } = await makeRepo({ files: { "a.txt": "a\n" } });

    // Act
    const resolved = await resolveBaseRef({ repoRoot: dir, env: {} });

    // Assert
    assert.equal(resolved, null);
});

test("resolveBaseRef refuses an explicit ref that does not resolve", async () => {
    // Arrange
    const { dir } = await makeRepo({ files: { "a.txt": "a\n" } });

    // Act & Assert
    await assert.rejects(
        () =>
            resolveBaseRef({
                repoRoot: dir,
                env: { [BASE_REF_ENV]: "no-such-ref" },
            }),
        /DEFINED_BASE_REF "no-such-ref" does not resolve/u,
    );
});

test("materialiseBaseTree exposes the base .defined.json", async () => {
    // Arrange
    const { dir, commit } = await makeRepo({
        files: { ".defined.json": '{"seed":["editorconfig"]}\n' },
    });

    // Act
    const tree = await materialiseBaseTree({ repoRoot: dir, commit });

    // Assert
    assert.equal(tree.configText, '{"seed":["editorconfig"]}\n');
    await tree.dispose();
});

test("materialiseBaseTree reports an absent .defined.json as null", async () => {
    // Arrange
    const { dir, commit } = await makeRepo({ files: { "a.txt": "a\n" } });

    // Act
    const tree = await materialiseBaseTree({ repoRoot: dir, commit });

    // Assert
    assert.equal(tree.configText, null);
    await tree.dispose();
});

test("materialiseBaseTree lists the base revision's tracked files", async () => {
    // Arrange
    const { dir, commit } = await makeRepo({
        files: { "a.txt": "a\n", "src/b.ts": "b\n" },
    });

    // Act
    const tree = await materialiseBaseTree({ repoRoot: dir, commit });

    // Assert
    assert.deepEqual([...tree.files], ["a.txt", "src/b.ts"]);
    await tree.dispose();
});

test("materialiseBaseTree reads a base file's content", async () => {
    // Arrange
    const { dir, commit } = await makeRepo({ files: { "a.txt": "base\n" } });

    // Act
    const tree = await materialiseBaseTree({ repoRoot: dir, commit });

    // Assert
    assert.equal(await tree.readFile("a.txt"), "base\n");
    await tree.dispose();
});

test("materialiseBaseTree reads the base content, not the working tree", async () => {
    // Arrange
    const { dir, commit } = await makeRepo({ files: { "a.txt": "base\n" } });
    await writeFile(join(dir, "a.txt"), "working\n");

    // Act
    const tree = await materialiseBaseTree({ repoRoot: dir, commit });

    // Assert
    assert.equal(await tree.readFile("a.txt"), "base\n");
    await tree.dispose();
});

test("materialiseBaseTree reports a file absent from the base as null", async () => {
    // Arrange
    const { dir, commit } = await makeRepo({ files: { "a.txt": "a\n" } });

    // Act
    const tree = await materialiseBaseTree({ repoRoot: dir, commit });

    // Assert
    assert.equal(await tree.readFile("added-later.txt"), null);
    await tree.dispose();
});

test("materialiseBaseTree refuses a path outside the tracked base tree", async () => {
    // Arrange
    const { dir, commit } = await makeRepo({ files: { "a.txt": "a\n" } });

    // Act
    const tree = await materialiseBaseTree({ repoRoot: dir, commit });

    // Assert
    assert.equal(await tree.readFile("../outside.txt"), null);
    await tree.dispose();
});

test("materialiseBaseTree fails loudly on an unresolvable commit", async () => {
    // Arrange
    const { dir } = await makeRepo({ files: { "a.txt": "a\n" } });

    // Act & Assert
    await assert.rejects(
        () => materialiseBaseTree({ repoRoot: dir, commit: "deadbeef" }),
        /git rev-parse --verify.*did not resolve/u,
    );
});

test("materialiseBaseTree records the resolved commit", async () => {
    // Arrange
    const { dir, commit } = await makeRepo({ files: { "a.txt": "a\n" } });

    // Act
    const tree = await materialiseBaseTree({ repoRoot: dir, commit: "HEAD" });

    // Assert
    assert.equal(tree.commit, commit);
    await tree.dispose();
});

test("materialiseBaseTree disposes its extraction directory", async () => {
    // Arrange
    const { dir, commit } = await makeRepo({ files: { "a.txt": "a\n" } });
    const tree = await materialiseBaseTree({ repoRoot: dir, commit });

    // Act
    await tree.dispose();

    // Assert
    assert.equal(existsSync(tree.dir), false);
});

/** A runner returning a canned result per call; no git or tar is executed. */
function cannedRunner(
    respond: (input: { cmd: string; args?: string[] }) => {
        status: number;
        stdout?: string;
        stderr?: string;
    },
): typeof run {
    return (async (input: { cmd: string; args?: string[] }) => {
        const outcome = respond(input);
        return {
            status: outcome.status,
            stdout: outcome.stdout ?? "",
            stderr: outcome.stderr ?? "",
            signal: null,
            timedOut: false,
            cancelled: false,
            truncated: false,
        };
    }) as typeof run;
}

test("resolveBaseRef reports no base when the fallback yields no commit", async () => {
    // Arrange
    const runner = cannedRunner(() => ({ status: 0, stdout: "" }));

    // Act
    const resolved = await resolveBaseRef({
        repoRoot: ".",
        env: {},
        runner,
    });

    // Assert
    assert.equal(resolved, null);
});

test("materialiseBaseTree fails loudly when git archive fails", async () => {
    // Arrange
    const runner = cannedRunner(({ args }) =>
        args?.[0] === "rev-parse"
            ? { status: 0, stdout: "abc123\n" }
            : { status: 2 },
    );

    // Act & Assert
    await assert.rejects(
        () =>
            materialiseBaseTree({
                repoRoot: ".",
                commit: "abc123",
                runner,
            }),
        /git archive abc123 failed \(exit 2\): no output/u,
    );
});

test("materialiseBaseTree fails loudly when tar extraction fails", async () => {
    // Arrange
    const runner = cannedRunner(({ args }) => {
        if (args?.[0] === "rev-parse") {
            return { status: 0, stdout: "abc123\n" };
        }
        if (args?.[0] === "archive") {
            return { status: 0 };
        }
        return { status: 1, stderr: "tar boom" };
    });

    // Act & Assert
    await assert.rejects(
        () =>
            materialiseBaseTree({
                repoRoot: ".",
                commit: "abc123",
                runner,
            }),
        /tar extraction of abc123 failed \(exit 1\): tar boom/u,
    );
});

test("materialiseBaseTree reads an export-ignored base path as null", async () => {
    // Arrange: `git archive` honours export-ignore, so the path stays tracked
    // but has no extracted content; the guard must read it as absent, never
    // crash (the stricter direction — no base findings are grandfathered).
    const { dir, commit } = await makeRepo({
        files: {
            ".gitattributes": "hidden.txt export-ignore\n",
            "hidden.txt": "secret\n",
            "a.txt": "a\n",
        },
    });

    // Act
    const tree = await materialiseBaseTree({ repoRoot: dir, commit });

    // Assert
    assert.equal(await tree.readFile("hidden.txt"), null);
    await tree.dispose();
});
