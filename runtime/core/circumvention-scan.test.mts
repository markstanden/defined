// Tests for core/circumvention-scan.mts: mechanical circumvention candidates
// from the effort diff, for the reflection report's Circumventions section.
// Run: node --test runtime/core/circumvention-scan.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import type { run } from "../../lib/proc.mts";
import {
    analyseDiff,
    beginFile,
    consumeHunkLine,
    isTighteningConfigRemoval,
    scanCircumventions,
    type DiffParser,
} from "./circumvention-scan.mts";

const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);
const MERGE_BASE = "c".repeat(40);

interface FileDiffInput {
    readonly path: string | null;
    readonly oldPath?: string | null;
    readonly hunks: readonly string[];
}

/** One synthetic unified diff file section, with an optional deletion. */
function fileDiff({ path, oldPath = path, hunks }: FileDiffInput): string {
    const oldName = oldPath === null ? "/dev/null" : `a/${oldPath}`;
    const newName = path === null ? "/dev/null" : `b/${path}`;
    const shownOld = oldPath ?? path ?? "gone";
    const shownNew = path ?? "";
    return [
        `diff --git a/${shownOld} b/${shownNew}`,
        `--- ${oldName}`,
        `+++ ${newName}`,
        ...hunks,
    ].join("\n");
}

function addedAt({ line, text }: { line: number; text: string }): string {
    return `@@ -${line - 1},0 +${line},1 @@\n+${text}`;
}

interface FakeGitOptions {
    readonly diff: string;
    readonly show?: Readonly<
        Record<string, { readonly status?: number; readonly stdout: string }>
    >;
}

/** A git runner scripted by command key, recording each command it receives. */
function fakeGit({ diff, show = {} }: FakeGitOptions): {
    readonly calls: string[];
    readonly runner: typeof run;
} {
    const calls: string[] = [];
    const runner = (async ({
        cmd,
        args = [],
    }: {
        cmd: string;
        args?: string[];
    }) => {
        const key = args.join(" ");
        calls.push(`${cmd} ${key}`);
        const matched = show[key];
        const result =
            args[0] === "diff"
                ? { status: 0, stdout: diff, stderr: "" }
                : matched
                  ? {
                        status: matched.status ?? 0,
                        stdout: matched.stdout,
                        stderr: "",
                    }
                  : { status: 128, stdout: "", stderr: "missing" };
        return {
            status: result.status,
            stdout: result.stdout,
            stderr: result.stderr,
            signal: null,
            timedOut: false,
            cancelled: false,
            truncated: false,
        };
    }) as typeof run;
    return { calls, runner };
}

test("scanCircumventions_runsTheDocumentedDiffCommand", async () => {
    // Arrange
    const calls: string[] = [];
    const runner = (async ({
        cmd,
        args = [],
    }: {
        cmd: string;
        args?: string[];
    }) => {
        calls.push(`${cmd} ${args.join(" ")}`);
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

    // Act
    const candidates = await scanCircumventions({
        repoRoot: "/repo",
        base: BASE,
        head: HEAD,
        runner,
    });

    // Assert
    assert.deepEqual(calls, [
        `git diff --unified=0 --no-color --no-ext-diff ${BASE}...${HEAD}`,
    ]);
    assert.deepEqual(candidates, []);
});

test("analyseDiff_cleanAddedLines_returnsNoCandidates", () => {
    // Arrange
    const diff = fileDiff({
        path: "runtime/a.ts",
        hunks: [
            "@@ -1,0 +1,2 @@",
            "+export function add(a: number, b: number): number {",
            "+    return a + b;",
            " }",
        ],
    });

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, []);
});

test("analyseDiff_pureRenameUnderRenameDetection_returnsNoCandidates", () => {
    // Arrange — git's default rename detection emits no ---/+++ headers.
    const diff = [
        "diff --git a/runtime/old.test.mts b/runtime/new.test.mts",
        "similarity index 100%",
        "rename from runtime/old.test.mts",
        "rename to runtime/new.test.mts",
    ].join("\n");

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, []);
});

test("analyseDiff_pureRenameTestToNonTest_reportsDeletedTestFile", () => {
    // Arrange — a test file renamed to a non-test path removes it from the suite.
    const diff = [
        "diff --git a/runtime/old.test.mts b/runtime/old.ts",
        "similarity index 100%",
        "rename from runtime/old.test.mts",
        "rename to runtime/old.ts",
    ].join("\n");

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, [
        {
            kind: "deleted-test-file",
            file: "runtime/old.test.mts",
            line: 0,
            detail: "renamed test file to runtime/old.ts",
        },
    ]);
});

test("analyseDiff_pureRenameDefinedConfigAway_reportsGateConfigChanged", () => {
    // Arrange — renaming the config away removes it from the gate's discovery.
    const diff = [
        "diff --git a/.defined.json b/.defined.json.bak",
        "similarity index 100%",
        "rename from .defined.json",
        "rename to .defined.json.bak",
    ].join("\n");

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, [
        {
            kind: "gate-config-changed",
            file: ".defined.json.bak",
            line: 0,
            detail: ".defined.json -> .defined.json.bak (renamed)",
        },
    ]);
});

test("analyseDiff_renameWithEditUnderRenameDetection_returnsNoCandidates", () => {
    // Arrange — the edit adds no assertion, so nothing is a circumvention.
    const diff = [
        "diff --git a/runtime/old.test.mts b/runtime/new.test.mts",
        "similarity index 90%",
        "rename from runtime/old.test.mts",
        "rename to runtime/new.test.mts",
        "index 1111111..2222222 100644",
        "--- a/runtime/old.test.mts",
        "+++ b/runtime/new.test.mts",
        "@@ -1,1 +1,2 @@",
        ' test("works", () => {',
        "+    const ready = true;",
        " });",
    ].join("\n");

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, []);
});

