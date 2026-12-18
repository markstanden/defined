// Tests for core/migrations.mts: staged per-file coverage floors.
// Run: node --test runtime/core/migrations.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import type { LegacyMigration } from "../lib/config.mts";
import {
    coverageGap,
    coverageMigration,
    fileFloorsForFile,
    isCoverageMigration,
    isMigrationDue,
    migrationNotice,
    migrationsForRun,
    retainedMigrations,
    staleMigrationFailure,
} from "./migrations.mts";

/** One valid coverage migration, target and deadline overridable. */
function migration(overrides: Partial<LegacyMigration> = {}): LegacyMigration {
    return {
        rule: "coverage.fileMinimums.line",
        from: 80,
        to: 97,
        owner: "mark",
        ticket: "#123",
        due: "2026-12-31",
        ...overrides,
    };
}

test("migrationsForRun scopes retention and notices to the owned rules", () => {
    // Arrange — a mixed base list; the working config drops both.
    const effective = [
        migration(),
        migration({
            rule: "defined/adapter-surface",
            from: "off",
            to: "on",
        }),
    ];

    // Act
    const result = migrationsForRun({
        effective,
        workingConfig: { version: "test" },
        owned: isCoverageMigration,
    });

    // Assert — only the coverage rule is retired; the purity rule is untouched.
    assert.equal(result.migrations, undefined);
    assert.deepEqual(
        result.notices.map((notice) => notice.message),
        [
            "retired migration coverage.fileMinimums.line in the working .defined.json — the base revision still carries it until merge",
        ],
    );
});

test("migrationsForRun defaults to owning every rule", () => {
    // Arrange
    const effective = [migration()];

    // Act
    const result = migrationsForRun({
        effective,
        workingConfig: {
            version: "test",
            legacyCodebase: { migrations: effective },
        },
    });

    // Assert
    assert.deepEqual(result.migrations, effective);
    assert.equal(result.retirement, "");
    assert.deepEqual(result.notices, []);
});

// Why use multi-statement-act here: one behaviour (the metric lookup), with the
// failing assertion naming the metric it asked for.
test("coverageMigration finds only the matching per-file metric", () => {
    // Arrange
    const migrations = [
        migration(),
        migration({ rule: "coverage.fileMinimums.branch", from: 60, to: 90 }),
    ];

    // Act & Assert
    assert.equal(
        coverageMigration({ migrations, metric: "line" })?.rule,
        "coverage.fileMinimums.line",
    );
    assert.equal(coverageMigration({ migrations, metric: "branch" })?.to, 90);
    assert.equal(
        coverageMigration({ migrations, metric: "function" }),
        undefined,
    );
});

test("retainedMigrations drops a migration the working config omits", () => {
    // Arrange
    const effective = [migration()];

    // Act
    const retained = retainedMigrations({
        effective,
        working: [],
        workingPresent: true,
    });

    // Assert
    assert.equal(retained, undefined);
});

test("retainedMigrations keeps a migration the working config declares", () => {
    // Arrange
    const effective = [migration()];

    // Act
    const retained = retainedMigrations({
        effective,
        working: [migration()],
        workingPresent: true,
    });

    // Assert
    assert.deepEqual(retained, [migration()]);
});

test("retainedMigrations keeps the effective list when the working config is absent", () => {
    // Arrange
    const effective = [migration()];

    // Act
    const retained = retainedMigrations({
        effective,
        working: undefined,
        workingPresent: false,
    });

    // Assert
    assert.equal(retained, effective);
});

test("retainedMigrations keeps only the rules the working config still declares", () => {
    // Arrange
    const line = migration();
    const branch = migration({
        rule: "coverage.fileMinimums.branch",
        from: 60,
        to: 90,
    });

    // Act
    const retained = retainedMigrations({
        effective: [line, branch],
        working: [branch],
        workingPresent: true,
    });

    // Assert
    assert.deepEqual(retained, [branch]);
});

