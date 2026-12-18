// Tests for steps/architecture.mts: the read-only import-cycle step.
// Run: node --test runtime/steps/architecture.test.mts

import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, test } from "node:test";

import { applyBaseConfig, resetBaseConfig } from "../core/base-session.mts";
import { runArchitectureStep } from "./architecture.mts";
import { cleanupTempDirs, makeTempDir } from "../test-helpers.mts";

afterEach(cleanupTempDirs);
afterEach(resetBaseConfig);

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

test("architecture fails a lower-rank import into a higher rank", async () => {
    // Arrange
    const repoRoot = await makeRepo({
        ".defined.json": JSON.stringify({
            purity: {
                layers: [
                    { rank: 0, selectors: ["lib/core/**"] },
                    { rank: 1, selectors: ["lib/app/**"] },
                ],
            },
        }),
        "lib/core/store.mts":
            'import { run } from "../app/run.mts";\nexport const store = run;\n',
        "lib/app/run.mts": "export const run = 1;\n",
    });

    // Act
    const result = await runArchitectureStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["lib/core/store.mts", "lib/app/run.mts"],
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.equal(result.errors?.[0]?.rule, "defined/layer-direction");
    assert.match(
        result.errors?.[0]?.message ?? "",
        /layer direction: "lib\/core\/store\.mts" \(rank 0\) imports "lib\/app\/run\.mts" \(rank 1\)/u,
    );
});

test("architecture passes ranks that only import downward", async () => {
    // Arrange
    const repoRoot = await makeRepo({
        ".defined.json": JSON.stringify({
            purity: {
                layers: [
                    { rank: 0, selectors: ["lib/core/**"] },
                    { rank: 1, selectors: ["lib/app/**"] },
                ],
            },
        }),
        "lib/app/run.mts":
            'import { store } from "../core/store.mts";\nexport const run = store;\n',
        "lib/core/store.mts": "export const store = 1;\n",
    });

    // Act
    const result = await runArchitectureStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["lib/app/run.mts", "lib/core/store.mts"],
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.match(result.notice ?? "", /2 ranked layer\(s\) clean/u);
});

test("architecture passes a noted rank inversion and counts it", async () => {
    // Arrange
    const repoRoot = await makeRepo({
        ".defined.json": JSON.stringify({
            purity: {
                layers: [
                    { rank: 0, selectors: ["lib/core/**"] },
                    { rank: 1, selectors: ["lib/app/**"] },
                ],
            },
        }),
        "lib/core/store.mts": [
            "// Why use layer-direction here: the catalogue is a static table.",
            'import { run } from "../app/run.mts";',
            "export const store = run;",
            "",
        ].join("\n"),
        "lib/app/run.mts": "export const run = 1;\n",
    });

    // Act
    const result = await runArchitectureStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["lib/core/store.mts", "lib/app/run.mts"],
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.match(result.notice ?? "", /1 noted layer violation/u);
});

test("architecture errors when two ranks claim one file", async () => {
    // Arrange
    const repoRoot = await makeRepo({
        ".defined.json": JSON.stringify({
            purity: {
                layers: [
                    { rank: 0, selectors: ["lib/**"] },
                    { rank: 1, selectors: ["lib/app/**"] },
                ],
            },
        }),
        "lib/app/run.mts": "export const run = 1;\n",
    });

    // Act
    const result = await runArchitectureStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["lib/app/run.mts"],
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(
        result.notice ?? "",
        /purity: layers: "lib\/app\/run\.mts" is declared in rank 0 and rank 1/u,
    );
});

test("architecture counts a noted cycle beside a reported one", async () => {
    // Arrange
    const repoRoot = await makeRepo({
        "a.mts": 'import "./b.mts";\n',
        "b.mts": 'import "./a.mts";\n',
        "c.mts": [
            "// Why use import-cycle here: the pair is one state machine.",
            'import "./d.mts";',
            "",
        ].join("\n"),
        "d.mts": 'import "./c.mts";\n',
    });

    // Act
    const result = await runArchitectureStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["a.mts", "b.mts", "c.mts", "d.mts"],
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /1 import cycle\(s\), 1 noted cycle/u);
});

test("architecture counts a noted layer violation beside a reported one", async () => {
    // Arrange
    const repoRoot = await makeRepo({
        ".defined.json": JSON.stringify({
            purity: {
                layers: [
                    { rank: 0, selectors: ["lib/core/**"] },
                    { rank: 1, selectors: ["lib/app/**"] },
                ],
            },
        }),
        "lib/core/one.mts":
            'import { a } from "../app/a.mts";\nexport const one = a;\n',
        "lib/core/two.mts": [
            "// Why use layer-direction here: the catalogue names its adapters.",
            'import { b } from "../app/b.mts";',
            "export const two = b;",
            "",
        ].join("\n"),
        "lib/app/a.mts": "export const a = 1;\n",
        "lib/app/b.mts": "export const b = 2;\n",
    });

    // Act
    const result = await runArchitectureStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: [
            "lib/core/one.mts",
            "lib/core/two.mts",
            "lib/app/a.mts",
            "lib/app/b.mts",
        ],
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(
        result.notice ?? "",
        /1 layer violation\(s\), 1 noted layer violation/u,
    );
});

