// lib/migrations.mts — apply a staged coverage migration to per-file floors.
//
// A migration stages a raise to a stricter standard. New files meet the target
// from day one; a file present at the base revision keeps the lower `from` floor
// until the due date, then the target applies to every file. The migration is
// the promise, not an allowance: the gate reports the remaining base files and
// treats a migration with no gap left as stale.

import type { CoverageMinimums, LegacyMigration } from "./config.mts";
import { failed, type StepResult } from "./step-result.mts";

/** The per-file coverage metrics a migration can stage. */
export const COVERAGE_METRICS = ["line", "branch", "function"] as const;

/** One per-file coverage metric. */
export type CoverageMetric = (typeof COVERAGE_METRICS)[number];

/**
 * The migration staging one per-file coverage metric, or undefined.
 *
 * @param input The declared migrations and the metric to find.
 * @param input.migrations The effective migrations, base and stricter working.
 * @param input.metric The coverage metric.
 * @returns The matching migration, or undefined.
 */
export function coverageMigration({
    migrations,
    metric,
}: {
    migrations: readonly LegacyMigration[] | undefined;
    metric: CoverageMetric;
}): LegacyMigration | undefined {
    return migrations?.find(
        (migration) => migration.rule === `coverage.fileMinimums.${metric}`,
    );
}

/**
 * Whether a migration's due date has passed. The due date itself is the last
 * valid day; the target applies to every file from the next day.
 *
 * @param input The ISO due date and the run's ISO date.
 * @param input.due `YYYY-MM-DD` the migration must be gone by.
 * @param input.today `YYYY-MM-DD` the gate is running.
 * @returns True when `today` is after `due`.
 */
export function isMigrationDue({
    due,
    today,
}: {
    due: string;
    today: string;
}): boolean {
    return today > due;
}

/** The stricter of a migration target and a declared floor. */
function stricter(target: number, declared: number | undefined): number {
    return Math.max(target, declared ?? 0);
}

/**
 * One file's effective coverage minimums under the staged migrations.
 *
 * @param input The declared minimums, migrations, base-file status and date.
 * @param input.minimums The floor before migrations.
 * @param input.migrations The effective migrations.
 * @param input.isLegacyFile Whether the file existed at the base revision.
 * @param input.today `YYYY-MM-DD` the gate is running.
 * @returns The minimums this file must meet.
 */
export function fileFloorsForFile({
    minimums,
    migrations,
    isLegacyFile,
    today,
}: {
    minimums: CoverageMinimums;
    migrations: readonly LegacyMigration[] | undefined;
    isLegacyFile: boolean;
    today: string;
}): CoverageMinimums {
    const floors: CoverageMinimums = { ...minimums };
    for (const metric of COVERAGE_METRICS) {
        const migration = coverageMigration({ migrations, metric });
        if (migration === undefined) {
            continue;
        }
        const target = stricter(Number(migration.to), minimums[metric]);
        const legacy = stricter(Number(migration.from), minimums[metric]);
        const due = isMigrationDue({ due: migration.due, today });
        if (!isLegacyFile || due) {
            floors[metric] = target;
        } else {
            floors[metric] = legacy;
        }
    }
    return floors;
}

/** One metric's migration and how many base files are still below its target. */
export interface MigrationGap {
    /** The declared migration. */
    readonly migration: LegacyMigration;
    /** The metric it stages. */
    readonly metric: CoverageMetric;
    /** The target every file must meet (never below a declared floor). */
    readonly target: number;
    /** Base files in the report still below the target. */
    readonly remaining: number;
}

/**
 * The remaining gap for one metric: base files below the target. A gap of zero
 * is a stale migration; the caller reports it rather than leaving it as
 * decoration.
 *
 * @param input The declared migrations, metric, base-file test and report rows.
 * @param input.migrations The effective migrations.
 * @param input.metric The coverage metric.
 * @param input.minimums The declared per-file minimums.
 * @param input.files The report's files, with `isLegacyFile` already resolved.
 * @param input.hit The file's hit count for the metric.
 * @param input.found The file's found count for the metric.
 * @returns The gap, or undefined when no migration covers the metric.
 */
