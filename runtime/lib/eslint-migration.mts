// lib/eslint-migration.mts — the per-finding legacy set for house ESLint rules.
//
// An ESLint finding is a line of code, not a place: a base flag in `src/a.mts`
// must not exempt a new flag beside it. The eslint step therefore lints the
// materialised base tree with the same baked config, derives a key per finding
// (`path:rule:<trimmed source line>`) with a count per key, and filters the
// working run through it. A key present at the base — counted per key, and not
// past its migration's due date — is grandfathered up to its base count; a new
// key, a count above the base count, or a rule with no base key fails. The key
// is the code text an agent greps, so an insertion or a re-indent above a
// finding does not un-grandfather it; editing the finding's own line does.
//
// On a whole-scope run, a migration with no matching working finding is stale
// and must be removed; a narrowed `scan --files` run can only judge whether the
// base still has the rule's findings.
//
// This module is pure: the step supplies both finding lists and the run's date.
// Missing owner/ticket/due and the `off`/`on` shape are rejected by the config
// schema before a step runs.

import type { LegacyMigration } from "./config.mts";
import { isMigrationDue } from "./migrations.mts";
import type { StepNotice } from "./step-result.mts";

/** The code text and rule that identify one finding across base and working. */
export interface LocatedFinding {
    /** Repo-relative path. */
    file: string;
    /** 1-based line, for display only; never part of the key. */
    line: number;
    /** 1-based column, for display only; never part of the key. */
    column: number;
    /** The ESLint rule id. */
    rule: string;
    /** The tool's message; carried for the caller, not part of the key. */
    message: string;
    /** The finding's full source line; the key trims it, the display may shorten it. */
    text: string;
}

/** The migration prefix the eslint step owns. */
const HOUSE_RULE_PREFIX = "house/";

/**
 * The stable identity of one finding.
 *
 * The source line is trimmed and nothing else: no symbol resolution, no hash,
 * no whitespace collapse. Truncate the display, never the key — a truncated
 * identity reintroduces collisions on long lines.
 *
 * @returns `path:rule:<trimmed source line>`.
 */
export function findingKey({ file, rule, text }: LocatedFinding): string {
    return `${file}:${rule}:${text.trim()}`;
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

/** Grandfathered findings in one file, for the run notice. */
export interface FileCount {
    /** Repo-relative path. */
    readonly file: string;
    /** Findings grandfathered in this file. */
    readonly count: number;
}

/** One migration's effect on this run. */
export interface EslintMigrationStatus {
    /** The declared migration. */
    readonly migration: LegacyMigration;
    /** Base findings for this rule, whether or not they remain. */
    readonly base: number;
    /** Working findings this run grandfathered. */
    readonly grandfathered: number;
    /** The grandfathered findings per file, in first-seen order. */
    readonly files: readonly FileCount[];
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

/** The base count for each key of one rule. */
function baseCountsForRule({
    baseFindings,
    rule,
}: {
    baseFindings: readonly LocatedFinding[];
    rule: string;
}): Map<string, number> {
    const counts = new Map<string, number>();
    for (const finding of baseFindings) {
        if (finding.rule !== rule) {
            continue;
        }
        const key = findingKey(finding);
        counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
}

/** One rule's budget, consumption and report counts for this run. */
interface RuleBudget {
    readonly migration: LegacyMigration;
    /** Remaining grandfathers per key, decremented as findings are matched. */
    readonly remaining: Map<string, number>;
    /** The base finding total, before consumption. */
    base: number;
    grandfathered: number;
    readonly files: Map<string, number>;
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
        entries.map((migration) => {
            const remaining = baseCountsForRule({
                baseFindings,
                rule: migration.rule,
            });
            const budget: RuleBudget = {
                migration,
                remaining,
                base: [...remaining.values()].reduce(
                    (total, count) => total + count,
                    0,
                ),
                grandfathered: 0,
                files: new Map(),
            };
            return [migration.rule, budget];
        }),
    );
    const kept: LocatedFinding[] = [];
    for (const finding of findings) {
        const budget = byRule.get(finding.rule);
        if (budget === undefined) {
            kept.push(finding);
            continue;
        }
        const key = findingKey(finding);
        const allowance = budget.remaining.get(key) ?? 0;
        if (
            !isMigrationDue({ due: budget.migration.due, today }) &&
            allowance > 0
        ) {
            budget.remaining.set(key, allowance - 1);
            budget.grandfathered += 1;
            budget.files.set(
                finding.file,
                (budget.files.get(finding.file) ?? 0) + 1,
            );
            continue;
        }
        kept.push(finding);
    }
    const statuses = [...byRule.values()].map((budget) => ({
        migration: budget.migration,
        base: budget.base,
        grandfathered: budget.grandfathered,
        files: [...budget.files.entries()].map(([file, count]) => ({
            file,
            count,
        })),
        pastDue: isMigrationDue({ due: budget.migration.due, today }),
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
 * One advisory notice per migration still grandfathering findings: the debt per
 * file, so the compact line names where it sits rather than a bare total. A
 * migration with nothing grandfathered stays silent; a stale or past-due
 * migration is a finding, not a notice.
 *
 * @param statuses The run's per-migration statuses.
 * @returns The notices to lift into the report, empty when none is needed.
 */
export function migrationNotices(
    statuses: readonly EslintMigrationStatus[],
): StepNotice[] {
    return statuses
        .filter((status) => status.grandfathered > 0)
        .map((status) => {
            const files = status.files
                .map((entry) => `${entry.count} in ${entry.file}`)
                .join(", ");
            return {
                kind: "migration" as const,
                file: ".defined.json",
                message: `migration ${status.migration.rule}: ${status.grandfathered} base finding(s) grandfathered in ${status.files.length} file(s) — ${files}, due ${status.migration.due}`,
            };
        });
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
        .map((status) => {
            return `migration ${status.migration.rule}: ${status.grandfathered} base finding(s) grandfathered, due ${status.migration.due}${
                status.pastDue ? " (past due: nothing is grandfathered)" : ""
            }`;
        })
        .join("; ");
}