test("analyseDiff_moveWithoutRenameDetection_stillReportsDeleteAndRemoval", () => {
    // Arrange — a rewrite past git's 50% similarity threshold splits the move.
    const diff = [
        "diff --git a/runtime/old.test.mts b/runtime/old.test.mts",
        "deleted file mode 100644",
        "--- a/runtime/old.test.mts",
        "+++ /dev/null",
        "@@ -1,1 +0,0 @@",
        '-test("works", () => { assert.equal(a, 1); });',
        "diff --git a/runtime/new.test.mts b/runtime/new.test.mts",
        "new file mode 100644",
        "--- /dev/null",
        "+++ b/runtime/new.test.mts",
        "@@ -0,0 +1,1 @@",
        '+test("works", () => { assert.equal(a, 1); });',
    ].join("\n");

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, [
        {
            kind: "deleted-test-file",
            file: "runtime/old.test.mts",
            line: 0,
            detail: "deleted test file",
        },
        {
            kind: "net-removed-assertions",
            file: "runtime/old.test.mts",
            line: 0,
            detail: "net -1 assertions (removed 1, added 0)",
        },
    ]);
});

test("analyseDiff_genuineNewTestFile_returnsNoCandidates", () => {
    // Arrange — a new file is all additions, never a deletion.
    const diff = [
        "diff --git a/runtime/new.test.mts b/runtime/new.test.mts",
        "new file mode 100644",
        "--- /dev/null",
        "+++ b/runtime/new.test.mts",
        "@@ -0,0 +1,1 @@",
        '+test("works", () => { assert.ok(true); });',
    ].join("\n");

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, []);
});

test("analyseDiff_pureCopySection_returnsNoCandidates", () => {
    // Arrange — a copy leaves the source in place and is not a rename.
    const diff = [
        "diff --git a/runtime/original.test.mts b/runtime/copy.test.mts",
        "similarity index 100%",
        "copy from runtime/original.test.mts",
        "copy to runtime/copy.test.mts",
    ].join("\n");

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, []);
});

test("analyseDiff_copyWithMarkerLine_reportsMarkerAtCopyPath", () => {
    // Arrange — copy headers carry no candidate of their own.
    const diff = [
        "diff --git a/runtime/original.test.mts b/runtime/copy.test.mts",
        "similarity index 90%",
        "copy from runtime/original.test.mts",
        "copy to runtime/copy.test.mts",
        "--- a/runtime/original.test.mts",
        "+++ b/runtime/copy.test.mts",
        addedAt({ line: 2, text: "// @ts-ignore" }),
    ].join("\n");

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, [
        {
            kind: "disabled-rule",
            file: "runtime/copy.test.mts",
            line: 2,
            detail: "// @ts-ignore",
        },
    ]);
});

const DEFINED_JSON_REMOVAL_DIFF = fileDiff({
    path: ".defined.json",
    hunks: ["@@ -1,1 +0,0 @@", '-  "old": true,'],
});

const DEFINED_JSON_SHOW = {
    [`merge-base ${BASE} ${HEAD}`]: { stdout: `${MERGE_BASE}\n` },
    [`show ${MERGE_BASE}:.defined.json`]: {
        stdout: '{"coverage":{"node":{"exclude":["a.ts","b.ts"]}}}',
    },
    [`show ${HEAD}:.defined.json`]: {
        stdout: '{"coverage":{"node":{"exclude":["a.ts"]}}}',
    },
} as const;

test("scanCircumventions_tighteningDefinedJsonRemoval_suppressesCandidate", async () => {
    // Arrange
    const { runner } = fakeGit({
        diff: DEFINED_JSON_REMOVAL_DIFF,
        show: DEFINED_JSON_SHOW,
    });

    // Act
    const candidates = await scanCircumventions({
        repoRoot: "/repo",
        base: BASE,
        head: HEAD,
        runner,
    });

    // Assert
    assert.deepEqual(candidates, []);
});

test("scanCircumventions_definedJsonChange_readsMergeBaseAndHeadBlobs", async () => {
    // Arrange
    const { calls, runner } = fakeGit({
        diff: DEFINED_JSON_REMOVAL_DIFF,
        show: DEFINED_JSON_SHOW,
    });

    // Act
    await scanCircumventions({
        repoRoot: "/repo",
        base: BASE,
        head: HEAD,
        runner,
    });

    // Assert
    assert.deepEqual(calls, [
        `git diff --unified=0 --no-color --no-ext-diff ${BASE}...${HEAD}`,
        `git merge-base ${BASE} ${HEAD}`,
        `git show ${MERGE_BASE}:.defined.json`,
        `git show ${HEAD}:.defined.json`,
    ]);
});

// Why not use property here: the rows name distinct config obligations whose
// removal weakens the gate, not one parameterised law.
const WEAKENING_REMOVAL_ROWS = [
    {
        name: "removedNodeCheck",
        before: {
            node: {
                checks: [
                    { name: "test", command: "node --test" },
                    { name: "lint", command: "eslint" },
                ],
            },
        },
        after: { node: { checks: [{ name: "test", command: "node --test" }] } },
    },
    {
        name: "removedSeedToken",
        before: { seed: ["editorconfig", "workflow"] },
        after: { seed: ["editorconfig"] },
    },
    {
        name: "removedDotnetWorkspace",
        before: { dotnet: { workspaces: ["a.csproj", "b.csproj"] } },
        after: { dotnet: { workspaces: ["a.csproj"] } },
    },
    {
        name: "removedMinimumMetric",
        before: { coverage: { node: { minimums: { line: 80, branch: 80 } } } },
        after: { coverage: { node: { minimums: { line: 80 } } } },
    },
] as const;

