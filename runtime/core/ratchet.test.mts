// Tests for core/ratchet.mts: the strictest-merge of base and working config.
// Run: node --test runtime/core/ratchet.test.mts
//
// The ratchet is what stops a branch weakening the gate: tightening applies
// immediately, a weakening is ignored until it is on the base. These tests pin
// the Phase 0.5 effective-config table, setting by setting.

import assert from "node:assert/strict";
import { test } from "node:test";

import type {
    CoverageConfig,
    DefinedConfig,
    EslintConfig,
    LegacyMigration,
    NodeCheck,
    NodeFormatter,
    PurityBoundaryRule,
    PurityEffect,
} from "../lib/config.mts";
import {
    cappedLineFileMinimums,
    configValuesEqual,
    defaultFileMinimums,
    ignoredRatchetConfig,
    mergeAllow,
    ratchetConfig,
} from "./ratchet.mts";

function config(overrides: Partial<DefinedConfig> = {}): DefinedConfig {
    return { version: "", ...overrides };
}

function nodeCoverage(entry: Partial<CoverageConfig> = {}): CoverageConfig {
    return { command: "node --test", ...entry };
}

/** A repo whose only coverage entry is the node one. */
function coverageRepo(entry: Partial<CoverageConfig>): DefinedConfig {
    return config({ coverage: { node: nodeCoverage(entry) } });
}

function prague(overrides: Partial<EslintConfig> = {}): EslintConfig {
    return { ...overrides };
}

function migration(overrides: Partial<LegacyMigration> = {}): LegacyMigration {
    return {
        rule: "coverage.fileMinimums.line",
        from: 80,
        to: 95,
        owner: "mark",
        ticket: "#123",
        due: "2026-12-31",
        ...overrides,
    };
}

// Why not use property here: formatter selection is a fixed two-value merge table, not a law.
const FORMATTER_RATCHET_CASES: readonly {
    readonly name: string;
    readonly base?: NodeFormatter;
    readonly working?: NodeFormatter;
    readonly expected?: NodeFormatter;
}[] = [
    {
        name: "applies prettier to oxfmt",
        base: "prettier",
        working: "oxfmt",
        expected: "oxfmt",
    },
    {
        name: "clears the base oxfmt when the working tree omits it",
        base: "oxfmt",
        working: undefined,
        expected: undefined,
    },
    {
        name: "applies oxfmt to prettier",
        base: "oxfmt",
        working: "prettier",
        expected: "prettier",
    },
    {
        name: "applies oxfmt when the base omits it",
        working: "oxfmt",
        expected: "oxfmt",
    },
];

for (const row of FORMATTER_RATCHET_CASES) {
    test(`ratchetConfig ${row.name}`, () => {
        // Arrange
        const base = config(row.base === undefined ? {} : { formatter: row.base });
        const working = config(row.working === undefined ? {} : { formatter: row.working });

        // Act
        const effective = ratchetConfig({ base, working });

        // Assert
        assert.equal(effective.formatter, row.expected);
    });
}

// Why not use property here: the structural-equality law lives in
// ratchet.property.test.mts; these rows keep the fixed boundaries readable.
const CONFIG_VALUES_EQUAL_CASES: readonly {
    readonly name: string;
    readonly left: unknown;
    readonly right: unknown;
    readonly expected: boolean;
}[] = [
    { name: "SamePrimitive", left: 1, right: 1, expected: true },
    { name: "NaNValues", left: NaN, right: NaN, expected: true },
    {
        name: "NegativeZeroValues",
        left: -0,
        right: -0,
        expected: true,
    },
    {
        name: "ZeroVersusNegativeZero",
        left: 0,
        right: -0,
        expected: false,
    },
    {
        name: "NegativeZeroVersusZero",
        left: -0,
        right: 0,
        expected: false,
    },
    { name: "DifferentPrimitives", left: "a", right: "b", expected: false },
    {
        name: "ObjectVersusPrimitive",
        left: { a: 1 },
        right: 2,
        expected: false,
    },
    {
        name: "PrimitiveVersusObject",
        left: 2,
        right: { a: 1 },
        expected: false,
    },
    { name: "NullVersusObject", left: null, right: {}, expected: false },
    { name: "ObjectVersusNull", left: {}, right: null, expected: false },
    { name: "EqualArrays", left: [1, 2], right: [1, 2], expected: true },
    {
        name: "DifferentArrayLengths",
        left: [1],
        right: [1, 2],
        expected: false,
    },
    {
        name: "DifferentArrayElements",
        left: [1, 2],
        right: [1, 3],
        expected: false,
    },
    {
        name: "ArrayVersusObject",
        left: [1],
        right: { 0: 1 },
        expected: false,
    },
    {
        name: "ObjectVersusArray",
        left: { 0: 1 },
        right: [1],
        expected: false,
    },
    {
        name: "SameRecordDifferentKeyOrder",
        left: { a: 1, b: 2 },
        right: { b: 2, a: 1 },
        expected: true,
    },
    {
        name: "DifferentRecordKeyCounts",
        left: { a: 1 },
        right: { a: 1, b: 2 },
        expected: false,
    },
    {
        name: "DifferentRecordKeys",
        left: { a: 1 },
        right: { b: 1 },
        expected: false,
    },
    {
        name: "DifferentNestedRecordValue",
        left: { a: { b: 1 } },
        right: { a: { b: 2 } },
        expected: false,
    },
];

for (const row of CONFIG_VALUES_EQUAL_CASES) {
    test(`configValuesEqual_${row.name}_returnsExpectedVerdict`, () => {
        // Act & Assert
        assert.equal(configValuesEqual(row.left, row.right), row.expected);
    });
}

test("ratchetConfig keeps the base coverage minimum when the branch lowers it", () => {
    // Arrange
    const base = coverageRepo({
        minimums: { line: 90 },
        fileMinimums: { line: 90 },
    });
    const working = coverageRepo({
        minimums: { line: 60 },
        fileMinimums: { line: 60 },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.coverage?.node?.minimums, { line: 90 });
    assert.deepEqual(effective.coverage?.node?.fileMinimums, { line: 90 });
});

test("ratchetConfig applies a coverage tightening from the branch", () => {
    // Arrange
    const base = coverageRepo({
        minimums: { line: 90 },
        fileMinimums: { line: 90 },
    });
    const working = coverageRepo({
        minimums: { line: 95 },
        fileMinimums: { line: 95 },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.coverage?.node?.minimums, { line: 95 });
    assert.deepEqual(effective.coverage?.node?.fileMinimums, { line: 95 });
});

test("ratchetConfig treats an absent minimum as the house line floor", () => {
    // Arrange
    const base = coverageRepo({});
    const working = coverageRepo({ minimums: { line: 60 } });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.coverage?.node?.minimums, { line: 80 });
});

test("ratchetConfig takes the stricter metric from each side", () => {
    // Arrange
    const base = coverageRepo({ minimums: { line: 60, branch: 95 } });
    const working = coverageRepo({ minimums: { line: 90, branch: 50 } });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.coverage?.node?.minimums, {
        line: 90,
        branch: 95,
    });
});

test("ratchetConfig keeps a coverage entry the branch removes", () => {
    // Arrange
    const base = coverageRepo({ minimums: { line: 90 } });
    const working = config({});

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.coverage?.node?.minimums, { line: 90 });
});