// Why use multi-statement-act here: one behaviour (no effective migration list)
// with the empty and absent forms both named.
test("retainedMigrations returns undefined when there are no effective migrations", () => {
    // Act & Assert
    assert.equal(
        retainedMigrations({
            effective: [],
            working: [],
            workingPresent: true,
        }),
        undefined,
    );
    assert.equal(
        retainedMigrations({
            effective: undefined,
            working: [],
            workingPresent: false,
        }),
        undefined,
    );
});

test("fileFloorsForFile applies a target with no declared floor", () => {
    // Act — the migration adds a branch floor the config never declared.
    const floors = fileFloorsForFile({
        minimums: { line: 80 },
        declared: undefined,
        migrations: [
            migration({
                rule: "coverage.fileMinimums.branch",
                from: 60,
                to: 90,
            }),
        ],
        isLegacyFile: false,
        today: "2026-12-10",
    });

    // Assert
    assert.deepEqual(floors, { line: 80, branch: 90 });
});

test("coverageGap is undefined when no migration covers the metric", () => {
    // Act
    const gap = coverageGap({
        migrations: [migration()],
        metric: "branch",
        minimums: { line: 80 },
        files: [],
        hit: () => 0,
        found: () => 0,
    });

    // Assert
    assert.equal(gap, undefined);
});

// Why use multi-statement-act here: one behaviour (the due-date boundary) with
// the two sides of the boundary named by their dates.
test("isMigrationDue treats the due date as the last valid day", () => {
    // Act & Assert
    assert.equal(
        isMigrationDue({ due: "2026-12-31", today: "2026-12-31" }),
        false,
    );
    assert.equal(
        isMigrationDue({ due: "2026-12-31", today: "2027-01-01" }),
        true,
    );
});

test("fileFloorsForFile leaves an unmigrated floor untouched", () => {
    // Act
    const floors = fileFloorsForFile({
        minimums: { line: 90, branch: 80 },
        declared: undefined,
        migrations: undefined,
        isLegacyFile: true,
        today: "2026-12-10",
    });

    // Assert
    assert.deepEqual(floors, { line: 90, branch: 80 });
});

test("fileFloorsForFile keeps a base file on the from floor before due", () => {
    // Act
    const floors = fileFloorsForFile({
        minimums: { line: 80 },
        declared: undefined,
        migrations: [migration()],
        isLegacyFile: true,
        today: "2026-12-10",
    });

    // Assert
    assert.deepEqual(floors, { line: 80 });
});

test("fileFloorsForFile puts a new file on the target immediately", () => {
    // Act
    const floors = fileFloorsForFile({
        minimums: { line: 80 },
        declared: undefined,
        migrations: [migration()],
        isLegacyFile: false,
        today: "2026-12-10",
    });

    // Assert
    assert.deepEqual(floors, { line: 97 });
});

test("fileFloorsForFile puts every file on the target after due", () => {
    // Act
    const floors = fileFloorsForFile({
        minimums: { line: 80 },
        declared: undefined,
        migrations: [migration()],
        isLegacyFile: true,
        today: "2027-01-01",
    });

    // Assert
    assert.deepEqual(floors, { line: 97 });
});

test("fileFloorsForFile never lowers a declared floor", () => {
    // Act
    const floors = fileFloorsForFile({
        minimums: { line: 98 },
        declared: { line: 98 },
        migrations: [migration()],
        isLegacyFile: true,
        today: "2026-12-10",
    });

    // Assert
    assert.deepEqual(floors, { line: 98 });
});

test("fileFloorsForFile applies a branch migration", () => {
    // Act
    const floors = fileFloorsForFile({
        minimums: { line: 80, branch: 60 },
        declared: undefined,
        migrations: [
            migration({
                rule: "coverage.fileMinimums.branch",
                from: 60,
                to: 90,
            }),
        ],
        isLegacyFile: false,
        today: "2026-12-10",
    });

    // Assert
    assert.deepEqual(floors, { line: 80, branch: 90 });
});

