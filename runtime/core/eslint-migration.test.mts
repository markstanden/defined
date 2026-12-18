// Tests for core/eslint-migration.mts: the per-finding base set an ESLint
// toggle migration stages. Pure: no filesystem, no process, no clock.
// Run: node --test runtime/core/eslint-migration.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import type { LegacyMigration } from "../lib/config.mts";
import {
    applyEslintMigrations,
    findingKey,
    houseMigrations,
    migrationNotices,
} from "./eslint-migration.mts";

function migration(rule = "house/no-boolean-flag"): LegacyMigration {
    return {
        rule,
        from: "off",
        to: "on",
        owner: "mark",
        ticket: "#200",
        due: "2026-12-31",
    };
}

const TODAY = "2026-12-10";

function finding({
    file = "src/a.mts",
    line = 3,
    column = 11,
    rule = "house/no-boolean-flag",
    text = "if (flag) {",
}: {
    file?: string;
    line?: number;
    column?: number;
    rule?: string;
    text?: string;
} = {}) {
    return { file, line, column, rule, message: "boolean parameter", text };
}

test("findingKey identifies a finding by its trimmed source line", () => {
    // Act
    const key = findingKey(finding({ text: "    if (flag) {" }));

    // Assert
    assert.equal(key, "src/a.mts:house/no-boolean-flag:if (flag) {");
});

test("a finding survives an insertion above it", () => {
    // Arrange — the same line, nine lines lower down.
    const base = [finding({ line: 3 })];
    const working = [finding({ line: 12 })];

    // Act
    const outcome = applyEslintMigrations({
        findings: working,
        baseFindings: base,
        migrations: [migration()],
        today: TODAY,
    });

    // Assert
    assert.deepEqual(outcome.findings, []);
    assert.deepEqual(outcome.stale, []);
    assert.deepEqual(
        outcome.statuses.map((status) => status.grandfathered),
        [1],
    );
});

test("a finding survives re-indentation", () => {
    // Arrange — prettier moved the finding's own line deeper.
    const base = [finding({ text: "if (flag) {" })];
    const working = [finding({ text: "\t\tif (flag) {" })];

    // Act
    const outcome = applyEslintMigrations({
        findings: working,
        baseFindings: base,
        migrations: [migration()],
        today: TODAY,
    });

    // Assert
    assert.deepEqual(outcome.findings, []);
});

test("editing the finding's own line un-grandfathers it", () => {
    // Arrange
    const base = [finding({ text: "if (flag) {" })];

    // Act
    const outcome = applyEslintMigrations({
        findings: [finding({ text: "if (flag || other) {" })],
        baseFindings: base,
        migrations: [migration()],
        today: TODAY,
    });

    // Assert
    assert.deepEqual(outcome.findings, [
        finding({ text: "if (flag || other) {" }),
    ]);
});

test("the same source line in another file fails", () => {
    // Arrange
    const base = [finding({ file: "src/old.mts" })];

    // Act
    const outcome = applyEslintMigrations({
        findings: [finding({ file: "src/new.mts" })],
        baseFindings: base,
        migrations: [migration()],
        today: TODAY,
    });

    // Assert
    assert.deepEqual(
        outcome.findings.map((entry) => entry.file),
        ["src/new.mts"],
    );
});

test("two rules on one line are two keys", () => {
    // Arrange
    const flag = migration();
    const shape = migration("house/duplicate-conditionals");
    const both = (rule: string) =>
        finding({ rule, text: "if (flag) { if (flag) {" });

    // Act
    const outcome = applyEslintMigrations({
        findings: [
            both("house/no-boolean-flag"),
            both("house/duplicate-conditionals"),
        ],
        baseFindings: [
            { ...both("house/no-boolean-flag") },
            { ...both("house/duplicate-conditionals") },
        ],
        migrations: [flag, shape],
        today: TODAY,
    });

    // Assert
    assert.deepEqual(outcome.findings, []);
    assert.deepEqual(
        outcome.statuses.map((status) => status.grandfathered),
        [1, 1],
    );
});