export function coverageGap({
    migrations,
    metric,
    minimums,
    files,
    hit,
    found,
}: {
    migrations: readonly LegacyMigration[] | undefined;
    metric: CoverageMetric;
    minimums: CoverageMinimums;
    files: readonly { file: string; isLegacyFile: boolean }[];
    hit: (file: string) => number;
    found: (file: string) => number;
}): MigrationGap | undefined {
    const migration = coverageMigration({ migrations, metric });
    if (migration === undefined) {
        return undefined;
    }
    const target = stricter(Number(migration.to), minimums[metric]);
    const remaining = files.filter((file) => {
        if (!file.isLegacyFile) {
            return false;
        }
        const total = found(file.file);
        return total > 0 && hit(file.file) * 100 < target * total;
    }).length;
    return { migration, metric, target, remaining };
}

/** One report file, exposed to the migration gap by metric. */
export interface MigrationFile {
    /** Repo-relative path. */
    readonly file: string;
    /** Whether the path existed at the base revision. */
    readonly isLegacyFile: boolean;
    /** The file's hit count for a metric. */
    readonly hit: (metric: CoverageMetric) => number;
    /** The file's found count for a metric. */
    readonly found: (metric: CoverageMetric) => number;
}

/**
 * Every coverage migration's gap over one report.
 *
 * @param input The migrations, declared floors and report rows.
 * @param input.migrations The effective migrations.
 * @param input.minimums The declared per-file minimums.
 * @param input.files The report's files with their metric counters.
 * @returns One gap per migrated metric, in metric order.
 */
export function migrationGaps({
    migrations,
    minimums,
    files,
}: {
    migrations: readonly LegacyMigration[] | undefined;
    minimums: CoverageMinimums;
    files: readonly MigrationFile[];
}): MigrationGap[] {
    const byFile = new Map(files.map((file) => [file.file, file]));
    return COVERAGE_METRICS.flatMap((metric) => {
        const gap = coverageGap({
            migrations,
            metric,
            minimums,
            files,
            hit: (file) => byFile.get(file)!.hit(metric),
            found: (file) => byFile.get(file)!.found(metric),
        });
        return gap === undefined ? [] : [gap];
    });
}

/**
 * One migration's run notice: target, remaining base files and deadline.
 *
 * @param root0 the parameter object
 * @param root0.gap The metric's gap.
 * @param root0.today The run's ISO date.
 * @returns A compact notice fragment.
 */
export function migrationNotice({
    gap,
    today,
}: {
    gap: MigrationGap;
    today: string;
}): string {
    const due = isMigrationDue({ due: gap.migration.due, today });
    return `migration ${gap.migration.rule}: ${gap.remaining} base file(s) below the ${gap.target}% target, due ${gap.migration.due}${
        due ? " (past due: the target applies to every file)" : ""
    }`;
}

/** Append every migration's run notice to a step notice. */
export function migrationSuffix({
    gaps,
    today,
}: {
    gaps: readonly MigrationGap[];
    today: string;
}): string {
    return gaps.length === 0
        ? ""
        : `; ${gaps.map((gap) => migrationNotice({ gap, today })).join("; ")}`;
}

/**
 * Fail a migration that has no base file left below its target.
 *
 * @param root0 the parameter object
 * @param root0.prefix The step name for the notice (`node-coverage`).
 * @param root0.gaps Every migration's gap.
 * @returns The failure, or null when every migration still has a gap.
 */
export function staleMigrationFailure({
    prefix,
    gaps,
}: {
    prefix: string;
    gaps: readonly MigrationGap[];
}): StepResult | null {
    const stale = gaps.filter((gap) => gap.remaining === 0);
    return stale.length === 0
        ? null
        : failed({
              notice: `${prefix}: stale migration: ${stale
                  .map((gap) => gap.migration.rule)
                  .join(", ")} — no base file is below the target`,
              errors: stale.map((gap) => ({
                  kind: "finding" as const,
                  file: ".defined.json",
                  line: 0,
                  column: 0,
                  rule: "legacyCodebase",
                  message: `stale migration ${gap.migration.rule}: no base file is below the ${gap.target}% target — remove it`,
              })),
          });
}