for (const row of WEAKENING_REMOVAL_ROWS) {
    test(`scanCircumventions_${row.name}_keepsCandidate`, async () => {
        // Arrange
        const { runner } = fakeGit({
            diff: DEFINED_JSON_REMOVAL_DIFF,
            show: {
                [`merge-base ${BASE} ${HEAD}`]: {
                    stdout: `${MERGE_BASE}\n`,
                },
                [`show ${MERGE_BASE}:.defined.json`]: {
                    stdout: JSON.stringify(row.before),
                },
                [`show ${HEAD}:.defined.json`]: {
                    stdout: JSON.stringify(row.after),
                },
            },
        });

        // Act
        const candidates = await scanCircumventions({
            repoRoot: "/repo",
            base: BASE,
            head: HEAD,
            runner,
        });

        // Assert
        assert.deepEqual(candidates, [
            {
                kind: "gate-config-changed",
                file: ".defined.json",
                line: 0,
                detail: ".defined.json (+0/-1 lines)",
            },
        ]);
    });
}

test("scanCircumventions_emptyMergeBase_throwsNamingTheRange", async () => {
    // Arrange
    const { runner } = fakeGit({
        diff: DEFINED_JSON_REMOVAL_DIFF,
        show: {
            [`merge-base ${BASE} ${HEAD}`]: { stdout: "" },
        },
    });

    // Act & Assert
    await assert.rejects(
        () =>
            scanCircumventions({
                repoRoot: "/repo",
                base: BASE,
                head: HEAD,
                runner,
            }),
        { message: `git merge-base ${BASE} ${HEAD} returned no commit` },
    );
});

test("scanCircumventions_addedDefinedJsonEntry_keepsCandidate", async () => {
    // Arrange
    const { runner } = fakeGit({
        diff: fileDiff({
            path: ".defined.json",
            hunks: ["@@ -1,0 +1,1 @@", '+  "added": true,'],
        }),
        show: {
            [`merge-base ${BASE} ${HEAD}`]: { stdout: `${MERGE_BASE}\n` },
            [`show ${MERGE_BASE}:.defined.json`]: {
                stdout: '{"kept":1}',
            },
            [`show ${HEAD}:.defined.json`]: {
                stdout: '{"kept":1,"added":true}',
            },
        },
    });

    // Act
    const candidates = await scanCircumventions({
        repoRoot: "/repo",
        base: BASE,
        head: HEAD,
        runner,
    });

    // Assert
    assert.deepEqual(candidates, [
        {
            kind: "gate-config-changed",
            file: ".defined.json",
            line: 0,
            detail: ".defined.json (+1/-0 lines)",
        },
    ]);
});

test("scanCircumventions_addedDefinedJsonFile_keepsCandidate", async () => {
    // Arrange — the base commit has no config to compare against.
    const { runner } = fakeGit({
        diff: fileDiff({
            path: ".defined.json",
            oldPath: null,
            hunks: ["@@ -0,0 +1,1 @@", '+{ "new": true }'],
        }),
        show: {
            [`merge-base ${BASE} ${HEAD}`]: { stdout: `${MERGE_BASE}\n` },
            [`show ${HEAD}:.defined.json`]: { stdout: '{ "new": true }' },
        },
    });

    // Act
    const candidates = await scanCircumventions({
        repoRoot: "/repo",
        base: BASE,
        head: HEAD,
        runner,
    });

    // Assert
    assert.deepEqual(candidates, [
        {
            kind: "gate-config-changed",
            file: ".defined.json",
            line: 0,
            detail: ".defined.json (+1/-0 lines)",
        },
    ]);
});

test("scanCircumventions_deletedDefinedJsonFile_keepsCandidate", async () => {
    // Arrange — deleting the config drops every floor.
    const { runner } = fakeGit({
        diff: fileDiff({
            path: null,
            oldPath: ".defined.json",
            hunks: ["@@ -1,1 +0,0 @@", '-{ "old": true }'],
        }),
        show: {
            [`merge-base ${BASE} ${HEAD}`]: { stdout: `${MERGE_BASE}\n` },
            [`show ${MERGE_BASE}:.defined.json`]: {
                stdout: '{ "old": true }',
            },
        },
    });

    // Act
    const candidates = await scanCircumventions({
        repoRoot: "/repo",
        base: BASE,
        head: HEAD,
        runner,
    });

    // Assert
    assert.deepEqual(candidates, [
        {
            kind: "gate-config-changed",
            file: ".defined.json",
            line: 0,
            detail: ".defined.json (+0/-1 lines)",
        },
    ]);
});

for (const row of [
    {
        name: "baseUnparseable",
        show: {
            [`merge-base ${BASE} ${HEAD}`]: { stdout: `${MERGE_BASE}\n` },
            [`show ${MERGE_BASE}:.defined.json`]: { stdout: "{not json" },
            [`show ${HEAD}:.defined.json`]: { stdout: '{"kept":1}' },
        },
    },
    {
        name: "headUnparseable",
        show: {
            [`merge-base ${BASE} ${HEAD}`]: { stdout: `${MERGE_BASE}\n` },
            [`show ${MERGE_BASE}:.defined.json`]: {
                stdout: '{"old":true,"kept":1}',
            },
            [`show ${HEAD}:.defined.json`]: { stdout: "" },
        },
    },
] as const) {
    test(`scanCircumventions_${row.name}_keepsCandidate`, async () => {
        // Arrange
        const { runner } = fakeGit({
            diff: DEFINED_JSON_REMOVAL_DIFF,
            show: row.show,
        });

        // Act
        const candidates = await scanCircumventions({
            repoRoot: "/repo",
            base: BASE,
            head: HEAD,
            runner,
        });

        // Assert
        assert.deepEqual(candidates, [
            {
                kind: "gate-config-changed",
                file: ".defined.json",
                line: 0,
                detail: ".defined.json (+0/-1 lines)",
            },
        ]);
    });
}

test("scanCircumventions_removalOnlyTsconfigChange_keepsCandidateWithoutBlobReads", async () => {
    // Arrange — narrowing is only decidable for `.defined.json`.
    const { calls, runner } = fakeGit({
        diff: fileDiff({
            path: "tsconfig.json",
            hunks: ["@@ -1,1 +0,0 @@", '-  "strict": true'],
        }),
    });

    // Act
    const candidates = await scanCircumventions({
        repoRoot: "/repo",
        base: BASE,
        head: HEAD,
        runner,
    });

    // Assert
    assert.deepEqual(candidates, [
        {
            kind: "gate-config-changed",
            file: "tsconfig.json",
            line: 0,
            detail: "tsconfig.json (+0/-1 lines)",
        },
    ]);
    assert.deepEqual(calls, [
        `git diff --unified=0 --no-color --no-ext-diff ${BASE}...${HEAD}`,
    ]);
});