test("an identical second copy fails once the base count is used up", () => {
    // Arrange — two copies at the base, three in the working tree.
    const base = [finding({ line: 3 }), finding({ line: 4 })];

    // Act
    const outcome = applyEslintMigrations({
        findings: [
            finding({ line: 3 }),
            finding({ line: 4 }),
            finding({ line: 5 }),
        ],
        baseFindings: base,
        migrations: [migration()],
        today: TODAY,
    });

    // Assert
    assert.deepEqual(
        outcome.findings.map((entry) => entry.line),
        [5],
    );
    assert.equal(outcome.statuses[0]?.base, 2);
    assert.equal(outcome.statuses[0]?.grandfathered, 2);
});

test("the status counts grandfathered findings per file", () => {
    // Arrange
    const base = [
        finding({ file: "src/a.mts", line: 1, text: "if (a) {" }),
        finding({ file: "src/a.mts", line: 2, text: "if (b) {" }),
        finding({ file: "src/a.mts", line: 3, text: "if (c) {" }),
        finding({ file: "src/b.mts", line: 1, text: "if (d) {" }),
    ];

    // Act
    const outcome = applyEslintMigrations({
        findings: base,
        baseFindings: base,
        migrations: [migration()],
        today: TODAY,
    });

    // Assert
    assert.deepEqual(outcome.statuses[0]?.files, [
        { file: "src/a.mts", count: 3 },
        { file: "src/b.mts", count: 1 },
    ]);
});

test("houseMigrations keeps only house rule toggles", () => {
    // Arrange
    const coverage = migration("coverage.fileMinimums.line");
    const booleanFlag = migration();
    const optional = migration("house/optional-spread-duplication");

    // Act
    const selected = houseMigrations([coverage, booleanFlag, optional]);

    // Assert
    assert.deepEqual(
        selected.map((entry) => entry.rule),
        ["house/no-boolean-flag", "house/optional-spread-duplication"],
    );
});

test("a finding present at the base is grandfathered", () => {
    // Arrange
    const base = [finding()];
    const working = [finding()];

    // Act
    const outcome = applyEslintMigrations({
        findings: working,
        baseFindings: base,
        migrations: [migration()],
        today: TODAY,
    });

    // Assert
    assert.deepEqual(outcome.findings, []);
    assert.deepEqual(outcome.stale, []);
    assert.deepEqual(
        outcome.statuses.map((status) => status.grandfathered),
        [1],
    );
});

test("a finding for an un-migrated rule always fails", () => {
    // Act
    const outcome = applyEslintMigrations({
        findings: [finding({ rule: "house/regex-density" })],
        baseFindings: [],
        migrations: [migration()],
        today: TODAY,
    });

    // Assert
    assert.deepEqual(
        outcome.findings.map((entry) => entry.rule),
        ["house/regex-density"],
    );
});

test("a past-due migration grandfathers nothing", () => {
    // Arrange
    const entry = migration();
    entry.due = "2026-12-09";

    // Act
    const outcome = applyEslintMigrations({
        findings: [finding()],
        baseFindings: [finding()],
        migrations: [entry],
        today: TODAY,
    });

    // Assert
    assert.deepEqual(outcome.findings, [finding()]);
    assert.equal(outcome.statuses[0]?.pastDue, true);
});

test("a migration with no matching working finding is stale", () => {
    // Act
    const outcome = applyEslintMigrations({
        findings: [],
        baseFindings: [finding()],
        migrations: [migration()],
        today: TODAY,
    });

    // Assert
    assert.deepEqual(
        outcome.stale.map((entry) => entry.rule),
        ["house/no-boolean-flag"],
    );
});

