// lib/eslint-migration.mts — which migrations the eslint step stages.
//
// The per-finding engine (key, per-key counts, due date, staleness) is shared
// with the purity step in `finding-migrations.mts`; this module owns only the
// house-rule selection, so a coverage or purity migration never grandfathers an
// ESLint finding. See the engine's header for the key and the ratchet rules.

import type { LegacyMigration } from "./config.mts";
import {
    applyMigrations,
    migrationNotices,
    migrationStatusSuffix,
    type LocatedFinding,
    type MigrationOutcome,
    type MigrationStatus,
} from "./finding-migrations.mts";

/** The full source line and rule that identify one finding. */
export type { LocatedFinding } from "./finding-migrations.mts";

/** Grandfathered findings in one file, for the run notice. */
export type { FileCount } from "./finding-migrations.mts";

/** One migration's effect on this run. */
export type EslintMigrationStatus = MigrationStatus;

/** The result of applying the house migrations to the working findings. */
export type EslintMigrationOutcome = MigrationOutcome;

/** The stable identity of one finding: `path:rule:<trimmed source line>`. */
export { findingKey } from "./finding-migrations.mts";

/** One migration's run notices, shared with every gated step. */
export { migrationNotices, migrationStatusSuffix };

/** The migration prefix the eslint step owns. */
const HOUSE_RULE_PREFIX = "house/";

/**
 * The `legacyCodebase` entries that stage a house ESLint rule.
 *
 * @param migrations The effective migrations.
 * @returns The house-rule entries, in declared order.
 */
export function houseMigrations(
    migrations: readonly LegacyMigration[] | undefined,
): LegacyMigration[] {
    return (migrations ?? []).filter((migration) =>
        migration.rule.startsWith(HOUSE_RULE_PREFIX),
    );
}

/**
 * Apply the house migrations to one run's findings.
 *
 * @param input The working and base findings, the effective migrations and date.
 * @param input.findings Findings from the working run.
 * @param input.baseFindings Findings from the same config over the base tree.
 * @param input.migrations The effective `legacyCodebase` migrations.
 * @param input.today The run's `YYYY-MM-DD` date; the due date is inclusive.
 * @param input.scope `whole` judges a migration stale from the working findings;
 *   a narrowed `scan --files` run sees only part of the tree, so `narrowed`
 *   judges only whether the base still has the rule's findings.
 * @returns The un-grandfathered findings, per-migration counts and stale entries.
 */
export function applyEslintMigrations({
    findings,
    baseFindings,
    migrations,
    today,
    scope = "whole",
}: {
    findings: readonly LocatedFinding[];
    baseFindings: readonly LocatedFinding[];
    migrations: readonly LegacyMigration[] | undefined;
    today: string;
    scope?: "whole" | "narrowed";
}): EslintMigrationOutcome {
    return applyMigrations({
        findings,
        baseFindings,
        migrations: houseMigrations(migrations),
        today,
        scope,
    });
}