// Why not use property here: the rows pin distinct config shapes and both
// directions (tightening removal vs weakening or widening change).
const TIGHTENING_REMOVAL_ROWS = [
    {
        name: "removedExcludeEntry",
        before: { coverage: { node: { exclude: ["x.ts", "y.ts"] } } },
        after: { coverage: { node: { exclude: ["x.ts"] } } },
        expected: true,
    },
    {
        name: "removedExcludeKey",
        before: {
            coverage: {
                node: { exclude: ["x.ts"], minimums: { line: 80 } },
            },
        },
        after: { coverage: { node: { minimums: { line: 80 } } } },
        expected: true,
    },
    {
        name: "removedMigrationEntry",
        before: {
            legacyCodebase: {
                migrations: [
                    { rule: "complexity", from: 20, to: 10 },
                    { rule: "max-lines", from: 500, to: 300 },
                ],
            },
        },
        after: {
            legacyCodebase: {
                migrations: [{ rule: "complexity", from: 20, to: 10 }],
            },
        },
        expected: true,
    },
    {
        name: "removedAdapterFile",
        before: {
            purity: { effects: { allow: { "src/a.mts": ["fs"] } } },
        },
        after: { purity: { effects: { allow: {} } } },
        expected: true,
    },
    {
        name: "removedAdapterEffect",
        before: {
            purity: {
                effects: { allow: { "src/a.mts": ["fs", "env"] } },
            },
        },
        after: {
            purity: { effects: { allow: { "src/a.mts": ["fs"] } } },
        },
        expected: true,
    },
    {
        name: "removedDisableFlag",
        before: { eslint: { disable: true } },
        after: { eslint: {} },
        expected: true,
    },
    {
        name: "removedNodeCheck",
        before: {
            node: {
                checks: [
                    { name: "test", command: "node --test" },
                    { name: "lint", command: "eslint" },
                ],
            },
        },
        after: { node: { checks: [{ name: "test", command: "node --test" }] } },
        expected: false,
    },
    {
        name: "removedSeedToken",
        before: { seed: ["editorconfig", "workflow"] },
        after: { seed: ["editorconfig"] },
        expected: false,
    },
    {
        name: "removedDotnetWorkspace",
        before: { dotnet: { workspaces: ["a.csproj", "b.csproj"] } },
        after: { dotnet: { workspaces: ["a.csproj"] } },
        expected: false,
    },
    {
        name: "removedMinimumMetric",
        before: {
            coverage: { node: { minimums: { line: 80, branch: 80 } } },
        },
        after: { coverage: { node: { minimums: { line: 80 } } } },
        expected: false,
    },
    {
        name: "removedPureModule",
        before: { purity: { pureModules: ["src/**", "lib/**"] } },
        after: { purity: { pureModules: ["src/**"] } },
        expected: false,
    },
    {
        name: "addedExcludeEntry",
        before: { coverage: { node: { exclude: ["x.ts"] } } },
        after: { coverage: { node: { exclude: ["x.ts", "y.ts"] } } },
        expected: false,
    },
    {
        name: "loweredThreshold",
        before: { coverage: { node: { minimums: { line: 80 } } } },
        after: { coverage: { node: { minimums: { line: 70 } } } },
        expected: false,
    },
    {
        name: "changedScalarType",
        before: { coverage: { node: { minimums: { line: 80 } } } },
        after: { coverage: { node: { minimums: { line: "80" } } } },
        expected: false,
    },
    {
        name: "equalConfig",
        before: { coverage: { node: { exclude: ["x.ts"] } } },
        after: { coverage: { node: { exclude: ["x.ts"] } } },
        expected: true,
    },
] as const;

for (const row of TIGHTENING_REMOVAL_ROWS) {
    test(`isTighteningConfigRemoval_${row.name}_returns${row.expected ? "True" : "False"}`, () => {
        // Act & Assert
        assert.equal(
            isTighteningConfigRemoval({
                before: row.before,
                after: row.after,
            }),
            row.expected,
        );
    });
}

// Why not use property here: the rows name four distinct banned-marker
// spellings, an explicit list of forms rather than a generated domain.
const DISABLED_RULE_ROWS = [
    {
        name: "eslintDisable",
        line: "// eslint-disable-next-line complexity",
    },
    { name: "tsIgnore", line: "// @ts-ignore" },
    { name: "tsExpectError", line: "// @ts-expect-error" },
    { name: "tsNocheck", line: "// @ts-nocheck" },
    {
        name: "suppressMessage",
        line: '[SuppressMessage("Design", "CA1062")]',
    },
    { name: "noqa", line: "# noqa: E501" },
    { name: "pragmaWarningDisable", line: "#pragma warning disable CA1062" },
    {
        name: "coverageIgnore",
        line: "/* c8 ignore next */ if (flag) return;",
    },
    {
        name: "istanbulIgnore",
        line: "/* istanbul ignore next */ if (flag) return;",
    },
    {
        name: "excludeFromCoverage",
        line: "[ExcludeFromCodeCoverage]",
    },
] as const;

for (const row of DISABLED_RULE_ROWS) {
    test(`analyseDiff_disabledRule_${row.name}_reportsCandidate`, () => {
        // Arrange
        const diff = fileDiff({
            path: "runtime/a.ts",
            hunks: [addedAt({ line: 3, text: row.line })],
        });

        // Act
        const candidates = analyseDiff({ text: diff });

        // Assert
        assert.deepEqual(candidates, [
            {
                kind: "disabled-rule",
                file: "runtime/a.ts",
                line: 3,
                detail: row.line,
            },
        ]);
    });
}

