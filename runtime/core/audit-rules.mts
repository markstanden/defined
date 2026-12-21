// core/audit-rules.mts — the canon audit rule ids and their report order.
//
// One home shared by the audit renderer and the `explain` catalogue.

/** The canon audit rule ids, in the order `docs/defined/audit.md` lists them. */
export const AUDIT_RULE_IDS: readonly string[] = [
    "audit/config-weakening",
    "audit/coverage-exclusion",
    "audit/legacy-migration",
    "audit/sonar-exclusion",
    "audit/suppression-marker",
    "audit/skip-or-focus",
    "audit/purity-undeclared",
    "audit/undeclared-file",
    "audit/declaration-error",
    "audit/config-invalid",
];