test("ratchetConfig adds a coverage entry the branch introduces", () => {
    // Arrange
    const base = config({});
    const working = config({
        coverage: {
            dotnet: { command: "dotnet test", minimums: { line: 70 } },
        },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.coverage?.dotnet?.minimums, { line: 70 });
});

test("ratchetConfig keeps the base coverage command when neither side declares a population", () => {
    // Arrange — with no declared `source`, the command itself defines the
    // population, so a branch change could hide files: the base governs.
    const base = coverageRepo({ command: "coverage-full" });
    const working = coverageRepo({ command: "coverage-subset" });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.equal(effective.coverage?.node?.command, "coverage-full");
});

test("ratchetConfig lets the working coverage command govern when the base declares a population", () => {
    // Arrange — the base `source` is the anti-weakening guarantee, so the
    // branch may widen its command (new selectors) without weakening it.
    const base = coverageRepo({
        command: "coverage-full",
        source: ["src/**/*.mts"],
    });
    const working = coverageRepo({
        command: "coverage-with-new-tests",
        source: ["src/**/*.mts"],
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.equal(effective.coverage?.node?.command, "coverage-with-new-tests");
});

test("ratchetConfig keeps the base population and satisfies wiring when the command changes", () => {
    // Arrange — the command may follow the branch, but the declared
    // population, its root, the exclusions and the check it satisfies do not.
    const base = coverageRepo({
        command: "coverage-full",
        source: ["src/**/*.mts"],
        exclude: ["src/generated/**"],
        root: "packages/app",
        satisfies: { package: "", check: "tests" },
    });
    const working = coverageRepo({
        command: "coverage-narrow",
        source: ["src/**/*.mts"],
        exclude: ["src/generated/**", "src/other/**"],
        root: "packages/other",
        satisfies: { package: "", check: "other" },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.coverage?.node?.source, ["src/**/*.mts"]);
    assert.deepEqual(effective.coverage?.node?.exclude, ["src/generated/**"]);
    assert.equal(effective.coverage?.node?.root, "packages/app");
    assert.deepEqual(effective.coverage?.node?.satisfies, {
        package: "",
        check: "tests",
    });
});

test("ratchetConfig keeps a base source population the branch omits", () => {
    // Arrange — dropping `source` must not buy the branch command freedom it
    // did not have: the population survives, so a hidden file still fails.
    const base = coverageRepo({
        command: "coverage-full",
        source: ["src/**/*.mts"],
    });
    const working = coverageRepo({ command: "coverage-narrow" });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.coverage?.node?.source, ["src/**/*.mts"]);
    assert.equal(effective.coverage?.node?.command, "coverage-narrow");
});

test("ratchetConfig keeps the base satisfies wiring when the branch changes it", () => {
    // Arrange
    const base = coverageRepo({
        satisfies: { package: "", check: "tests" },
    });
    const working = coverageRepo({
        satisfies: { package: "", check: "other" },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.coverage?.node?.satisfies, {
        package: "",
        check: "tests",
    });
});

test("ratchetConfig applies a declared line below the house default", () => {
    // Arrange
    const base = coverageRepo({ minimums: { line: 97 } });
    const working = coverageRepo({
        minimums: { line: 97 },
        fileMinimums: { line: 85 },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert — a declaration is the repo's floor, not a weakening of a
    // previous one, so the reviewed lower floor applies.
    assert.deepEqual(effective.coverage?.node?.fileMinimums, { line: 85 });
});

test("ratchetConfig keeps a reviewed file floor declared on both sides", () => {
    // Arrange — an override committed on the base stays the effective floor.
    const base = coverageRepo({
        minimums: { line: 90 },
        fileMinimums: { line: 90, branch: 85 },
    });
    const working = coverageRepo({
        minimums: { line: 90 },
        fileMinimums: { line: 90, branch: 85 },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.coverage?.node?.fileMinimums, {
        line: 90,
        branch: 85,
    });
});

test("ratchetConfig keeps a declared file floor the branch removes", () => {
    // Arrange — the branch removes the base's fileMinimums entirely.
    const base = coverageRepo({
        minimums: { line: 90 },
        fileMinimums: { line: 90, branch: 85 },
    });
    const working = coverageRepo({ minimums: { line: 90 } });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert — removing the declaration cannot lower or raise the base floor.
    assert.deepEqual(effective.coverage?.node?.fileMinimums, {
        line: 90,
        branch: 85,
    });
});

test("ratchetConfig keeps only the file metric the branch declares", () => {
    // Arrange — the line metric stays undeclared rather than materialising the
    // house 100 as if it were a floor the config states.
    const base = coverageRepo({ minimums: { line: 90 } });
    const working = coverageRepo({
        minimums: { line: 90 },
        fileMinimums: { branch: 70 },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.coverage?.node?.fileMinimums, { branch: 70 });
});

test("ratchetConfig applies a declared adapter floor below the default", () => {
    // Arrange — the base declares none; the branch lowers adapters to 80.
    const base = coverageRepo({ minimums: { line: 90 } });
    const working = coverageRepo({
        minimums: { line: 90 },
        adapterMinimums: { line: 80, branch: 80 },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.coverage?.node?.adapterMinimums, {
        line: 80,
        branch: 80,
    });
});

test("ratchetConfig raises an adapter floor the branch tightens", () => {
    // Arrange
    const base = coverageRepo({
        minimums: { line: 90 },
        adapterMinimums: { line: 80, branch: 80 },
    });
    const working = coverageRepo({
        minimums: { line: 90 },
        adapterMinimums: { line: 80, branch: 90 },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.coverage?.node?.adapterMinimums, {
        line: 80,
        branch: 90,
    });
});

test("ratchetConfig keeps a base adapter floor the branch removes", () => {
    // Arrange
    const base = coverageRepo({
        minimums: { line: 90 },
        adapterMinimums: { line: 85 },
    });
    const working = coverageRepo({ minimums: { line: 90 } });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.coverage?.node?.adapterMinimums, { line: 85 });
});

test("ratchetConfig leaves adapter minimums absent when neither declares them", () => {
    // Arrange
    const base = coverageRepo({ minimums: { line: 90 } });
    const working = coverageRepo({ minimums: { line: 90 } });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.equal(effective.coverage?.node?.adapterMinimums, undefined);
});

test("ratchetConfig sums maximums per declared aggregate metric", () => {
    // Arrange
    const base = coverageRepo({ minimums: { line: 90 } });
    const working = coverageRepo({ minimums: { line: 90 } });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.coverage?.node?.minimums, { line: 90 });
});

test("ratchetConfig ignores a raised complexity ceiling", () => {
    // Arrange
    const base = config({ eslint: prague({ complexityMax: 10 }) });
    const working = config({ eslint: prague({ complexityMax: 20 }) });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.equal(effective.eslint?.complexityMax, 10);
});

test("ratchetConfig applies a lowered complexity ceiling", () => {
    // Arrange
    const base = config({ eslint: prague({ complexityMax: 10 }) });
    const working = config({ eslint: prague({ complexityMax: 8 }) });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.equal(effective.eslint?.complexityMax, 8);
});

test("ratchetConfig treats an absent complexity ceiling as the house maximum", () => {
    // Arrange
    const base = config({ eslint: prague({ requireJsdoc: true }) });
    const working = config({ eslint: prague({ complexityMax: 20 }) });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.equal(effective.eslint?.complexityMax, 10);
});

test("ratchetConfig treats an absent working complexity ceiling as the house maximum", () => {
    // Arrange
    const base = config({ eslint: prague({ complexityMax: 20 }) });
    const working = config({ eslint: prague({ requireJsdoc: true }) });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.equal(effective.eslint?.complexityMax, 10);
});

test("ratchetConfig keeps a complexity rule one side drops", () => {
    // Arrange
    const base = config({ eslint: prague({ complexityMax: 10 }) });
    const working = config({
        eslint: prague({ complexityMax: false }),
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.equal(effective.eslint?.complexityMax, 10);
});

test("ratchetConfig drops a complexity rule only when both sides drop it", () => {
    // Arrange
    const base = config({ eslint: prague({ complexityMax: false }) });
    const working = config({
        eslint: prague({ complexityMax: false }),
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.equal(effective.eslint?.complexityMax, false);
});

test("ratchetConfig ignores a raised cognitive ceiling", () => {
    // Arrange
    const base = config({
        eslint: prague({ cognitiveComplexityMax: 10 }),
    });
    const working = config({
        eslint: prague({ cognitiveComplexityMax: 25 }),
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.equal(effective.eslint?.cognitiveComplexityMax, 10);
});

for (const key of ["requireJsdoc", "recommended"] as const) {
    test(`ratchetConfig keeps eslint.${key} on when the branch drops it alone`, () => {
        // Arrange
        const base = config({ eslint: prague({}) });
        const working = config({ eslint: prague({ [key]: false }) });

        // Act
        const effective = ratchetConfig({ base, working });

        // Assert
        assert.equal(effective.eslint?.[key], undefined);
    });

    test(`ratchetConfig drops eslint.${key} only when both sides drop it`, () => {
        // Arrange
        const base = config({ eslint: prague({ [key]: false }) });
        const working = config({ eslint: prague({ [key]: false }) });

        // Act
        const effective = ratchetConfig({ base, working });

        // Assert
        assert.equal(effective.eslint?.[key], false);
    });
}

for (const section of ["eslint", "dotnet", "typecheck"] as const) {
    test(`ratchetConfig ignores a branch that disables ${section}`, () => {
        // Arrange
        const base = config({});
        const working = config({ [section]: { disable: true } });

        // Act
        const effective = ratchetConfig({ base, working });

        // Assert
        assert.equal(effective[section]?.disable, undefined);
    });

    test(`ratchetConfig keeps ${section} disabled only when both sides disable it`, () => {
        // Arrange
        const base = config({ [section]: { disable: true } });
        const working = config({ [section]: { disable: true } });

        // Act
        const effective = ratchetConfig({ base, working });

        // Assert
        assert.equal(effective[section]?.disable, true);
    });

    test(`ratchetConfig re-enables ${section} when the branch removes its disable`, () => {
        // Arrange
        const base = config({ [section]: { disable: true } });
        const working = config({});

        // Act
        const effective = ratchetConfig({ base, working });

        // Assert
        assert.equal(effective[section]?.disable, undefined);
    });
}

test("ratchetConfig unions the content scope", () => {
    // Arrange
    const base = config({ scope: { include: ["src/**"] } });
    const working = config({ scope: { include: ["tests/**"] } });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.scope?.include, ["src/**", "tests/**"]);
});

test("ratchetConfig treats an absent content scope as the whole repository", () => {
    // Arrange
    const base = config({});
    const working = config({ scope: { include: ["src/**"] } });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.equal(effective.scope, undefined);
});

test("ratchetConfig unions pure modules", () => {
    // Arrange
    const base = config({ purity: { pureModules: ["src/a.ts"] } });
    const working = config({ purity: { pureModules: ["src/b.ts"] } });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.purity?.pureModules, ["src/a.ts", "src/b.ts"]);
});

test("ratchetConfig drops a base pureModules selector whose file moved", () => {
    // Arrange — the branch moved the file and widened the selector.
    const base = config({
        purity: { pureModules: ["runtime/lib/severities.mts"] },
    });
    const working = config({
        purity: { pureModules: ["runtime/core/**"] },
    });

    // Act
    const effective = ratchetConfig({
        base,
        working,
        workingFiles: ["runtime/core/severities.mts"],
    });

    // Assert
    assert.deepEqual(effective.purity?.pureModules, ["runtime/core/**"]);
});

test("ratchetConfig keeps a base pureModules selector still matching a working file", () => {
    // Arrange
    const base = config({ purity: { pureModules: ["lib/**"] } });
    const working = config({ purity: { pureModules: ["core/**"] } });

    // Act
    const effective = ratchetConfig({
        base,
        working,
        workingFiles: ["lib/a.mts", "core/b.mts"],
    });

    // Assert
    assert.deepEqual(effective.purity?.pureModules, ["lib/**", "core/**"]);
});

test("ratchetConfig drops a base pureModules selector matching only tests or non-JS files", () => {
    // Arrange — the base glob now matches only an excluded test and a markdown file.
    const base = config({ purity: { pureModules: ["src/**"] } });
    const working = config({});

    // Act
    const effective = ratchetConfig({
        base,
        working,
        workingFiles: ["src/a.test.mts", "README.md"],
    });

    // Assert
    assert.equal(effective.purity?.pureModules, undefined);
});

test("ratchetConfig keeps a stale working pureModules selector for the purity step to reject", () => {
    // Arrange
    const base = config({ purity: { pureModules: ["src/a.ts"] } });
    const working = config({ purity: { pureModules: ["src/missing.ts"] } });

    // Act
    const effective = ratchetConfig({
        base,
        working,
        workingFiles: ["src/a.ts"],
    });

    // Assert
    assert.deepEqual(effective.purity?.pureModules, ["src/a.ts", "src/missing.ts"]);
});

test("ratchetConfig unions purity boundaries without duplicates", () => {
    // Arrange
    const rule = { from: ["lib/**"], deny: ["runtime/**"] };
    const base = config({ purity: { boundaries: [rule] } });
    const working = config({
        purity: {
            boundaries: [rule, { from: ["ui/**"], deny: ["db/**"] }],
        },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.purity?.boundaries, [rule, { from: ["ui/**"], deny: ["db/**"] }]);
});

test("ratchetConfig keeps allow rules distinct when they share a from list", () => {
    // Arrange
    const working = config({
        purity: {
            boundaries: [
                { from: ["lib/**"], allow: ["lib/core/**"] },
                { from: ["lib/**"], allow: ["lib/ui/**"] },
            ],
        },
    });

    // Act
    const effective = ratchetConfig({ base: config(), working });

    // Assert
    assert.deepEqual(effective.purity?.boundaries, [
        { from: ["lib/**"], allow: ["lib/core/**"] },
        { from: ["lib/**"], allow: ["lib/ui/**"] },
    ]);
});

test("ratchetConfig unions purity command declarations", () => {
    // Arrange
    const base = config({
        purity: { commands: [{ file: "src/a.ts", name: "run" }] },
    });
    const working = config({
        purity: {
            commands: [
                { file: "src/a.ts", name: "run" },
                { file: "src/b.ts", name: "stop" },
            ],
        },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.purity?.commands, [
        { file: "src/a.ts", name: "run" },
        { file: "src/b.ts", name: "stop" },
    ]);
});

test("ratchetConfig unions purity query declarations", () => {
    // Arrange
    const base = config({
        purity: { queries: [{ file: "src/a.ts", name: "lookup" }] },
    });
    const working = config({
        purity: { queries: [{ file: "src/b.ts", name: "find" }] },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.purity?.queries, [
        { file: "src/a.ts", name: "lookup" },
        { file: "src/b.ts", name: "find" },
    ]);
});

test("ratchetConfig unions the effect frontier scope", () => {
    // Arrange
    const base = config({
        purity: {
            effects: {
                scope: ["src/**"],
                allow: { "src/env.ts": ["env"] },
            },
        },
    });
    const working = config({
        purity: {
            effects: {
                scope: ["lib/**"],
                allow: { "src/env.ts": ["env"] },
            },
        },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.purity?.effects?.scope, ["src/**", "lib/**"]);
});

test("ratchetConfig ignores a new effect exemption from the branch", () => {
    // Arrange
    const base = config({
        purity: {
            effects: {
                scope: ["src/**"],
                allow: { "src/env.ts": ["env"] },
            },
        },
    });
    const working = config({
        purity: {
            effects: {
                scope: ["src/**"],
                allow: {
                    "src/env.ts": ["env"],
                    "src/extra.ts": ["fs"],
                },
            },
        },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(Object.keys(effective.purity?.effects?.allow ?? {}), ["src/env.ts"]);
});

test("mergeAllow_mixedEntries_returnsMergedAllowMap", () => {
    // Arrange
    const base: Record<string, PurityEffect[]> = {
        "src/env.ts": ["env", "fs"],
        "src/io.ts": ["fs"],
    };
    const working: Record<string, PurityEffect[]> = {
        "src/env.ts": ["fs"],
        "src/new.ts": ["console"],
    };

    // Act
    const merged = mergeAllow({
        base,
        working,
        baseFiles: ["src/env.ts"],
    });

    // Assert
    assert.deepEqual(merged, {
        "src/env.ts": ["fs"],
        "src/new.ts": ["console"],
    });
});

test("mergeAllow_missingBaseInventory_ignoresWorkingOnlyEntries", () => {
    // Arrange
    const base: Record<string, PurityEffect[]> = {
        "src/env.ts": ["env"],
    };
    const working: Record<string, PurityEffect[]> = {
        "src/env.ts": ["env"],
        "src/new.ts": ["fs"],
    };

    // Act
    const merged = mergeAllow({ base, working, baseFiles: null });

    // Assert
    assert.deepEqual(merged, { "src/env.ts": ["env"] });
});

test("mergeAllow_nullBaseScope_ignoresAWorkingOnlyEntryForATrackedPath", () => {
    // Arrange
    const working: Record<string, PurityEffect[]> = {
        "src/env.ts": ["env"],
    };

    // Act
    const merged = mergeAllow({
        base: {},
        working,
        baseFiles: ["src/env.ts"],
        baseScope: null,
    });

    // Assert
    assert.deepEqual(merged, {});
});

test("mergeAllow_omittedBaseScope_ignoresAWorkingOnlyEntryForATrackedPath", () => {
    // Arrange
    const working: Record<string, PurityEffect[]> = {
        "src/env.ts": ["env"],
    };

    // Act
    const merged = mergeAllow({
        base: {},
        working,
        baseFiles: ["src/env.ts"],
    });

    // Assert
    assert.deepEqual(merged, {});
});

test("mergeAllow_existingEntries_leavesInputsUntouched", () => {
    // Arrange
    const base: Record<string, PurityEffect[]> = {
        "src/env.ts": ["env", "fs"],
    };
    const working: Record<string, PurityEffect[]> = {
        "src/env.ts": ["env"],
        "src/new.ts": ["console"],
    };
    const before = structuredClone({ base, working });

    // Act
    mergeAllow({ base, working, baseFiles: ["src/env.ts"] });

    // Assert
    assert.deepEqual({ base, working }, before);
});

test("mergeAllow_newAllowEntry_returnsCopiedCapabilityList", () => {
    // Arrange
    const working: Record<string, PurityEffect[]> = {
        "src/new.ts": ["console"],
    };

    // Act
    const merged = mergeAllow({ base: {}, working, baseFiles: [] });

    // Assert
    assert.deepEqual(merged, { "src/new.ts": ["console"] });
    assert.notEqual(merged["src/new.ts"], working["src/new.ts"]);
});

test("mergeAllow_keptBaseEntry_returnsCopiedCapabilityList", () => {
    // Arrange
    const base: Record<string, PurityEffect[]> = {
        "src/env.ts": ["env", "fs"],
    };
    const working: Record<string, PurityEffect[]> = {
        "src/env.ts": ["env", "fs"],
    };

    // Act
    const merged = mergeAllow({
        base,
        working,
        baseFiles: ["src/env.ts"],
    });

    // Assert
    assert.deepEqual(merged, { "src/env.ts": ["env", "fs"] });
    assert.notEqual(merged["src/env.ts"], base["src/env.ts"]);
});

test("ratchetConfig applies a new effect exemption for a path absent from the base inventory", () => {
    // Arrange
    const base = config({
        purity: {
            effects: {
                scope: ["src/**"],
                allow: { "src/env.ts": ["env"] },
            },
        },
    });
    const working = config({
        purity: {
            effects: {
                scope: ["src/**"],
                allow: {
                    "src/env.ts": ["env"],
                    "src/new.ts": ["fs"],
                },
            },
        },
    });

    // Act
    const effective = ratchetConfig({
        base,
        working,
        baseFiles: ["src/env.ts"],
    });

    // Assert
    assert.deepEqual(effective.purity?.effects?.allow, {
        "src/env.ts": ["env"],
        "src/new.ts": ["fs"],
    });
});

test("ratchetConfig allows a new exemption for a base-tracked path outside the base scope", () => {
    // Arrange — widening the frontier to judge an existing file is stricter,
    // so its first allow entry is a new policy rather than a base exemption.
    const base = config({
        purity: {
            effects: {
                scope: ["src/**"],
                allow: { "src/env.ts": ["env"] },
            },
        },
    });
    const working = config({
        purity: {
            effects: {
                scope: ["src/**", "scripts/**"],
                allow: {
                    "src/env.ts": ["env"],
                    "scripts/build.mjs": ["fs"],
                },
            },
        },
    });

    // Act
    const effective = ratchetConfig({
        base,
        working,
        baseFiles: ["src/env.ts", "scripts/build.mjs"],
    });

    // Assert
    assert.deepEqual(effective.purity?.effects?.allow, {
        "src/env.ts": ["env"],
        "scripts/build.mjs": ["fs"],
    });
});

test("ratchetConfig ignores a new capability for a base-tracked path", () => {
    // Arrange
    const base = config({
        purity: {
            effects: {
                scope: ["src/**"],
                allow: { "src/env.ts": ["env"] },
            },
        },
    });
    const working = config({
        purity: {
            effects: {
                scope: ["src/**"],
                allow: { "src/env.ts": ["env", "fs"] },
            },
        },
    });

    // Act
    const effective = ratchetConfig({
        base,
        working,
        baseFiles: ["src/env.ts"],
    });

    // Assert
    assert.deepEqual(effective.purity?.effects?.allow["src/env.ts"], [
        "env",
    ] satisfies PurityEffect[]);
});

test("ratchetConfig ignores a new exemption for a base-tracked path", () => {
    // Arrange
    const base = config({
        purity: {
            effects: {
                scope: ["src/**"],
                allow: { "src/env.ts": ["env"] },
            },
        },
    });
    const working = config({
        purity: {
            effects: {
                scope: ["src/**"],
                allow: {
                    "src/env.ts": ["env"],
                    "src/store.ts": ["fs"],
                },
            },
        },
    });

    // Act
    const effective = ratchetConfig({
        base,
        working,
        baseFiles: ["src/env.ts", "src/store.ts"],
    });

    // Assert
    assert.deepEqual(Object.keys(effective.purity?.effects?.allow ?? {}), ["src/env.ts"]);
});

test("ratchetConfig ignores a new effect exemption when the base inventory is unavailable", () => {
    // Arrange
    const base = config({
        purity: {
            effects: {
                scope: ["src/**"],
                allow: { "src/env.ts": ["env"] },
            },
        },
    });
    const working = config({
        purity: {
            effects: {
                scope: ["src/**"],
                allow: {
                    "src/env.ts": ["env"],
                    "src/new.ts": ["fs"],
                },
            },
        },
    });

    // Act
    const effective = ratchetConfig({ base, working, baseFiles: null });

    // Assert
    assert.deepEqual(Object.keys(effective.purity?.effects?.allow ?? {}), ["src/env.ts"]);
});

test("ratchetConfig applies an effect exemption the branch removes", () => {
    // Arrange
    const base = config({
        purity: {
            effects: {
                scope: ["src/**"],
                allow: {
                    "src/env.ts": ["env"],
                    "src/store.ts": ["fs"],
                },
            },
        },
    });
    const working = config({
        purity: {
            effects: {
                scope: ["src/**"],
                allow: { "src/env.ts": ["env"] },
            },
        },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(Object.keys(effective.purity?.effects?.allow ?? {}), ["src/env.ts"]);
});

test("ratchetConfig applies a narrowed effect capability", () => {
    // Arrange
    const base = config({
        purity: {
            effects: {
                scope: ["src/**"],
                allow: { "src/env.ts": ["env", "fs"] },
            },
        },
    });
    const working = config({
        purity: {
            effects: {
                scope: ["src/**"],
                allow: { "src/env.ts": ["env"] },
            },
        },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    const allowed = effective.purity?.effects?.allow["src/env.ts"];
    assert.deepEqual(allowed, ["env"] satisfies PurityEffect[]);
});

test("ratchetConfig takes a new effect frontier when the base declares none", () => {
    // Arrange
    const base = config({});
    const working = config({
        purity: {
            effects: {
                scope: ["src/**"],
                allow: { "src/env.ts": ["env"] },
            },
        },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.purity?.effects?.scope, ["src/**"]);
});

test("ratchetConfig unions node checks and keeps the base definition", () => {
    // Arrange
    const base = config({
        node: {
            packages: [
                {
                    dir: "",
                    checks: [{ name: "lint", command: "eslint ." }],
                },
            ],
        },
    });
    const working = config({
        node: {
            packages: [
                {
                    dir: "",
                    checks: [
                        { name: "lint", command: "eslint src" },
                        { name: "tests", command: "node --test" },
                    ],
                },
            ],
        },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.node?.packages[0]?.checks, [
        { name: "lint", command: "eslint ." },
        { name: "tests", command: "node --test" },
    ]);
});

test("ratchetConfig keeps a node check the branch removes", () => {
    // Arrange
    const base = config({
        node: {
            packages: [
                {
                    dir: "",
                    checks: [
                        { name: "lint", command: "eslint ." },
                        { name: "tests", command: "node --test" },
                    ],
                },
            ],
        },
    });
    const working = config({
        node: {
            packages: [{ dir: "", checks: [{ name: "lint", command: "eslint ." }] }],
        },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(
        effective.node?.packages[0]?.checks.map((check) => check.name),
        ["lint", "tests"],
    );
});

test("ignoredRatchetConfig compares section objects regardless of key order", () => {
    // Arrange — same node check values, different property insertion order.
    const base = config({
        node: {
            packages: [
                {
                    dir: "",
                    checks: [{ name: "tests", command: "node --test" }],
                },
            ],
        },
    });
    const working = config({
        node: {
            packages: [
                {
                    dir: "",
                    checks: [{ command: "node --test", name: "tests" }] as unknown as NodeCheck[],
                },
            ],
        },
    });

    // Act
    const ignored = ignoredRatchetConfig({ base, working });

    // Assert
    assert.deepEqual(ignored, {
        sections: [],
        removedNodeChecks: [],
        allowEntries: [],
    });
});

test("ignoredRatchetConfig reports nothing when working pureModules additions change array order", () => {
    // Arrange — the working config keeps the base selector and adds a new one.
    const base = config({ purity: { pureModules: ["src/b.ts"] } });
    const working = config({ purity: { pureModules: ["src/a.ts", "src/b.ts"] } });

    // Act
    const ignored = ignoredRatchetConfig({
        base,
        working,
        baseFiles: ["src/a.ts", "src/b.ts"],
        workingFiles: ["src/a.ts", "src/b.ts"],
    });

    // Assert
    assert.deepEqual(ignored, {
        sections: [],
        removedNodeChecks: [],
        allowEntries: [],
    });
});

test("ignoredRatchetConfig ignores a reordered allow capability list", () => {
    // Arrange — the same capability set in a different order.
    const base = config({
        purity: {
            effects: {
                scope: ["lib/**"],
                allow: { "lib/x.mts": ["env", "fs"] },
            },
        },
    });
    const working = config({
        purity: {
            effects: {
                scope: ["lib/**"],
                allow: { "lib/x.mts": ["fs", "env"] },
            },
        },
    });

    // Act
    const ignored = ignoredRatchetConfig({
        base,
        working,
        baseFiles: ["lib/x.mts"],
    });

    // Assert
    assert.deepEqual(ignored, {
        sections: [],
        removedNodeChecks: [],
        allowEntries: [],
    });
});

/** The same boundary rule with its selector lists in a different order. */
const REORDERED_BOUNDARY_CASES: readonly {
    readonly name: string;
    readonly base: PurityBoundaryRule;
    readonly working: PurityBoundaryRule;
}[] = [
    {
        name: "a deny rule",
        base: { from: ["src/a.ts", "src/b.ts"], deny: ["lib/c.mts", "lib/d.mts"] },
        working: { from: ["src/b.ts", "src/a.ts"], deny: ["lib/d.mts", "lib/c.mts"] },
    },
    {
        name: "an allow rule",
        base: { from: ["src/a.ts", "src/b.ts"], allow: ["lib/c.mts", "lib/d.mts"] },
        working: { from: ["src/b.ts", "src/a.ts"], allow: ["lib/d.mts", "lib/c.mts"] },
    },
];

for (const row of REORDERED_BOUNDARY_CASES) {
    test(`ignoredRatchetConfig ignores ${row.name} whose selectors are reordered`, () => {
        // Arrange
        const base = config({ purity: { boundaries: [row.base] } });
        const working = config({ purity: { boundaries: [row.working] } });

        // Act
        const ignored = ignoredRatchetConfig({ base, working });

        // Assert
        assert.deepEqual(ignored, {
            sections: [],
            removedNodeChecks: [],
            allowEntries: [],
        });
    });
}

test("ignoredRatchetConfig ignores reordered command targets", () => {
    // Arrange — the same two targets declared in a different order.
    const run = { file: "src/app.mts", name: "run" };
    const save = { file: "src/store.mts", name: "save" };
    const base = config({ purity: { commands: [run, save] } });
    const working = config({ purity: { commands: [save, run] } });

    // Act
    const ignored = ignoredRatchetConfig({ base, working });

    // Assert
    assert.deepEqual(ignored, {
        sections: [],
        removedNodeChecks: [],
        allowEntries: [],
    });
});

test("ignoredRatchetConfig reports a base pureModules selector whose removal is ignored", () => {
    // Arrange — the branch drops one of two base selectors.
    const base = config({ purity: { pureModules: ["src/a.ts", "src/b.ts"] } });
    const working = config({ purity: { pureModules: ["src/a.ts"] } });

    // Act
    const ignored = ignoredRatchetConfig({
        base,
        working,
        baseFiles: ["src/a.ts", "src/b.ts"],
        workingFiles: ["src/a.ts", "src/b.ts"],
    });

    // Assert
    assert.deepEqual(ignored, {
        sections: ["purity"],
        removedNodeChecks: [],
        allowEntries: [],
    });
});

test("ignoredRatchetConfig reports nothing when working settings apply", () => {
    // Arrange
    const base = coverageRepo({ minimums: { line: 90 } });
    const working = coverageRepo({ minimums: { line: 95 } });

    // Act
    const ignored = ignoredRatchetConfig({ base, working });

    // Assert
    assert.deepEqual(ignored, {
        sections: [],
        removedNodeChecks: [],
        allowEntries: [],
    });
});

test("ignoredRatchetConfig names a coverage section whose exclusion is ignored", () => {
    // Arrange — the base population governs, so the branch cannot add an exclusion.
    const base = coverageRepo({
        source: ["src/**"],
        exclude: ["gen/**"],
    });
    const working = coverageRepo({
        source: ["src/**"],
        exclude: ["gen/**", "dist/**"],
    });

    // Act
    const ignored = ignoredRatchetConfig({ base, working });

    // Assert
    assert.deepEqual(ignored, {
        sections: ["coverage"],
        removedNodeChecks: [],
        allowEntries: [],
    });
});

test("ignoredRatchetConfig names a purity section whose existing-file allow entry is ignored", () => {
    // Arrange — a base-tracked path cannot gain a capability from the branch.
    const base = config({
        purity: {
            effects: {
                scope: ["lib/**"],
                allow: { "lib/io.mts": ["fs"] },
            },
        },
    });
    const working = config({
        purity: {
            effects: {
                scope: ["lib/**"],
                allow: { "lib/io.mts": ["fs", "env"] },
            },
        },
    });

    // Act
    const ignored = ignoredRatchetConfig({
        base,
        working,
        baseFiles: ["lib/io.mts"],
    });

    // Assert
    assert.deepEqual(ignored, {
        sections: ["purity"],
        removedNodeChecks: [],
        allowEntries: [
            {
                path: "lib/io.mts",
                working: ["fs", "env"],
                effective: ["fs"],
            },
        ],
    });
});

test("ignoredRatchetConfig reports nothing when a new exemption widens the frontier", () => {
    // Arrange — a base-tracked path outside the base scope gains its first
    // allow entry as the branch widens the scope to judge it.
    const base = config({
        purity: {
            effects: {
                scope: ["src/**"],
                allow: { "src/env.ts": ["env"] },
            },
        },
    });
    const working = config({
        purity: {
            effects: {
                scope: ["src/**", "scripts/**"],
                allow: {
                    "src/env.ts": ["env"],
                    "scripts/build.mjs": ["fs"],
                },
            },
        },
    });

    // Act
    const ignored = ignoredRatchetConfig({
        base,
        working,
        baseFiles: ["src/env.ts", "scripts/build.mjs"],
    });

    // Assert
    assert.deepEqual(ignored, {
        sections: [],
        removedNodeChecks: [],
        allowEntries: [],
    });
});

test("ignoredRatchetConfig reports a new exemption for a base-tracked path", () => {
    // Arrange — a base-tracked path absent from the base allow list cannot gain one.
    const base = config({
        purity: {
            effects: {
                scope: ["lib/**"],
                allow: { "lib/io.mts": ["fs"] },
            },
        },
    });
    const working = config({
        purity: {
            effects: {
                scope: ["lib/**"],
                allow: {
                    "lib/io.mts": ["fs"],
                    "lib/store.mts": ["fs"],
                },
            },
        },
    });

    // Act
    const ignored = ignoredRatchetConfig({
        base,
        working,
        baseFiles: ["lib/io.mts", "lib/store.mts"],
    });

    // Assert
    assert.deepEqual(ignored, {
        sections: ["purity"],
        removedNodeChecks: [],
        allowEntries: [
            {
                path: "lib/store.mts",
                working: ["fs"],
                effective: [],
            },
        ],
    });
});

test("ignoredRatchetConfig reports nothing when a working allow entry is for a new path", () => {
    // Arrange — a path absent from the base inventory may be declared on the branch.
    const base = config({
        purity: {
            effects: { scope: ["lib/**"], allow: {} },
        },
    });
    const working = config({
        purity: {
            effects: {
                scope: ["lib/**"],
                allow: { "lib/new.mts": ["env"] },
            },
        },
    });

    // Act
    const ignored = ignoredRatchetConfig({
        base,
        working,
        baseFiles: ["lib/existing.mts"],
    });

    // Assert
    assert.deepEqual(ignored, {
        sections: [],
        removedNodeChecks: [],
        allowEntries: [],
    });
});

test("ignoredRatchetConfig lists node checks the working config removed", () => {
    // Arrange — the base ratchet keeps both removed checks.
    const base = config({
        node: {
            packages: [
                {
                    dir: "",
                    checks: [
                        { name: "lint", command: "eslint ." },
                        { name: "tests", command: "npm test" },
                    ],
                },
                {
                    dir: "web",
                    checks: [{ name: "typecheck", command: "tsc" }],
                },
            ],
        },
    });
    const working = config({
        node: {
            packages: [{ dir: "", checks: [{ name: "lint", command: "eslint ." }] }],
        },
    });

    // Act
    const ignored = ignoredRatchetConfig({ base, working });

    // Assert
    assert.deepEqual(ignored, {
        sections: [],
        removedNodeChecks: ["tests", "web:typecheck"],
        allowEntries: [],
    });
});

test("ignoredRatchetConfig lists all base node checks when working omits node", () => {
    // Arrange — the working config removes the whole node section.
    const base = config({
        node: {
            packages: [
                {
                    dir: "web",
                    checks: [
                        { name: "lint", command: "eslint ." },
                        { name: "tests", command: "npm test" },
                    ],
                },
            ],
        },
    });
    const working = config({});

    // Act
    const ignored = ignoredRatchetConfig({ base, working });

    // Assert
    assert.deepEqual(ignored, {
        sections: [],
        removedNodeChecks: ["web:lint", "web:tests"],
        allowEntries: [],
    });
});

test("ignoredRatchetConfig reports an ignored node check change as a node section", () => {
    // Arrange — the base definition of an existing check governs.
    const base = config({
        node: {
            packages: [
                {
                    dir: "",
                    checks: [{ name: "lint", command: "eslint ." }],
                },
            ],
        },
    });
    const working = config({
        node: {
            packages: [
                {
                    dir: "",
                    checks: [{ name: "lint", command: "eslint src" }],
                },
            ],
        },
    });

    // Act
    const ignored = ignoredRatchetConfig({ base, working });

    // Assert
    assert.deepEqual(ignored, {
        sections: ["node"],
        removedNodeChecks: [],
        allowEntries: [],
    });
});

test("ignoredRatchetConfig leaves migration retirement to the migration notice", () => {
    // Arrange — the working branch drops a base migration; that is retirement,
    // not an ignored working entry.
    const base = config({
        legacyCodebase: { migrations: [migration()] },
    });
    const working = config({});

    // Act
    const ignored = ignoredRatchetConfig({ base, working });

    // Assert
    assert.deepEqual(ignored, {
        sections: [],
        removedNodeChecks: [],
        allowEntries: [],
    });
});

test("ratchetConfig keeps an omitted package dir omitted", () => {
    // Arrange
    const check = { name: "tests", command: "npm test" };
    const base = config({
        node: { packages: [{ checks: [check] }] },
    });
    const working = config({
        node: { packages: [{ checks: [check] }] },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(
        effective.node?.packages.map((pkg) => pkg.dir),
        [undefined],
    );
});

test("ratchetConfig keeps an omitted base package dir over a branch root dir", () => {
    // Arrange — the base leaves dir omitted; the branch states the root as "".
    const check = { name: "tests", command: "npm test" };
    const base = config({
        node: { packages: [{ checks: [check] }] },
    });
    const working = config({
        node: { packages: [{ dir: "", checks: [check] }] },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert — the base omission governs, so the branch root does not win.
    assert.deepEqual(
        effective.node?.packages.map((pkg) => pkg.dir),
        [undefined],
    );
});

test("ratchetConfig keeps a node package the branch removes", () => {
    // Arrange
    const base = config({
        node: {
            packages: [
                {
                    dir: "web",
                    checks: [{ name: "tests", command: "npm test" }],
                },
            ],
        },
    });
    const working = config({});

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(
        effective.node?.packages.map((pkg) => pkg.dir),
        ["web"],
    );
});

test("ratchetConfig adds a node package the branch introduces", () => {
    // Arrange
    const base = config({});
    const working = config({
        node: {
            packages: [
                {
                    dir: "web",
                    checks: [{ name: "tests", command: "npm test" }],
                },
            ],
        },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(
        effective.node?.packages.map((pkg) => pkg.dir),
        ["web"],
    );
});

test("ratchetConfig keeps a seeded artefact the branch drops", () => {
    // Arrange
    const base = config({ seed: ["editorconfig", "workflow"] });
    const working = config({ seed: ["editorconfig"] });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.seed, ["editorconfig", "workflow"]);
});

test("ratchetConfig adds a seeded artefact the branch opts into", () => {
    // Arrange
    const base = config({ seed: ["editorconfig"] });
    const working = config({ seed: ["editorconfig", "workflow"] });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.seed, ["editorconfig", "workflow"]);
});

test("ratchetConfig keeps a base migration the branch removes", () => {
    // Arrange
    const base = config({
        coverage: {
            node: nodeCoverage({ minimums: { line: 80 } }),
        },
        legacyCodebase: { migrations: [migration()] },
    });
    const working = config({
        coverage: {
            node: nodeCoverage({ minimums: { line: 80 } }),
        },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.legacyCodebase?.migrations, [migration()]);
});

test("ratchetConfig applies a branch migration that tightens an existing target", () => {
    // Arrange
    const base = config({
        coverage: {
            node: nodeCoverage({ minimums: { line: 80 } }),
        },
        legacyCodebase: {
            migrations: [migration({ to: 90 })],
        },
    });
    const working = config({
        coverage: {
            node: nodeCoverage({ minimums: { line: 80 } }),
        },
        legacyCodebase: {
            migrations: [migration({ to: 97 })],
        },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.equal(effective.legacyCodebase?.migrations[0]?.to, 97);
});

test("ratchetConfig ignores a branch migration that loosens an existing target", () => {
    // Arrange
    const base = config({
        coverage: {
            node: nodeCoverage({ minimums: { line: 80 } }),
        },
        legacyCodebase: {
            migrations: [migration({ to: 97 })],
        },
    });
    const working = config({
        coverage: {
            node: nodeCoverage({ minimums: { line: 80 } }),
        },
        legacyCodebase: {
            migrations: [migration({ to: 90 })],
        },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.equal(effective.legacyCodebase?.migrations[0]?.to, 97);
});

test("ratchetConfig adds a branch migration for a new rule", () => {
    // Arrange
    const base = config({});
    const working = config({
        legacyCodebase: {
            migrations: [
                migration({
                    rule: "house/no-boolean-flag",
                    from: "off",
                    to: "on",
                }),
            ],
        },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(
        effective.legacyCodebase?.migrations.map((entry) => entry.rule),
        ["house/no-boolean-flag"],
    );
});

test("ratchetConfig keeps a base toggle migration the branch repeats", () => {
    // Arrange
    const toggle = migration({
        rule: "house/no-boolean-flag",
        from: "off",
        to: "on",
    });
    const base = config({ legacyCodebase: { migrations: [toggle] } });
    const working = config({ legacyCodebase: { migrations: [toggle] } });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.legacyCodebase?.migrations, [toggle]);
});

test("ratchetConfig accepts a coverage migration on a dotnet-only base", () => {
    // Arrange
    const base = config({
        coverage: { dotnet: { command: "dotnet test" } },
    });
    const working = config({
        coverage: { dotnet: { command: "dotnet test" } },
        legacyCodebase: { migrations: [migration()] },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.legacyCodebase?.migrations, [migration()]);
});

test("ratchetConfig refuses a coverage migration on a base with no coverage entry", () => {
    // Arrange
    const base = config({});
    const working = config({
        legacyCodebase: { migrations: [migration()] },
    });

    // Act & Assert
    assert.throws(() => ratchetConfig({ base, working }), /migration.*coverage/u);
});

test("ratchetConfig keeps the working settings when there is no base", () => {
    // Arrange
    const working = coverageRepo({
        minimums: { line: 90 },
        fileMinimums: { line: 90 },
    });

    // Act
    const effective = ratchetConfig({ working });

    // Assert
    assert.deepEqual(effective.coverage?.node?.minimums, { line: 90 });
    assert.deepEqual(effective.coverage?.node?.fileMinimums, { line: 90 });
});

test("defaultFileMinimums is the house 100/100/100 file floor", () => {
    // Act
    const floor = defaultFileMinimums();

    // Assert
    assert.deepEqual(floor, { line: 100, branch: 100, function: 100 });
});

test("ratchetConfig leaves fileMinimums absent when a high aggregate is declared", () => {
    // Arrange — the step applies the house 100 file floor, not the ratchet.
    const base = coverageRepo({ minimums: { line: 97 } });
    const working = coverageRepo({ minimums: { line: 97 } });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.equal(effective.coverage?.node?.fileMinimums, undefined);
});

test("ratchetConfig leaves fileMinimums absent when a low aggregate is declared", () => {
    // Arrange — a low aggregate neither caps nor materialises the file floor.
    const base = coverageRepo({ minimums: { line: 18 } });
    const working = coverageRepo({ minimums: { line: 18 } });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.equal(effective.coverage?.node?.fileMinimums, undefined);
});

test("ratchetConfig fills the house aggregate and omits an undeclared file floor", () => {
    // Arrange — the aggregate defaults to the house 80; fileMinimums stays absent.
    const base = coverageRepo({});
    const working = coverageRepo({});

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.coverage?.node?.minimums, { line: 80 });
    assert.equal(effective.coverage?.node?.fileMinimums, undefined);
});

test("ratchetConfig unions declared tofu module directories", () => {
    // Arrange
    const base = config({ tofu: { dirs: ["infra/a"] } });
    const working = config({ tofu: { dirs: ["infra/b"] } });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.tofu?.dirs, ["infra/a", "infra/b"]);
});

test("ratchetConfig treats an absent tofu layout as auto-discovery", () => {
    // Arrange
    const base = config({});
    const working = config({ tofu: { dirs: ["infra/a"] } });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.equal(effective.tofu, undefined);
});

test("ratchetConfig drops an empty tofu layout", () => {
    // Arrange
    const base = config({ tofu: {} });
    const working = config({ tofu: {} });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.equal(effective.tofu, undefined);
});

test("ratchetConfig appends a node package the branch introduces", () => {
    // Arrange
    const base = config({
        node: {
            packages: [
                {
                    dir: "api",
                    checks: [{ name: "tests", command: "npm test" }],
                },
            ],
        },
    });
    const working = config({
        node: {
            packages: [
                {
                    dir: "api",
                    checks: [{ name: "tests", command: "npm test" }],
                },
                {
                    dir: "web",
                    checks: [{ name: "tests", command: "npm test" }],
                },
            ],
        },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(
        effective.node?.packages.map((pkg) => pkg.dir),
        ["api", "web"],
    );
});

test("ratchetConfig applies a branch migration that tightens a complexity ceiling", () => {
    // Arrange
    const base = config({
        eslint: prague({ complexityMax: 10 }),
        legacyCodebase: {
            migrations: [
                {
                    rule: "eslint.complexityMax",
                    from: 10,
                    to: 8,
                    owner: "mark",
                    ticket: "#123",
                    due: "2026-12-31",
                },
            ],
        },
    });
    const working = config({
        eslint: prague({ complexityMax: 10 }),
        legacyCodebase: {
            migrations: [
                {
                    rule: "eslint.complexityMax",
                    from: 10,
                    to: 6,
                    owner: "mark",
                    ticket: "#123",
                    due: "2026-12-31",
                },
            ],
        },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.equal(effective.legacyCodebase?.migrations[0]?.to, 6);
});

test("ratchetConfig ignores a branch migration that loosens a complexity ceiling", () => {
    // Arrange
    const base = config({
        eslint: prague({ complexityMax: 10 }),
        legacyCodebase: {
            migrations: [
                {
                    rule: "eslint.complexityMax",
                    from: 10,
                    to: 6,
                    owner: "mark",
                    ticket: "#123",
                    due: "2026-12-31",
                },
            ],
        },
    });
    const working = config({
        eslint: prague({ complexityMax: 10 }),
        legacyCodebase: {
            migrations: [
                {
                    rule: "eslint.complexityMax",
                    from: 10,
                    to: 9,
                    owner: "mark",
                    ticket: "#123",
                    due: "2026-12-31",
                },
            ],
        },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.equal(effective.legacyCodebase?.migrations[0]?.to, 6);
});

test("ratchetConfig keeps the base migration purpose", () => {
    // Arrange
    const base = config({
        coverage: {
            node: nodeCoverage({ minimums: { line: 80 } }),
        },
        legacyCodebase: {
            purpose: "staged coverage raise",
            migrations: [migration()],
        },
    });
    const working = config({
        coverage: {
            node: nodeCoverage({ minimums: { line: 80 } }),
        },
        legacyCodebase: {
            purpose: "branch rewrite",
            migrations: [migration()],
        },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.equal(effective.legacyCodebase?.purpose, "staged coverage raise");
});

test("ratchetConfig drops an empty migration set", () => {
    // Arrange
    const base = config({ legacyCodebase: { migrations: [] } });
    const working = config({ legacyCodebase: { migrations: [] } });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.equal(effective.legacyCodebase, undefined);
});

test("ratchetConfig fills the house aggregate and omits an undeclared dotnet file floor", () => {
    // Arrange — the step applies the capped .NET file default, not the ratchet.
    const base = config({});
    const working = config({
        coverage: { dotnet: { command: "dotnet test" } },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.coverage?.dotnet?.minimums, { line: 80 });
    assert.equal(effective.coverage?.dotnet?.fileMinimums, undefined);
});

test("ratchetConfig copies every optional coverage setting onto a lone entry", () => {
    // Arrange
    const base = config({});
    const working = coverageRepo({
        adapterMinimums: { line: 85 },
        satisfies: { package: "", check: "tests" },
        source: ["src/**/*.mts"],
        exclude: ["src/generated/**"],
        root: "frontend",
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.coverage?.node, {
        command: "node --test",
        minimums: { line: 80 },
        adapterMinimums: { line: 85 },
        satisfies: { package: "", check: "tests" },
        source: ["src/**/*.mts"],
        exclude: ["src/generated/**"],
        root: "frontend",
    });
});

test("ratchetConfig fills the house aggregate and omits an undeclared lone base file floor", () => {
    // Arrange
    const base = coverageRepo({});
    const working = config({});

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.coverage?.node?.minimums, { line: 80 });
    assert.equal(effective.coverage?.node?.fileMinimums, undefined);
});

test("cappedLineFileMinimums caps the .NET file floor at a low aggregate", () => {
    // Act
    const floor = cappedLineFileMinimums({ minimums: { line: 18 } });

    // Assert
    assert.deepEqual(floor, { line: 18 });
});

test("cappedLineFileMinimums caps the .NET file floor at the house line", () => {
    // Act — a 97% aggregate still gets the house 80 file floor.
    const floor = cappedLineFileMinimums({ minimums: { line: 97 } });

    // Assert
    assert.deepEqual(floor, { line: 80 });
});

test("source selectors merge upward across the base and branch", () => {
    // Arrange
    const base = coverageRepo({ source: ["src/**/*.mts"] });
    const working = coverageRepo({ source: ["lib/**/*.mts"] });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert — a branch may add a file to the population, never remove one.
    assert.deepEqual(effective.coverage?.node?.source, ["src/**/*.mts", "lib/**/*.mts"]);
});

test("a branch-added source exclusion is ignored", () => {
    // Arrange
    const base = coverageRepo({ source: ["src/**/*.mts"] });
    const working = coverageRepo({
        source: ["src/**/*.mts"],
        exclude: ["src/generated/**"],
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert — hiding a file needs a base-level, reviewed change.
    assert.equal(effective.coverage?.node?.exclude, undefined);
});

test("a branch-kept source exclusion survives the merge", () => {
    // Arrange
    const base = coverageRepo({
        source: ["src/**/*.mts"],
        exclude: ["src/generated/**", "src/vendor/**"],
    });
    const working = coverageRepo({
        source: ["src/**/*.mts"],
        exclude: ["src/generated/**"],
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert — a branch may narrow the exclusions, never widen them.
    assert.deepEqual(effective.coverage?.node?.exclude, ["src/generated/**"]);
});

test("a branch that removes every source exclusion is honoured", () => {
    // Arrange
    const base = coverageRepo({
        source: ["src/**/*.mts"],
        exclude: ["src/generated/**"],
    });
    const working = coverageRepo({ source: ["src/**/*.mts"] });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert — removing an exclusion is stricter and applies immediately.
    assert.equal(effective.coverage?.node?.exclude, undefined);
});

test("ratchetConfig drops source exclusions that no longer appear on both sides", () => {
    // Arrange
    const base = coverageRepo({
        source: ["src/**/*.mts"],
        exclude: ["src/generated/**"],
    });
    const working = coverageRepo({
        source: ["src/**/*.mts"],
        exclude: ["src/vendor/**"],
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.coverage?.node?.exclude, undefined);
});

test("the base coverage root governs over a branch change", () => {
    // Arrange — the base already declares the population the root maps.
    const base = coverageRepo({ source: ["frontend/**"], root: "frontend" });
    const working = coverageRepo({ source: ["frontend/**"], root: "src" });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert — a path mapping that could hide files is a base-level decision.
    assert.equal(effective.coverage?.node?.root, "frontend");
});

test("a branch adopting a source population keeps its exclusions", () => {
    // Arrange — the base has a coverage entry but no population check yet.
    const base = coverageRepo({});
    const working = coverageRepo({
        source: ["src/**/*.mts"],
        exclude: ["src/generated/**"],
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert — adoption applies as written; there is no population to weaken.
    assert.deepEqual(effective.coverage?.node?.source, ["src/**/*.mts"]);
    assert.deepEqual(effective.coverage?.node?.exclude, ["src/generated/**"]);
});

test("a branch adopting a source population keeps its root", () => {
    // Arrange — the base has a coverage entry but no population check yet.
    const base = coverageRepo({});
    const working = coverageRepo({
        source: ["frontend/**"],
        root: "frontend",
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.equal(effective.coverage?.node?.root, "frontend");
});

test("ratchetConfig unions dotnet.workspaces from both sides", () => {
    // Arrange
    const base = config({ dotnet: { workspaces: ["src/A"] } });
    const working = config({ dotnet: { workspaces: ["src/B"] } });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.dotnet?.workspaces, ["src/A", "src/B"]);
});

test("ratchetConfig unions dotnet.testProjects across the base and branch", () => {
    // Arrange
    const base = config({
        dotnet: { testProjects: ["tests/Unit/Unit.csproj"] },
    });
    const working = config({
        dotnet: { testProjects: ["tests/Api/Api.csproj"] },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.dotnet?.testProjects, [
        "tests/Unit/Unit.csproj",
        "tests/Api/Api.csproj",
    ]);
});

test("ratchetConfig keeps a base dotnet.testProjects entry the branch omits", () => {
    // Arrange
    const base = config({
        dotnet: { testProjects: ["tests/Unit/Unit.csproj"] },
    });
    const working = config({});

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.dotnet?.testProjects, ["tests/Unit/Unit.csproj"]);
});

test("ratchetConfig unions coverage.dotnet.reports across the base and branch", () => {
    // Arrange
    const base = config({
        coverage: {
            dotnet: {
                command: "dotnet test",
                reports: ["reports/unit.cobertura.xml"],
            },
        },
    });
    const working = config({
        coverage: {
            dotnet: {
                command: "dotnet test",
                reports: ["reports/api.cobertura.xml"],
            },
        },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.coverage?.dotnet?.reports, [
        "reports/unit.cobertura.xml",
        "reports/api.cobertura.xml",
    ]);
});

test("ratchetConfig keeps coverage.dotnet.reports when the branch omits them", () => {
    // Arrange — a branch cannot remove a base report from the merged set.
    const base = config({
        coverage: {
            dotnet: {
                command: "dotnet test",
                reports: ["reports/unit.cobertura.xml"],
            },
        },
    });
    const working = config({
        coverage: { dotnet: { command: "dotnet test" } },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.coverage?.dotnet?.reports, ["reports/unit.cobertura.xml"]);
});

test("ratchetConfig keeps coverage.dotnet.reports on a lone dotnet entry", () => {
    // Arrange
    const base = config({});
    const working = config({
        coverage: {
            dotnet: {
                command: "dotnet test",
                reports: ["reports/*.cobertura.xml"],
            },
        },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.coverage?.dotnet?.reports, ["reports/*.cobertura.xml"]);
});

test("ratchetConfig unions ranked layer selectors by rank", () => {
    // Arrange
    const base = config({
        purity: { layers: [{ rank: 0, selectors: ["lib/**"] }] },
    });
    const working = config({
        purity: {
            layers: [
                { rank: 0, selectors: ["lib/**", "shared/**"] },
                { rank: 1, selectors: ["app/**"] },
            ],
        },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.purity?.layers, [
        { rank: 0, selectors: ["lib/**", "shared/**"] },
        { rank: 1, selectors: ["app/**"] },
    ]);
});

test("ratchetConfig keeps a base rank the working config drops", () => {
    // Arrange
    const base = config({
        purity: { layers: [{ rank: 0, selectors: ["lib/**"] }] },
    });
    const working = config({
        purity: { layers: [{ rank: 1, selectors: ["app/**"] }] },
    });

    // Act
    const effective = ratchetConfig({ base, working });

    // Assert
    assert.deepEqual(effective.purity?.layers, [
        { rank: 0, selectors: ["lib/**"] },
        { rank: 1, selectors: ["app/**"] },
    ]);
});