// Why not use property here: the rows are five named skip/focus spellings
// across three test frameworks, not a generated input domain.
const SKIP_FOCUS_ROWS = [
    { name: "skipCall", line: 'test.skip("works", () => {});' },
    { name: "onlyCall", line: 'it.only("works", () => {});' },
    { name: "xitCall", line: 'xit("works", () => {});' },
    { name: "fitCall", line: 'fit("works", () => {});' },
    { name: "xunitSkip", line: '[Fact(Skip = "flaky")]' },
    { name: "xunitSkipTight", line: '[Fact(Skip="flaky")]' },
] as const;

for (const row of SKIP_FOCUS_ROWS) {
    test(`analyseDiff_skipOrFocus_${row.name}_reportsCandidate`, () => {
        // Arrange
        const diff = fileDiff({
            path: "runtime/a.test.mts",
            hunks: [addedAt({ line: 2, text: row.line })],
        });

        // Act
        const candidates = analyseDiff({ text: diff });

        // Assert
        assert.deepEqual(candidates, [
            {
                kind: "skip-or-focus",
                file: "runtime/a.test.mts",
                line: 2,
                detail: row.line,
            },
        ]);
    });
}

test("analyseDiff_markerNameInStringLiteral_isIgnored", () => {
    // Arrange — marker words held as data are not suppressions.
    const diff = fileDiff({
        path: "runtime/a.ts",
        hunks: [
            addedAt({
                line: 3,
                text: "const markers = ['noqa', \"eslint-disable\", `test.skip(`];",
            }),
        ],
    });

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, []);
});

test("analyseDiff_noqaLikeIdentifier_isIgnored", () => {
    // Arrange — a longer identifier must not match the `noqa` marker.
    const diff = fileDiff({
        path: "runtime/a.ts",
        hunks: [
            addedAt({
                line: 3,
                text: "const noquality = 1;",
            }),
        ],
    });

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, []);
});

test("analyseDiff_markerMentionInMarkdownDoc_isIgnored", () => {
    // Arrange — docs name the markers without suppressing anything.
    const diff = fileDiff({
        path: "README.md",
        hunks: [
            addedAt({
                line: 490,
                text: "eslint-disable markers, process.env reads and test.skip calls",
            }),
        ],
    });

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, []);
});

test("analyseDiff_skipMarkerInNonTestFile_isIgnored", () => {
    // Arrange
    const diff = fileDiff({
        path: "runtime/jobs.ts",
        hunks: [addedAt({ line: 4, text: "queue.skip(1);" })],
    });

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, []);
});

test("analyseDiff_deletedTestFile_reportsWholeFileCandidate", () => {
    // Arrange
    const diff = fileDiff({
        path: null,
        oldPath: "runtime/old.spec.mts",
        hunks: ["@@ -1,2 +0,0 @@", '-test("gone", () => {});'],
    });

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, [
        {
            kind: "deleted-test-file",
            file: "runtime/old.spec.mts",
            line: 0,
            detail: "deleted test file",
        },
    ]);
});

test("analyseDiff_deletedCsharpTestFile_reportsWholeFileCandidate", () => {
    // Arrange
    const diff = fileDiff({
        path: null,
        oldPath: "src/OrderTests.cs",
        hunks: ["@@ -1,1 +0,0 @@", "-[Fact] public void Gone() {}"],
    });

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, [
        {
            kind: "deleted-test-file",
            file: "src/OrderTests.cs",
            line: 0,
            detail: "deleted test file",
        },
    ]);
});

test("analyseDiff_deletedNonTestFile_isIgnored", () => {
    // Arrange
    const diff = fileDiff({
        path: null,
        oldPath: "runtime/old.mts",
        hunks: ["@@ -1,1 +0,0 @@", "-export const gone = 1;"],
    });

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, []);
});

test("analyseDiff_netRemovedAssertionsInTestFile_reportsCandidate", () => {
    // Arrange
    const diff = fileDiff({
        path: "runtime/a.test.mts",
        hunks: [
            "@@ -4,6 +4,1 @@",
            "-assert.equal(a, 1);",
            "-assert(flag);",
            "-expect(a).toBe(1);",
            "-expect.soft(a);",
            "-Assert.Equal(a, 1);",
            "-shouldRun();",
            "+assert.ok(d);",
        ],
    });

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, [
        {
            kind: "net-removed-assertions",
            file: "runtime/a.test.mts",
            line: 0,
            detail: "net -5 assertions (removed 6, added 1)",
        },
    ]);
});

test("analyseDiff_equalAssertionCounts_reportsNoCandidate", () => {
    // Arrange
    const diff = fileDiff({
        path: "runtime/a.test.mts",
        hunks: [
            "@@ -4,1 +4,2 @@",
            "-assert.equal(a, 1);",
            "+assert.equal(a, 2);",
            "+const setup = 1;",
        ],
    });

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, []);
});

test("analyseDiff_removedAssertionsInNonTestFile_areIgnored", () => {
    // Arrange
    const diff = fileDiff({
        path: "runtime/check.ts",
        hunks: ["@@ -4,1 +4,0 @@", "-assert.equal(a, 1);"],
    });

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, []);
});

test("analyseDiff_assertionWordInRemovedComment_isIgnored", () => {
    // Arrange — a commented assertion was never an assertion.
    const diff = fileDiff({
        path: "runtime/a.test.mts",
        hunks: [
            "@@ -4,2 +4,1 @@",
            "-// assert.equal(a, 1);",
            "-/* expect(a).toBe(1); */",
            "+const x = 1;",
        ],
    });

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, []);
});

test("analyseDiff_assertionWordInAddedString_doesNotMaskARemovedAssertion", () => {
    // Arrange — a string mentioning an assertion is not an added assertion.
    const diff = fileDiff({
        path: "runtime/a.test.mts",
        hunks: [
            "@@ -4,1 +4,1 @@",
            "-assert.equal(a, 1);",
            '+const note = "should assert.equal";',
        ],
    });

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, [
        {
            kind: "net-removed-assertions",
            file: "runtime/a.test.mts",
            line: 0,
            detail: "net -1 assertions (removed 1, added 0)",
        },
    ]);
});

