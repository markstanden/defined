// Tests for lib/ctx.mts: run-context assembly (argv parsing lives in argv.test.mts).
// Run: node --test runtime/lib/ctx.test.mts

import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import { createRunContext } from "./ctx.mts";

const tempDirs: string[] = [];

afterEach(async () => {
    await Promise.all(
        tempDirs
            .splice(0)
            .map((dir) => rm(dir, { recursive: true, force: true })),
    );
});

async function tempGitTree(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "quality-ctx-"));
    tempDirs.push(dir);
    await mkdir(join(dir, ".git"));
    return dir;
}

test("createRunContext_derivesRepoRootViaGitMarkerWalkUp", async () => {
    // Arrange
    const root = await tempGitTree();
    const nested = join(root, "deep");
    await mkdir(nested);

    // Act
    const ctx = await createRunContext({
        verb: "verify",
        startDir: nested,
        presentation: "min",
        timings: true,
    });

    // Assert
    assert.equal(ctx.repoRoot, root);
    assert.equal(ctx.verb, "verify");
    assert.equal(ctx.presentation, "min");
    assert.equal(ctx.timings, true);
});

test("createRunContext_resolvesNamedFilesAgainstTheRepo", async () => {
    // Arrange
    const dir = await tempGitTree();
    await mkdir(join(dir, "tests"));
    await writeFile(join(dir, "tests", "a.test.ts"), "", { flag: "w" });

    // Act
    const ctx = await createRunContext({
        verb: "scan",
        startDir: dir,
        presentation: "min",
        timings: false,
        files: ["tests/a.test.ts"],
    });

    // Assert
    assert.deepEqual(ctx.files, [
        { path: "tests/a.test.ts", directory: false },
    ]);
});

test("createRunContext_resolvesANamedDirectoryAsADirectory", async () => {
    // Arrange
    const dir = await tempGitTree();
    await mkdir(join(dir, "lib", "adapters"), { recursive: true });

    // Act
    const ctx = await createRunContext({
        verb: "scan",
        startDir: dir,
        presentation: "min",
        timings: false,
        files: ["lib/adapters"],
    });

    // Assert
    assert.deepEqual(ctx.files, [{ path: "lib/adapters", directory: true }]);
});

test("createRunContext_resolvesTheRepositoryRootAsDot", async () => {
    // Arrange
    const dir = await tempGitTree();

    // Act
    const ctx = await createRunContext({
        verb: "scan",
        startDir: dir,
        presentation: "min",
        timings: false,
        files: ["."],
    });

    // Assert
    assert.deepEqual(ctx.files, [{ path: ".", directory: true }]);
});

test("createRunContext_rejectsANamedFileOutsideTheRepository", async () => {
    // Arrange
    const dir = await tempGitTree();
    const outside = await mkdtemp(join(tmpdir(), "quality-outside-"));
    tempDirs.push(outside);
    const file = join(outside, "outside.test.ts");
    await writeFile(file, "");

    // Act & Assert
    await assert.rejects(
        createRunContext({
            verb: "scan",
            startDir: dir,
            presentation: "min",
            timings: false,
            files: [file],
        }),
        /no such file in the repository/u,
    );
});

test("createRunContext_rejectsANamedFileThatDoesNotExist", async () => {
    // Arrange
    const dir = await tempGitTree();

    // Act & Assert
    await assert.rejects(
        createRunContext({
            verb: "scan",
            startDir: dir,
            presentation: "min",
            timings: false,
            files: ["missing.test.ts"],
        }),
        /no such file/u,
    );
});
