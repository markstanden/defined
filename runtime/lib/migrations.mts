// lib/migrations.mts — apply a staged coverage migration to per-file floors.
//
// A migration stages a raise to a stricter standard. New files meet the target
// from day one; a file present at the base revision keeps the lower `from` floor
// until the due date, then the target applies to every file. The migration is
// the promise, not an allowance: the gate reports the remaining base files and
// treats a migration with no gap left as stale.

import type {
    CoverageMinimums,
    DefinedConfig,
    LegacyMigration,
} from "./config.mts";
import {
    failed,
    type StepNotice,
    type StepResult,
} from "../core/step-result.mts";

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
 * The migrations a run keeps. A migration the effective list still carries but
 * the working config no longer declares has been retired on this branch, so it
 * stages no floor and cannot fail as stale. An absent working config is not a
 * retirement signal: a broken checkout must not silently drop the base promise.
 *
 * @param input The effective migrations, the working ones and file presence.
 * @param input.effective The merged base + working migrations for this run.
 * @param input.working The working config's declared migrations, if any.
 * @param input.workingPresent Whether the working `.defined.json` exists.
 * @returns The migrations the working config still declares, or undefined when
 *   none survive or none were effective.
 */
export function retainedMigrations({
    effective,
    working,
    workingPresent,
}: {
    effective: readonly LegacyMigration[] | undefined;
    working: readonly LegacyMigration[] | undefined;
    workingPresent: boolean;
}): readonly LegacyMigration[] | undefined {
    if (effective === undefined || effective.length === 0) {
        return undefined;
    }
    if (!workingPresent) {
        return effective;
    }
    const declared = new Set((working ?? []).map((entry) => entry.rule));
    const retained = effective.filter((entry) => declared.has(entry.rule));
    return retained.length === 0 ? undefined : retained;
}

/**
 * The advisory notices for migrations a branch has retired: effective entries
 * the working config no longer declares. An absent working config retires
 * nothing, because its retained list is the effective list.
 *
 * @param input The effective migrations and the ones retained for this run.
 * @param input.effective The merged base + working migrations.
 * @param input.retained The migrations the working config still declares.
 * @returns One migration notice per retired rule.
 */
export function retirementNotices({
    effective,
    retained,
}: {
    effective: readonly LegacyMigration[] | undefined;
    retained: readonly LegacyMigration[] | undefined;
}): StepNotice[] {
    const kept = new Set((retained ?? []).map((entry) => entry.rule));
    return (effective ?? [])
        .filter((entry) => !kept.has(entry.rule))
        .map((entry) => ({
            kind: "migration" as const,
            file: ".defined.json",
            message: `retired migration ${entry.rule} in the working .defined.json — the base revision still carries it until merge`,
        }));
}

/**
 * One run's retained migrations plus the notices naming any retired rule. Reads
 * the working config so an absent file keeps the effective set: a broken
 * checkout is not a retirement.
 *
 * @param input The effective migrations and the loaded working config.
 * @param input.effective The merged base + working migrations.
 * @param input.workingConfig The working config, or undefined when absent.
 * @param input.owned The rules this step owns; other rules are ignored.
 * @returns The migrations still declared by the working config, the step-notice
 *   suffix for retirements, and the advisory notices the report lifts.
 */
export function migrationsForRun({
    effective,
    workingConfig,
    owned = () => true,
}: {
    effective: readonly LegacyMigration[] | undefined;
    workingConfig: DefinedConfig | undefined;
    /** The rules this step owns; other rules are neither retained nor retired. */
    owned?: (rule: string) => boolean;
}): {
    migrations: readonly LegacyMigration[] | undefined;
    retirement: string;
    notices: readonly StepNotice[];
} {
    const mine = (list: readonly LegacyMigration[] | undefined) =>
        list?.filter((entry) => owned(entry.rule));
    const migrations = retainedMigrations({
        effective: mine(effective),
        working: mine(workingConfig?.legacyCodebase?.migrations),
        workingPresent: workingConfig !== undefined,
    });
    const notices = retirementNotices({
        effective: mine(effective),
        retained: migrations,
    });
    return {
        migrations,
        retirement: notices.map((notice) => `; ${notice.message}`).join(""),
        notices,
    };
}

/** Whether a migration rule belongs to the coverage steps. */
export function isCoverageMigration(rule: string): boolean {
    return rule.startsWith("coverage.");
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

/** The stricter of a staged value and a floor. */
function stricter(target: number, declared: number | undefined): number {
    return Math.max(target, declared ?? 0);
}

/**
 * One file's effective coverage minimums under the staged migrations.
 *
 * @param input The declared minimums, migrations, base-file status and date.
 * @param input.minimums The floor before migrations (declared or the house
 *   default); the migration target never undercuts it.
 * @param input.declared The `fileMinimums` the config declares, if any. A
 *   migration's `from` is the grandfathered floor, so it may sit below the
 *   house default; a declared floor above `from` still wins.
 * @param input.migrations The effective migrations.
 * @param input.isLegacyFile Whether the file existed at the base revision.
 * @param input.today `YYYY-MM-DD` the gate is running.
 * @returns The minimums this file must meet.
 */
export function fileFloorsForFile({
    minimums,
    declared,
    migrations,
    isLegacyFile,
    today,
}: {
    minimums: CoverageMinimums;
    declared: CoverageMinimums | undefined;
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
        const legacy = stricter(Number(migration.from), declared?.[metric]);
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
                  .join(
                      ", ",
                  )} — the working report has no base file below the target`,
              errors: stale.map((gap) => ({
                  kind: "finding" as const,
                  file: ".defined.json",
                  line: 0,
                  column: 0,
                  rule: "legacyCodebase",
                  message: `stale migration ${gap.migration.rule}: the working report has no base file below the ${gap.target}% target — remove it from .defined.json`,
              })),
          });
}