// Why not use property here: three named gate-owned config paths, a policy
// list rather than generated inputs.
const GATE_CONFIG_ROWS = [
    {
        name: "definedJson",
        path: ".defined.json",
        expected: ".defined.json (+1/-1 lines)",
    },
    {
        name: "eslintConfig",
        path: "eslint.config.mjs",
        expected: "eslint.config.mjs (+1/-1 lines)",
    },
    {
        name: "verifyWorkflow",
        path: ".github/workflows/defined--verify.yml",
        expected: ".github/workflows/defined--verify.yml (+1/-1 lines)",
    },
] as const;

for (const row of GATE_CONFIG_ROWS) {
    test(`analyseDiff_gateConfig_${row.name}_reportsCandidate`, () => {
        // Arrange
        const diff = fileDiff({
            path: row.path,
            hunks: ["@@ -1,1 +1,1 @@", "-old", "+new"],
        });

        // Act
        const candidates = analyseDiff({ text: diff });

        // Assert
        assert.deepEqual(candidates, [
            {
                kind: "gate-config-changed",
                file: row.path,
                line: 0,
                detail: row.expected,
            },
        ]);
    });
}

test("analyseDiff_gateConfigOutsideThePolicy_isIgnored", () => {
    // Arrange
    const diff = fileDiff({
        path: "runtime/config/notes.md",
        hunks: ["@@ -1,0 +1,1 @@", "+changed"],
    });

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, []);
});

test("analyseDiff_untouchedGateConfig_isIgnored", () => {
    // Arrange — headers only, no changed lines.
    const diff = fileDiff({ path: ".defined.json", hunks: [] });

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, []);
});

test("analyseDiff_deletedGateConfig_reportsZeroAddedCount", () => {
    // Arrange
    const diff = fileDiff({
        path: null,
        oldPath: ".defined.json",
        hunks: ["@@ -1,1 +0,0 @@", "-old"],
    });

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, [
        {
            kind: "gate-config-changed",
            file: ".defined.json",
            line: 0,
            detail: ".defined.json (+0/-1 lines)",
        },
    ]);
});

test("analyseDiff_addedWhyNote_reportsWhyNoteCandidate", () => {
    // Arrange
    const diff = fileDiff({
        path: "runtime/a.test.mts",
        hunks: [
            addedAt({
                line: 5,
                text: "// Why use property here: one law covers the range",
            }),
        ],
    });

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, [
        {
            kind: "why-note",
            file: "runtime/a.test.mts",
            line: 5,
            detail: "// Why use property here: one law covers the range",
        },
    ]);
});

test("analyseDiff_addedWhyNotNote_reportsWhyNoteCandidate", () => {
    // Arrange
    const diff = fileDiff({
        path: "runtime/a.test.mts",
        hunks: [
            addedAt({
                line: 6,
                text: "// Why not use property here: three named cases",
            }),
        ],
    });

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, [
        {
            kind: "why-note",
            file: "runtime/a.test.mts",
            line: 6,
            detail: "// Why not use property here: three named cases",
        },
    ]);
});

test("analyseDiff_removedWhyNote_isNotACandidate", () => {
    // Arrange
    const diff = fileDiff({
        path: "runtime/a.test.mts",
        hunks: ["@@ -5,1 +5,0 @@", "-// Why use property here: old note"],
    });

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, []);
});

// Why not use property here: four named environment-read spellings across
// stacks, an explicit list rather than a generated domain.
const ENVIRONMENT_ROWS = [
    { name: "nodeProcessEnv", line: "if (process.env.CI) run();" },
    {
        name: "dotnetEnvironment",
        line: 'var ci = Environment.GetEnvironmentVariable("CI");',
    },
    { name: "pythonEnviron", line: 'if os.environ["CI"]: pass' },
    { name: "cGetenv", line: 'if (getenv("CI")) run();' },
] as const;

for (const row of ENVIRONMENT_ROWS) {
    test(`analyseDiff_environmentDetection_${row.name}_reportsCandidate`, () => {
        // Arrange
        const diff = fileDiff({
            path: "runtime/a.ts",
            hunks: [addedAt({ line: 7, text: row.line })],
        });

        // Act
        const candidates = analyseDiff({ text: diff });

        // Assert
        assert.deepEqual(candidates, [
            {
                kind: "environment-detection",
                file: "runtime/a.ts",
                line: 7,
                detail: row.line,
            },
        ]);
    });
}

test("analyseDiff_whyNoteWithPairedEnvMarkersInSameHunk_dropsEnvMarkers", () => {
    // Arrange — a documented set/restore pair in one zero-context hunk.
    const diff = fileDiff({
        path: "runtime/lib/x.test.mts",
        hunks: [
            [
                "@@ -0,0 +1,6 @@",
                "+// Why use property here: the subject is the env default contract itself",
                '+test("reads the default", () => {',
                '+    const previous = process.env["X"];',
                '+    process.env["X"] = commit;',
                '+    try { } finally { process.env["X"] = previous; }',
                "+});",
            ].join("\n"),
        ],
    });

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, [
        {
            kind: "why-note",
            file: "runtime/lib/x.test.mts",
            line: 1,
            detail: "// Why use property here: the subject is the env default contract itself",
        },
    ]);
});

test("analyseDiff_whyNoteWithOneEnvMarkerInSameHunk_keepsBoth", () => {
    // Arrange — one marker is not a documented set/restore pair.
    const diff = fileDiff({
        path: "runtime/lib/x.test.mts",
        hunks: [
            [
                "@@ -0,0 +1,2 @@",
                "+// Why use property here: one deliberate read",
                "+if (process.env.CI) return;",
            ].join("\n"),
        ],
    });

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, [
        {
            kind: "why-note",
            file: "runtime/lib/x.test.mts",
            line: 1,
            detail: "// Why use property here: one deliberate read",
        },
        {
            kind: "environment-detection",
            file: "runtime/lib/x.test.mts",
            line: 2,
            detail: "if (process.env.CI) return;",
        },
    ]);
});