test("architecture fails a pure module that reaches a declared adapter", async () => {
    // Arrange
    const repoRoot = await makeRepo({
        ".defined.json": JSON.stringify({
            purity: {
                pureModules: ["lib/pure.mts"],
                effects: {
                    scope: ["lib/**"],
                    allow: { "lib/adapter.mts": ["fs"] },
                },
            },
        }),
        "lib/pure.mts":
            'import { mid } from "./mid.mts";\nexport const pure = mid;\n',
        "lib/mid.mts":
            'import { read } from "./adapter.mts";\nexport const mid = read;\n',
        "lib/adapter.mts": "export const read = 1;\n",
    });

    // Act
    const result = await runArchitectureStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["lib/pure.mts", "lib/mid.mts", "lib/adapter.mts"],
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.equal(result.errors?.[0]?.rule, "defined/pure-module");
    assert.equal(result.errors?.[0]?.file, "lib/pure.mts");
    assert.equal(result.errors?.[0]?.line, 1);
    assert.match(
        result.errors?.[0]?.message ?? "",
        /lib\/pure\.mts → lib\/mid\.mts → lib\/adapter\.mts/u,
    );
    assert.match(result.notice ?? "", /1 pure-module chain\(s\)/u);
});

test("architecture passes a chain reached only through a type-only import", async () => {
    // Arrange
    const repoRoot = await makeRepo({
        ".defined.json": JSON.stringify({
            purity: {
                pureModules: ["lib/pure.mts"],
                effects: {
                    scope: ["lib/**"],
                    allow: { "lib/adapter.mts": ["fs"] },
                },
            },
        }),
        "lib/pure.mts":
            'import type { Mid } from "./mid.mts";\nexport type Pure = Mid;\n',
        "lib/mid.mts":
            'import { read } from "./adapter.mts";\nexport const mid = read;\n',
        "lib/adapter.mts": "export const read = 1;\n",
    });

    // Act
    const result = await runArchitectureStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["lib/pure.mts", "lib/mid.mts", "lib/adapter.mts"],
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.match(result.notice ?? "", /1 pure module\(s\) clean/u);
});

test("architecture ignores an adapter only a scope orchestrator reaches", async () => {
    // Arrange — the orchestrator is in the frontier but not declared pure.
    const repoRoot = await makeRepo({
        ".defined.json": JSON.stringify({
            purity: {
                pureModules: ["lib/pure.mts"],
                effects: {
                    scope: ["lib/**"],
                    allow: { "lib/adapter.mts": ["fs"] },
                },
            },
        }),
        "lib/pure.mts": "export const pure = 1;\n",
        "lib/orchestrator.mts":
            'import { read } from "./adapter.mts";\nexport const run = read;\n',
        "lib/adapter.mts": "export const read = 1;\n",
    });

    // Act
    const result = await runArchitectureStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: [
            "lib/pure.mts",
            "lib/orchestrator.mts",
            "lib/adapter.mts",
        ],
    });

    // Assert
    assert.equal(result.status, "pass");
});

test("architecture resolves pureModules over the whole inventory", async () => {
    // Arrange — the declared pure module is outside this narrowed selection.
    const repoRoot = await makeRepo({
        ".defined.json": JSON.stringify({
            purity: { pureModules: ["lib/pure.mts"] },
        }),
        "lib/pure.mts": "export const pure = 1;\n",
        "lib/other.mts": "export const other = 2;\n",
    });

    // Act
    const result = await runArchitectureStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["lib/other.mts"],
        inventoryFiles: ["lib/other.mts", "lib/pure.mts"],
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.match(result.notice ?? "", /1 file\(s\) clean/u);
});

test("architecture drops a stale base pureModules selector after the file moves", async () => {
    // Arrange — the base named the old path; the branch moved it under a glob.
    applyBaseConfig({
        version: "",
        purity: { pureModules: ["runtime/lib/severities.mts"] },
    });
    const repoRoot = await makeRepo({
        ".defined.json": JSON.stringify({
            purity: { pureModules: ["runtime/core/**"] },
        }),
        "runtime/core/severities.mts": "export const rank = 1;\n",
    });

    // Act
    const result = await runArchitectureStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["runtime/core/severities.mts"],
        inventoryFiles: ["runtime/core/severities.mts"],
    });

    // Assert
    assert.equal(result.status, "pass");
});

test("architecture follows a chain only through judged helpers", async () => {
    // Arrange — mid.mts is inventory, never judged, so the chain is unseen.
    const repoRoot = await makeRepo({
        ".defined.json": JSON.stringify({
            purity: {
                pureModules: ["lib/pure.mts"],
                effects: {
                    scope: ["lib/**"],
                    allow: { "lib/adapter.mts": ["fs"] },
                },
            },
        }),
        "lib/pure.mts":
            'import { mid } from "./mid.mts";\nexport const pure = mid;\n',
        "lib/mid.mts":
            'import { read } from "./adapter.mts";\nexport const mid = read;\n',
        "lib/adapter.mts": "export const read = 1;\n",
    });

    // Act
    const result = await runArchitectureStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["lib/pure.mts", "lib/adapter.mts"],
        inventoryFiles: ["lib/pure.mts", "lib/mid.mts", "lib/adapter.mts"],
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.match(result.notice ?? "", /2 file\(s\) clean/u);
});