test("a narrowed run leaves a remaining gap to a whole-scope run", () => {
    // Act
    const outcome = applyEslintMigrations({
        findings: [],
        baseFindings: [finding()],
        migrations: [migration()],
        today: TODAY,
        scope: "narrowed",
    });

    // Assert
    assert.deepEqual(
        outcome.stale,
        [],
        "a scoped run cannot prove the remaining debt is gone",
    );
});

test("a migration with no base finding is stale on a narrowed run", () => {
    // Act
    const outcome = applyEslintMigrations({
        findings: [],
        baseFindings: [],
        migrations: [migration()],
        today: TODAY,
        scope: "narrowed",
    });

    // Assert
    assert.deepEqual(
        outcome.stale.map((entry) => entry.rule),
        ["house/no-boolean-flag"],
    );
});

test("a migration with one remaining base finding is not stale", () => {
    // Arrange
    const first = finding({ line: 3 });
    const second = finding({ line: 20, text: "if (other) {" });

    // Act
    const outcome = applyEslintMigrations({
        findings: [first],
        baseFindings: [first, second],
        migrations: [migration()],
        today: TODAY,
    });

    // Assert
    assert.deepEqual(outcome.stale, []);
    assert.equal(outcome.statuses[0]?.grandfathered, 1);
});

test("two house migrations are judged independently", () => {
    // Arrange
    const flag = migration();
    const spread = migration("house/optional-spread-duplication");

    // Act
    const outcome = applyEslintMigrations({
        findings: [{ ...finding(), rule: "house/optional-spread-duplication" }],
        baseFindings: [
            finding(),
            { ...finding(), rule: "house/optional-spread-duplication" },
        ],
        migrations: [flag, spread],
        today: TODAY,
    });

    // Assert
    assert.deepEqual(
        outcome.stale.map((entry) => entry.rule),
        ["house/no-boolean-flag"],
    );
    assert.deepEqual(
        outcome.findings.map((entry) => entry.rule),
        [],
    );
});

test("a migration with grandfathered findings emits a compact notice", () => {
    // Arrange — three findings in one file, one in another.
    const base = [
        finding({ file: "src/a.mts", line: 1, text: "if (a) {" }),
        finding({ file: "src/a.mts", line: 2, text: "if (b) {" }),
        finding({ file: "src/a.mts", line: 3, text: "if (c) {" }),
        finding({ file: "src/b.mts", line: 1, text: "if (d) {" }),
    ];
    const outcome = applyEslintMigrations({
        findings: base,
        baseFindings: base,
        migrations: [migration()],
        today: TODAY,
    });

    // Act
    const notices = migrationNotices(outcome.statuses);

    // Assert
    assert.deepEqual(notices, [
        {
            kind: "migration",
            file: ".defined.json",
            message:
                "migration house/no-boolean-flag: 4 base finding(s) grandfathered in 2 file(s) — 3 in src/a.mts, 1 in src/b.mts, due 2026-12-31",
        },
    ]);
});

test("a migration that grandfathers nothing emits no notice", () => {
    // Arrange — the debt is cleared, so there is nothing to report.
    const base = [finding()];
    const outcome = applyEslintMigrations({
        findings: [],
        baseFindings: base,
        migrations: [migration()],
        today: TODAY,
    });

    // Act
    const notices = migrationNotices(outcome.statuses);

    // Assert
    assert.deepEqual(notices, []);
});

test("whitespace inside the line is not collapsed", () => {
    // Arrange — the documented ceiling: the key trims the ends only.
    const base = [finding({ text: "if (a) {" })];
    const working = [finding({ text: "if (a)  {" })];

    // Act
    const outcome = applyEslintMigrations({
        findings: working,
        baseFindings: base,
        migrations: [migration()],
        today: TODAY,
    });

    // Assert
    assert.equal(outcome.statuses[0]?.grandfathered, 0);
    assert.deepEqual(
        outcome.findings.map((entry) => findingKey(entry)),
        ["src/a.mts:house/no-boolean-flag:if (a)  {"],
    );
});