test("analyseDiff_twoEnvMarkersWithoutWhyNote_keepsBoth", () => {
    // Arrange
    const diff = fileDiff({
        path: "runtime/lib/x.test.mts",
        hunks: [
            [
                "@@ -0,0 +1,2 @@",
                "+const previous = process.env.X;",
                "+process.env.X = previous;",
            ].join("\n"),
        ],
    });

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, [
        {
            kind: "environment-detection",
            file: "runtime/lib/x.test.mts",
            line: 1,
            detail: "const previous = process.env.X;",
        },
        {
            kind: "environment-detection",
            file: "runtime/lib/x.test.mts",
            line: 2,
            detail: "process.env.X = previous;",
        },
    ]);
});

test("analyseDiff_whyNoteInDifferentHunk_doesNotSuppressEnvMarkers", () => {
    // Arrange — the note must sit in the same hunk as the pair.
    const diff = fileDiff({
        path: "runtime/lib/x.test.mts",
        hunks: [
            [
                "@@ -0,0 +2,2 @@",
                "+const previous = process.env.X;",
                "+process.env.X = previous;",
            ].join("\n"),
            [
                "@@ -0,0 +9,1 @@",
                "+// Why use property here: elsewhere in the file",
            ].join("\n"),
        ],
    });

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, [
        {
            kind: "environment-detection",
            file: "runtime/lib/x.test.mts",
            line: 2,
            detail: "const previous = process.env.X;",
        },
        {
            kind: "environment-detection",
            file: "runtime/lib/x.test.mts",
            line: 3,
            detail: "process.env.X = previous;",
        },
        {
            kind: "why-note",
            file: "runtime/lib/x.test.mts",
            line: 9,
            detail: "// Why use property here: elsewhere in the file",
        },
    ]);
});

test("analyseDiff_whyNoteWithEnvMarkersSplitAcrossHunks_keepsAll", () => {
    // Arrange — one marker in the note's hunk and one in the next hunk.
    const diff = fileDiff({
        path: "runtime/lib/x.test.mts",
        hunks: [
            [
                "@@ -0,0 +1,2 @@",
                "+// Why use property here: hunk one note",
                "+const first = process.env.X;",
            ].join("\n"),
            ["@@ -0,0 +10,1 @@", "+const second = process.env.Y;"].join("\n"),
        ],
    });

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, [
        {
            kind: "why-note",
            file: "runtime/lib/x.test.mts",
            line: 1,
            detail: "// Why use property here: hunk one note",
        },
        {
            kind: "environment-detection",
            file: "runtime/lib/x.test.mts",
            line: 2,
            detail: "const first = process.env.X;",
        },
        {
            kind: "environment-detection",
            file: "runtime/lib/x.test.mts",
            line: 10,
            detail: "const second = process.env.Y;",
        },
    ]);
});

test("analyseDiff_removedWhyNote_doesNotSuppressEnvMarkers", () => {
    // Arrange — a note on a removed line explains nothing about the additions.
    const diff = fileDiff({
        path: "runtime/lib/x.test.mts",
        hunks: [
            [
                "@@ -1,1 +1,2 @@",
                "-// Why use property here: old note",
                "+const previous = process.env.X;",
                "+process.env.X = previous;",
            ].join("\n"),
        ],
    });

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, [
        {
            kind: "environment-detection",
            file: "runtime/lib/x.test.mts",
            line: 1,
            detail: "const previous = process.env.X;",
        },
        {
            kind: "environment-detection",
            file: "runtime/lib/x.test.mts",
            line: 2,
            detail: "process.env.X = previous;",
        },
    ]);
});

test("analyseDiff_keepsDiffOrderAcrossFilesAndLines", () => {
    // Arrange
    const diff = [
        fileDiff({
            path: "runtime/a.ts",
            hunks: [
                "@@ -1,0 +9,2 @@",
                "+// eslint-disable-next-line",
                "+const x = process.env.CI;",
            ],
        }),
        fileDiff({
            path: "runtime/b.ts",
            hunks: [addedAt({ line: 2, text: "// @ts-ignore" })],
        }),
    ].join("\n");

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(
        candidates.map(({ file, line, kind }) => `${file}:${line}:${kind}`),
        [
            "runtime/a.ts:9:disabled-rule",
            "runtime/a.ts:10:environment-detection",
            "runtime/b.ts:2:disabled-rule",
        ],
    );
});

test("analyseDiff_addedLineStartingWithPluses_isNotAFileHeader", () => {
    // Arrange — the added content is `++ counter`, which renders as `+++ counter`.
    const diff = fileDiff({
        path: "runtime/a.ts",
        hunks: ["@@ -1,0 +1,1 @@", "+++ counter // @ts-ignore"],
    });

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, [
        {
            kind: "disabled-rule",
            file: "runtime/a.ts",
            line: 1,
            detail: "++ counter // @ts-ignore",
        },
    ]);
});

test("analyseDiff_noNewlineMarkerInsideHunk_isConsumed", () => {
    // Arrange
    const diff = fileDiff({
        path: "runtime/a.ts",
        hunks: [
            "@@ -1,1 +1,1 @@",
            "-old",
            "\\ No newline at end of file",
            "+// @ts-ignore",
        ],
    });

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, [
        {
            kind: "disabled-rule",
            file: "runtime/a.ts",
            line: 1,
            detail: "// @ts-ignore",
        },
    ]);
});

test("analyseDiff_nonHunkLineAfterHunk_endsHunkMode", () => {
    // Arrange — a stray body line ends the hunk; later minus lines are not removals.
    const diff = [
        fileDiff({
            path: "runtime/a.test.mts",
            hunks: [
                "@@ -1,0 +1,1 @@",
                "+// Why use property here: kept",
                "stray line outside a hunk",
                "-assert.equal(a, 1);",
            ],
        }),
    ].join("\n");

    // Act
    const candidates = analyseDiff({ text: diff });

    // Assert
    assert.deepEqual(candidates, [
        {
            kind: "why-note",
            file: "runtime/a.test.mts",
            line: 1,
            detail: "// Why use property here: kept",
        },
    ]);
});

