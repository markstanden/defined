// lib/eslint-migration.mts — the per-finding legacy set for house ESLint rules.
//
// An ESLint finding is a place, not a file: a base flag in `src/a.mts` must not
// exempt a new flag beside it. The eslint step therefore lints the materialised
// base tree with the same baked config, derives a key per finding
// (`path:line:column:rule`), and filters the working run through it. A key
// present at the base — and not past its migration's due date — is
// grandfathered; a new line, a new column, a new file, or a rule with no base
// key fails. On a whole-scope run, a migration with no matching working finding
// is stale and must be removed; a narrowed `scan --files` run can only judge
// whether the base still has the rule's findings.
//
// This module is pure: the step supplies both finding lists and the run's date.
// Missing owner/ticket/due and the `off`/`on` shape are rejected by the config
// schema before a step runs.

import type { LegacyMigration } from "./config.mts";
import { isMigrationDue } from "./migrations.mts";

/** The location and rule that identify one finding across base and working. */
export interface LocatedFinding {
    /** Repo-relative path. */
    file: string;
    /** 1-based line. */
    line: number;
    /** 1-based column. */
    column: number;
    /** The ESLint rule id. */
    rule: string;
    /** The tool's message; carried for the caller, not part of the key. */
    message: string;
}

/** The migration prefix the eslint step owns. */
const HOUSE_RULE_PREFIX = "house/";

/**
 * The stable identity of one finding.
 *
 * @returns `path:line:column:rule`.
 */
export function findingKey({
    file,
    line,
    column,
    rule,
}: LocatedFinding): string {
    return `${file}:${line}:${column}:${rule}`;
}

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

/** One migration's effect on this run. */
export interface EslintMigrationStatus {
    /** The declared migration. */
    readonly migration: LegacyMigration;
    /** Base findings for this rule, whether or not they remain. */
    readonly base: number;
    /** Working findings this run grandfathered. */
    readonly grandfathered: number;
    /** True when the deadline has passed, so nothing is grandfathered. */
    readonly pastDue: boolean;
}

/** The result of applying the house migrations to the working findings. */
export interface EslintMigrationOutcome {
    /** Findings that are not grandfathered; the step fails on these. */
    readonly findings: LocatedFinding[];
    /** Per-migration counts for the run notice. */
    readonly statuses: EslintMigrationStatus[];
    /** Migrations with no remaining legacy finding; the step fails on these. */
    readonly stale: LegacyMigration[];
}

/** The base key set for one rule. */
function keysForRule({
    baseFindings,
    rule,
}: {
    baseFindings: readonly LocatedFinding[];
    rule: string;
}): Set<string> {
    return new Set(
        baseFindings
            .filter((finding) => finding.rule === rule)
            .map((finding) => findingKey(finding)),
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
    const entries = houseMigrations(migrations);
    const byRule = new Map(
        entries.map((migration) => [
            migration.rule,
            {
                migration,
                keys: keysForRule({
                    baseFindings,
                    rule: migration.rule,
                }),
                grandfathered: 0,
            },
        ]),
    );
    const kept: LocatedFinding[] = [];
    for (const finding of findings) {
        const entry = byRule.get(finding.rule);
        if (entry === undefined) {
            kept.push(finding);
            continue;
        }
        const pastDue = isMigrationDue({
            due: entry.migration.due,
            today,
        });
        if (!pastDue && entry.keys.has(findingKey(finding))) {
            entry.grandfathered += 1;
            continue;
        }
        kept.push(finding);
    }
    const statuses = [...byRule.values()].map((entry) => ({
        migration: entry.migration,
        base: entry.keys.size,
        grandfathered: entry.grandfathered,
        pastDue: isMigrationDue({ due: entry.migration.due, today }),
    }));
    return {
        findings: kept,
        statuses,
        stale: statuses
            .filter(
                (status) =>
                    status.base === 0 ||
                    (scope === "whole" && status.grandfathered === 0),
            )
            .map((status) => status.migration),
    };
}

/**
 * One line per migration for the step notice: the deadline and the count.
 *
 * @param statuses The run's per-migration statuses.
 * @returns A `; `-joined fragment, empty when no migration is declared.
 */
export function migrationStatusSuffix(
    statuses: readonly EslintMigrationStatus[],
): string {
    return statuses
        .map(
            (status) =>
                `migration ${status.migration.rule}: ${status.grandfathered} base finding(s) grandfathered, due ${status.migration.due}${
                    status.pastDue
                        ? " (past due: nothing is grandfathered)"
                        : ""
                }`,
        )
        .join("; ");
}
