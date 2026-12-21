// core/audit-declarations.mts — file-level purity declarations for `audit`.
//
// Resolves the purity policy over the gated files and reports per-file roles,
// policy errors and undeclared non-test JS/TS files. Pure: no filesystem reads.

import type { DefinedConfig, PurityConfig } from "../lib/config.mts";
import { hasJsTsExtension, isTestFile } from "./js-files.mts";
import {
    compareStrings,
    selectLayers,
    selectPurityPolicy,
    type PurityPolicy,
} from "./purity.mts";
import type { Diagnostic } from "./report.mts";

const CONFIG_FILE = ".defined.json";

/** The declaration roles a non-test JS/TS file can carry. */
export type DeclarationRole =
    "pure" | "adapter" | "frontier" | "cqs" | "undeclared";

/** One file's resolved purity roles. */
export interface FileRoles {
    /** Repo-relative path. */
    path: string;
    /** Every role the file carries; `["undeclared"]` when none select it. */
    roles: DeclarationRole[];
}

/** One declared command or query target. */
export interface TargetRef {
    /** Repo-relative file holding the declaration. */
    file: string;
    /** Function or binding name. */
    name: string;
}

/** The resolved declarations block rendered under `--full`. */
export interface AuditDeclarations {
    /** Pure module paths in git order. */
    pureModules: string[];
    /** Declared command targets, sorted by file then declaration order. */
    commands: TargetRef[];
    /** Declared query targets, sorted by file then declaration order. */
    queries: TargetRef[];
    /** Adapter paths, code-unit sorted. */
    adapters: string[];
    /** Frontier paths in git order. */
    frontier: string[];
}

/** The declarations audit result: findings, per-file roles and resolved lists. */
export interface DeclarationsAudit {
    /** Policy and undeclared-file findings in file order. */
    findings: Diagnostic[];
    /** Roles for every non-test JS/TS file in the content scope. */
    roles: FileRoles[];
    /** Resolved declaration lists. */
    declarations: AuditDeclarations;
}

function emptyDeclarations(): AuditDeclarations {
    return {
        pureModules: [],
        commands: [],
        queries: [],
        adapters: [],
        frontier: [],
    };
}

// ponytail: config/declaration findings carry file but no line; locating a
// JSON key's line robustly is not worth the complexity — upgrade only if
// line-accurate config diagnostics become a requirement.
function finding({
    rule,
    message,
    file,
}: {
    rule: string;
    message: string;
    file: string;
}): Diagnostic {
    return { check: "audit", kind: "finding", rule, message, file };
}

function declarationError(error: unknown): Diagnostic {
    return finding({
        rule: "audit/declaration-error",
        message: (error as Error).message,
        file: CONFIG_FILE,
    });
}

function resolvePolicy({
    purity,
    files,
    allFiles,
}: {
    purity: PurityConfig;
    files: readonly string[];
    allFiles: readonly string[];
}): { findings: Diagnostic[]; policy?: PurityPolicy } {
    const findings: Diagnostic[] = [];
    let policy: PurityPolicy | undefined;
    try {
        policy = selectPurityPolicy({
            config: purity,
            files: [...files],
            allFiles: [...allFiles],
        });
    } catch (error) {
        findings.push(declarationError(error));
    }
    try {
        selectLayers({
            config: purity,
            files: [...files],
            allFiles: [...allFiles],
        });
    } catch (error) {
        findings.push(declarationError(error));
    }
    if (findings.length > 0 || policy === undefined) {
        return { findings };
    }
    return { findings, policy };
}

function flattenTargets({
    cqs,
    role,
}: {
    cqs: PurityPolicy["cqs"];
    role: "commands" | "queries";
}): TargetRef[] {
    return Object.keys(cqs)
        .sort(compareStrings)
        .flatMap((file) => cqs[file]![role].map((name) => ({ file, name })));
}

function declarationsFor(policy: PurityPolicy): AuditDeclarations {
    return {
        pureModules: [...policy.pure],
        commands: flattenTargets({ cqs: policy.cqs, role: "commands" }),
        queries: flattenTargets({ cqs: policy.cqs, role: "queries" }),
        adapters: Object.keys(policy.effects?.allow ?? {}).sort(compareStrings),
        frontier: [...(policy.effects?.scope ?? [])],
    };
}

function rolesFor({
    file,
    policy,
}: {
    file: string;
    policy: PurityPolicy;
}): DeclarationRole[] {
    const roles: DeclarationRole[] = [];
    if (policy.pure.includes(file)) {
        roles.push("pure");
    }
    const effects = policy.effects;
    if (effects !== undefined && Object.hasOwn(effects.allow, file)) {
        roles.push("adapter");
    }
    if (effects !== undefined && effects.scope.includes(file)) {
        roles.push("frontier");
    }
    if (Object.hasOwn(policy.cqs, file)) {
        roles.push("cqs");
    }
    if (roles.length === 0) {
        roles.push("undeclared");
    }
    return roles;
}

/**
 * Audit purity declarations: resolve the policy, report policy errors and
 * undeclared files, and list each non-test JS/TS file's roles.
 *
 * @param input The loaded config, gated content scope and full inventory.
 * @param input.config The validated `.defined.json` config.
 * @param input.files Content-scope files judged by purity.
 * @param input.allFiles Whole git inventory, for out-of-scope diagnostics.
 * @returns Findings, roles and resolved declaration lists.
 */
export function auditDeclarations({
    config,
    files,
    allFiles,
}: {
    config: DefinedConfig;
    files: readonly string[];
    allFiles: readonly string[];
}): DeclarationsAudit {
    if (config.purity === undefined) {
        return {
            findings: [
                finding({
                    rule: "audit/purity-undeclared",
                    message: "no purity policy declared in .defined.json",
                    file: CONFIG_FILE,
                }),
            ],
            roles: [],
            declarations: emptyDeclarations(),
        };
    }
    const resolved = resolvePolicy({
        purity: config.purity,
        files,
        allFiles,
    });
    if (resolved.policy === undefined) {
        return {
            findings: resolved.findings,
            roles: [],
            declarations: emptyDeclarations(),
        };
    }
    const policy = resolved.policy;
    const jsFiles = [
        ...new Set(
            files.filter(
                (file) => hasJsTsExtension({ file }) && !isTestFile({ file }),
            ),
        ),
    ];
    const roles: FileRoles[] = [];
    const findings: Diagnostic[] = [];
    for (const file of jsFiles) {
        const fileRoles = rolesFor({ file, policy });
        roles.push({ path: file, roles: fileRoles });
        if (fileRoles.includes("undeclared")) {
            findings.push(
                finding({
                    rule: "audit/undeclared-file",
                    message: `undeclared file: ${file} is not selected by any purity declaration`,
                    file,
                }),
            );
        }
    }
    return { findings, roles, declarations: declarationsFor(policy) };
}