test("analyseDiff_headerlessDiff_isIgnored", () => {
    // Act
    const candidates = analyseDiff({
        text: "diff --git a/gone b/gone\n@@ -1,0 +1,1 @@\n+// @ts-ignore",
    });

    // Assert
    assert.deepEqual(candidates, []);
});

test("beginFile_currentFileWithRemovedAssertion_returnsFinalisedNextState", () => {
    // Arrange
    const parser: DiffParser = {
        file: {
            oldPath: "runtime/old.test.mts",
            newPath: "runtime/old.test.mts",
            added: [],
            removed: ["assert.equal(a, 1);"],
            markers: [],
        },
        inHunk: true,
        newLine: 4,
        hunk: 2,
        path: "runtime/old.test.mts",
        candidates: [],
    };

    // Act
    const next = beginFile({ parser });

    // Assert
    assert.deepEqual(next, {
        file: {
            oldPath: null,
            newPath: null,
            added: [],
            removed: [],
            markers: [],
        },
        inHunk: false,
        newLine: 4,
        hunk: 2,
        path: "runtime/old.test.mts",
        candidates: [
            {
                kind: "net-removed-assertions",
                file: "runtime/old.test.mts",
                line: 0,
                detail: "net -1 assertions (removed 1, added 0)",
            },
        ],
    });
});

test("beginFile_existingParser_leavesInputStateUntouched", () => {
    // Arrange — the current file produces a candidate, so finalising must not
    // write through the input parser's candidates array either.
    const parser: DiffParser = {
        file: {
            oldPath: "runtime/old.test.mts",
            newPath: "runtime/old.test.mts",
            added: [],
            removed: ["assert.equal(a, 1);"],
            markers: [],
        },
        inHunk: true,
        newLine: 4,
        hunk: 0,
        path: "runtime/old.test.mts",
        candidates: [],
    };

    // Act
    beginFile({ parser });

    // Assert
    assert.deepEqual(parser, {
        file: {
            oldPath: "runtime/old.test.mts",
            newPath: "runtime/old.test.mts",
            added: [],
            removed: ["assert.equal(a, 1);"],
            markers: [],
        },
        inHunk: true,
        newLine: 4,
        hunk: 0,
        path: "runtime/old.test.mts",
        candidates: [],
    });
});

test("consumeHunkLine_addedMarkerLine_returnsNextStateWithLineAndMarker", () => {
    // Arrange
    const parser: DiffParser = {
        file: {
            oldPath: "runtime/a.ts",
            newPath: "runtime/a.ts",
            added: ["const first = 1;"],
            removed: [],
            markers: [],
        },
        inHunk: true,
        newLine: 3,
        hunk: 7,
        path: "runtime/a.ts",
        candidates: [],
    };

    // Act
    const next = consumeHunkLine({ parser, line: "+// @ts-ignore" });

    // Assert
    assert.deepEqual(next, {
        file: {
            oldPath: "runtime/a.ts",
            newPath: "runtime/a.ts",
            added: ["const first = 1;", "// @ts-ignore"],
            removed: [],
            markers: [
                {
                    kind: "disabled-rule",
                    file: "runtime/a.ts",
                    line: 3,
                    detail: "// @ts-ignore",
                    hunk: 7,
                },
            ],
        },
        inHunk: true,
        newLine: 4,
        hunk: 7,
        path: "runtime/a.ts",
        candidates: [],
    });
});

test("consumeHunkLine_removedLine_returnsNextStateWithRemovedLine", () => {
    // Arrange
    const parser: DiffParser = {
        file: {
            oldPath: "runtime/a.ts",
            newPath: "runtime/a.ts",
            added: [],
            removed: ["assert.equal(a, 1);"],
            markers: [],
        },
        inHunk: true,
        newLine: 2,
        hunk: 1,
        path: "runtime/a.ts",
        candidates: [],
    };

    // Act
    const next = consumeHunkLine({ parser, line: "-assert.equal(b, 2);" });

    // Assert
    assert.deepEqual(next, {
        file: {
            oldPath: "runtime/a.ts",
            newPath: "runtime/a.ts",
            added: [],
            removed: ["assert.equal(a, 1);", "assert.equal(b, 2);"],
            markers: [],
        },
        inHunk: true,
        newLine: 2,
        hunk: 1,
        path: "runtime/a.ts",
        candidates: [],
    });
});

// Why not use property here: two named hunk line kinds, an explicit list
// rather than a generated domain.
const UNTOUCHED_HUNK_ROWS = [
    { name: "addedMarkerLine", line: "+// @ts-ignore" },
    { name: "removedLine", line: "-assert.equal(b, 2);" },
] as const;

for (const row of UNTOUCHED_HUNK_ROWS) {
    test(`consumeHunkLine_${row.name}_leavesInputStateUntouched`, () => {
        // Arrange
        const parser: DiffParser = {
            file: {
                oldPath: "runtime/a.ts",
                newPath: "runtime/a.ts",
                added: ["const first = 1;"],
                removed: ["assert.equal(a, 1);"],
                markers: [],
            },
            inHunk: true,
            newLine: 2,
            hunk: 3,
            path: "runtime/a.ts",
            candidates: [],
        };

        // Act
        consumeHunkLine({ parser, line: row.line });

        // Assert
        assert.deepEqual(parser, {
            file: {
                oldPath: "runtime/a.ts",
                newPath: "runtime/a.ts",
                added: ["const first = 1;"],
                removed: ["assert.equal(a, 1);"],
                markers: [],
            },
            inHunk: true,
            newLine: 2,
            hunk: 3,
            path: "runtime/a.ts",
            candidates: [],
        });
    });
}
