// Tests for steps/architecture.mts: the read-only import-cycle step.
// Run: node --test runtime/steps/architecture.test.mts

import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, test } from "node:test";

import { runArchitectureStep } from "./architecture.mts";
import { cleanupTempDirs, makeTempDir } from "../test-helpers.mts";

afterEach(cleanupTempDirs);

/** A temp repo holding the given files. */
async function makeRepo(files: Record<string, string>): Promise<string> {
    const dir = await makeTempDir("quality-architecture-");
    for (const [path, text] of Object.entries(files)) {
        await mkdir(dirname(join(dir, path)), { recursive: true });
        await writeFile(join(dir, path), text);
    }
    return dir;
}

test("architecture skips in fix mode", async () => {
    // Arrange
    const repoRoot = await makeRepo({ "a.mts": 'import "./a.mts";\n' });

    // Act
    const result = await runArchitectureStep({
        ctx: { mode: "fix", repoRoot },
        trackedFiles: ["a.mts"],
    });

    // Assert
    assert.equal(result.status, "skip");
    assert.match(result.notice ?? "", /read-only/u);
});

test("architecture passes a clean DAG", async () => {
    // Arrange
    const repoRoot = await makeRepo({
        "a.mts": 'import "./b.mts";\n',
        "b.mts": "export const b = 1;\n",
    });

    // Act
    const result = await runArchitectureStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["a.mts", "b.mts"],
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.match(result.notice ?? "", /2 file\(s\) clean/u);
});

test("architecture fails a cycle at the closing import", async () => {
    // Arrange
    const repoRoot = await makeRepo({
        "a.mts": 'import "./b.mts";\n',
        "b.mts": 'import "./a.mts";\n',
    });

    // Act
    const result = await runArchitectureStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["a.mts", "b.mts"],
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.equal(result.errors?.[0]?.rule, "defined/import-cycle");
    assert.equal(result.errors?.[0]?.file, "a.mts");
    assert.equal(result.errors?.[0]?.line, 1);
    assert.match(
        result.errors?.[0]?.message ?? "",
        /a\.mts → b\.mts → a\.mts/u,
    );
});

test("architecture excludes test files from the graph", async () => {
    // Arrange — the only cycle runs through a test module.
    const repoRoot = await makeRepo({
        "a.mts": 'import "./a.test.mts";\n',
        "a.test.mts": 'import "./a.mts";\n',
    });

    // Act
    const result = await runArchitectureStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["a.mts", "a.test.mts"],
        inventoryFiles: ["a.mts", "a.test.mts"],
    });

    // Assert
    assert.equal(result.status, "pass");
});

test("architecture silences a noted cycle but counts it", async () => {
    // Arrange
    const repoRoot = await makeRepo({
        "a.mts": [
            "// Why use import-cycle here: the pair is one state machine.",
            'import "./b.mts";',
            "",
        ].join("\n"),
        "b.mts": 'import "./a.mts";\n',
    });

    // Act
    const result = await runArchitectureStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["a.mts", "b.mts"],
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.match(result.notice ?? "", /1 noted cycle/u);
});

test("architecture judges only the narrowed selection", async () => {
    // Arrange — b.mts is inventory but not selected, so no cycle is judged.
    const repoRoot = await makeRepo({
        "a.mts": 'import "./b.mts";\n',
        "b.mts": 'import "./a.mts";\n',
    });

    // Act
    const result = await runArchitectureStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["a.mts"],
        inventoryFiles: ["a.mts", "b.mts"],
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.match(result.notice ?? "", /1 file\(s\) clean/u);
});

test("architecture skips a selection with no JS/TS file", async () => {
    // Arrange
    const repoRoot = await makeRepo({ "readme.md": "# notes\n" });

    // Act
    const result = await runArchitectureStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["readme.md"],
    });

    // Assert
    assert.equal(result.status, "skip");
    assert.match(result.notice ?? "", /no JS\/TS file in the selection/u);
});

test("architecture reports a tracked file it cannot read", async () => {
    // Arrange
    const repoRoot = await makeRepo({ "a.mts": "export const a = 1;\n" });

    // Act
    const result = await runArchitectureStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["a.mts", "missing.mts"],
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(result.notice ?? "", /cannot read "missing\.mts"/u);
});