test("coverageGap counts base files below the target", () => {
    // Arrange — a legacy 70% file, a new 70% file and a legacy 98% file.
    const rows = [
        { file: "old-low.ts", hit: 7, found: 10, isLegacyFile: true },
        { file: "new-low.ts", hit: 7, found: 10, isLegacyFile: false },
        { file: "old-high.ts", hit: 98, found: 100, isLegacyFile: true },
    ];

    // Act
    const gap = coverageGap({
        migrations: [migration()],
        metric: "line",
        minimums: { line: 80 },
        files: rows,
        hit: (file) => rows.find((row) => row.file === file)?.hit ?? 0,
        found: (file) => rows.find((row) => row.file === file)?.found ?? 0,
    });

    // Assert — only the legacy file counts; the new file is not grandfathered.
    assert.equal(gap?.remaining, 1);
    assert.equal(gap?.target, 97);
});

test("fileFloorsForFile grandfathers a base file below the house default", () => {
    // Arrange — the house floor is 100 and the migration stages 90 -> 100.
    const config = {
        minimums: { line: 100 },
        declared: undefined,
        migrations: [migration({ from: 90, to: 100 })],
        today: "2026-12-10",
    };

    // Act
    const floors = {
        legacy: fileFloorsForFile({ ...config, isLegacyFile: true }),
        fresh: fileFloorsForFile({ ...config, isLegacyFile: false }),
    };

    // Assert — the base file keeps `from`; a new file meets the target.
    assert.deepEqual([floors.legacy.line, floors.fresh.line], [90, 100]);
});

test("fileFloorsForFile keeps a declared floor above the migration's from", () => {
    // Act — the config declares 90; the migration raises 80 -> 100.
    const floors = fileFloorsForFile({
        minimums: { line: 90 },
        declared: { line: 90 },
        migrations: [migration({ from: 80, to: 100 })],
        isLegacyFile: true,
        today: "2026-12-10",
    });

    // Assert
    assert.deepEqual(floors, { line: 90 });
});

test("fileFloorsForFile keeps a new file on the house default above a lower target", () => {
    // Act — a migration to 97 under the house 100 default.
    const floors = fileFloorsForFile({
        minimums: { line: 100 },
        declared: undefined,
        migrations: [migration()],
        isLegacyFile: false,
        today: "2026-12-10",
    });

    // Assert — the staged value never undercuts the floor.
    assert.deepEqual(floors, { line: 100 });
});

test("coverageGap reports zero when the migration is stale", () => {
    // Arrange — every base file already meets the target.
    const rows = [{ file: "old.ts", hit: 99, found: 100, isLegacyFile: true }];

    // Act
    const gap = coverageGap({
        migrations: [migration()],
        metric: "line",
        minimums: { line: 80 },
        files: rows,
        hit: () => 99,
        found: () => 100,
    });

    // Assert
    assert.equal(gap?.remaining, 0);
});

test("migrationNotice names the remaining count and deadline", () => {
    // Arrange
    const gap = {
        migration: migration(),
        metric: "line" as const,
        target: 97,
        remaining: 3,
    };

    // Act
    const notice = migrationNotice({ gap, today: "2026-12-10" });

    // Assert
    assert.match(notice, /3 base file\(s\) below the 97% target/u);
    assert.match(notice, /due 2026-12-31/u);
    assert.doesNotMatch(notice, /past due/u);
});

test("staleMigrationFailure names the working report and the removal target", () => {
    // Arrange — every base file in the working report met the target.
    const gap = {
        migration: migration(),
        metric: "line" as const,
        target: 97,
        remaining: 0,
    };

    // Act
    const result = staleMigrationFailure({
        prefix: "node-coverage",
        gaps: [gap],
    });

    // Assert
    assert.equal(result?.status, "fail");
    assert.equal(
        result?.notice,
        "node-coverage: stale migration: coverage.fileMinimums.line — the working report has no base file below the target",
    );
    assert.equal(
        result?.errors?.[0]?.message,
        "stale migration coverage.fileMinimums.line: the working report has no base file below the 97% target — remove it from .defined.json",
    );
});

test("migrationNotice says when the deadline has passed", () => {
    // Arrange
    const gap = {
        migration: migration(),
        metric: "line" as const,
        target: 97,
        remaining: 3,
    };

    // Act
    const notice = migrationNotice({ gap, today: "2027-01-01" });

    // Assert
    assert.match(notice, /past due/u);
});
