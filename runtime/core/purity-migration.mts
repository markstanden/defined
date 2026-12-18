// core/purity-migration.mts — which migrations the purity step stages.
//
// The per-finding engine (key, per-key counts, due date, staleness) is shared
// with the eslint step in `finding-migrations.mts`; this module owns only the
// purity-rule selection, so a house or coverage migration never grandfathers a
// purity finding. See the engine's header for the key and the ratchet rules.

import type { LegacyMigration } from "../lib/config.mts";

/**
 * The purity rules a `legacyCodebase` entry may stage. A rule is staged by
 * finding, never by file: `pureModules`, the effect frontier and the boundary
 * rules are declarative and adopt whole.
 */
const PURITY_MIGRATION_RULES: ReadonlySet<string> = new Set([
    "defined/effect-adapter",
    "defined/adapter-surface",
]);

/**
 * The `legacyCodebase` entries that stage a purity rule.
 *
 * @param migrations The effective migrations.
 * @returns The purity entries, in declared order.
 */
export function purityMigrations(
    migrations: readonly LegacyMigration[] | undefined,
): LegacyMigration[] {
    return (migrations ?? []).filter((migration) =>
        PURITY_MIGRATION_RULES.has(migration.rule),
    );
}

/** Whether a migration rule belongs to the purity step. */
export function isPurityMigration(rule: string): boolean {
    return PURITY_MIGRATION_RULES.has(rule);
}
