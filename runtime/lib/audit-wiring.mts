// lib/audit-wiring.mts — production wiring for `defined audit`.
//
// Resolves the environment, git runner, inventory, config reader and file
// reader, then composes the pure audit core into one JSON line outcome.

import { join } from "node:path";

import { trackedFiles } from "../../lib/git.mts";
import { run } from "../../lib/proc.mts";
import { auditConfig } from "../core/audit-config.mts";
import {
    auditDeclarations,
    type AuditDeclarations,
} from "../core/audit-declarations.mts";
import {
    markerFindings,
    renderAudit,
    type AuditMode,
    type AuditScope,
} from "../core/audit.mts";
import { collectDiffScope, markerScanFiles } from "../core/audit-scope.mts";
import { isErrno } from "../core/errno.mts";
import { BaseRefError } from "../core/reflect-facts.mts";
import type { Diagnostic, Presentation } from "../core/report.mts";
import { resolveScope } from "../core/scope.mts";
import { nodeEnv, type Environment } from "./adapters/env.mts";
import { nodeFs, type FileSystem } from "./adapters/fs.mts";
import { BASE_REF_ENV } from "./base-tree.mts";
import { loadWorkingConfig } from "./config.mts";
import { isKnownTopic } from "./explain-topics.mts";

const CONFIG_FILE = ".defined.json";
const SONAR_FILE = "sonar-project.properties";
const NON_SOURCE_EXTENSIONS = [".md", ".json"] as const;

/** Injectable production seams; omitted keys use the real gate ports. */
export interface AuditDeps {
    /** Environment port, for `DEFINED_BASE_REF`. */
    env?: Environment;
    /** Git command runner. */
    runner?: typeof run;
    /** Git-scope inventory reader. */
    trackedFilesFn?: typeof trackedFiles;
    /** `.defined.json` loader for declaration resolution. */
    loadConfigFn?: typeof loadWorkingConfig;
    /** UTF-8 text reader for config, Sonar properties and source files. */
    readTextFn?: FileSystem["readText"];
    /** Environment variable naming the diff base ref. */
    baseRefEnv?: string;
    /** Rule recogniser for `defined explain` hints. */
    isKnownRuleFn?: (rule: string) => boolean;
}

/** Every audit dependency resolved to a concrete default. */
export interface ResolvedAuditDeps {
    /** Environment port. */
    env: Environment;
    /** Git command runner. */
    runner: typeof run;
    /** Git-scope inventory reader. */
    trackedFilesFn: typeof trackedFiles;
    /** `.defined.json` loader. */
    loadConfigFn: typeof loadWorkingConfig;
    /** UTF-8 text reader. */
    readTextFn: FileSystem["readText"];
    /** Environment variable naming the diff base ref. */
    baseRefEnv: string;
    /** Rule recogniser for hints. */
    isKnownRuleFn: (rule: string) => boolean;
}

/** One audit request with optional dependency overrides. */
export interface AuditRequest {
    /** The checkout to audit. */
    repoRoot: string;
    /** Which scope mode ran. */
    mode: AuditMode;
    /** Narrowed files in `files` mode. */
    files?: readonly string[];
    /** Explicit base ref in `diff` mode; `DEFINED_BASE_REF`, else `origin/HEAD`. */
    base?: string;
    /** Presentation: `min` or `full`. */
    presentation: Presentation;
    /** Injectable effects; production passes none. */
    deps?: AuditDeps;
}

/** The total result of rendering an audit report. */
export type AuditOutcome =
    | { kind: "ok"; line: string }
    | { kind: "usage-error"; message: string }
    | { kind: "failure"; message: string };

/**
 * Resolve injectable deps with production defaults.
 *
 * @param deps Partial injectable deps; defaults to {}.
 * @returns The deps with every production seam filled.
 */
export function resolveAuditDeps(deps: AuditDeps = {}): ResolvedAuditDeps {
    const env = deps.env ?? nodeEnv;
    return {
        env,
        runner: deps.runner ?? run,
        trackedFilesFn: deps.trackedFilesFn ?? trackedFiles,
        loadConfigFn: deps.loadConfigFn ?? loadWorkingConfig,
        readTextFn: deps.readTextFn ?? nodeFs.readText,
        baseRefEnv: deps.baseRefEnv ?? BASE_REF_ENV,
        isKnownRuleFn: deps.isKnownRuleFn ?? isKnownTopic,
    };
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

function isSourceFile({ file }: { file: string }): boolean {
    return !NON_SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension));
}

async function readOptionalText({
    path,
    readTextFn,
}: {
    path: string;
    readTextFn: FileSystem["readText"];
}): Promise<string | null> {
    try {
        return await readTextFn({ path });
    } catch (error) {
        if (isErrno(error, "ENOENT")) {
            return null;
        }
        throw error;
    }
}

function baseRefFor({
    base,
    env,
    baseRefEnv,
}: {
    base: string | undefined;
    env: Environment;
    baseRefEnv: string;
}): string | undefined {
    if (base !== undefined) {
        return base;
    }
    const fromEnv = env.read({ name: baseRefEnv })?.trim() ?? "";
    return fromEnv === "" ? undefined : fromEnv;
}

async function scopeFor({
    mode,
    files,
    base,
    repoRoot,
    inventory,
    resolved,
}: {
    mode: AuditMode;
    files: readonly string[] | undefined;
    base: string | undefined;
    repoRoot: string;
    inventory: readonly string[];
    resolved: ResolvedAuditDeps;
}): Promise<AuditScope> {
    if (mode === "diff") {
        const baseRef = baseRefFor({
            base,
            env: resolved.env,
            baseRefEnv: resolved.baseRefEnv,
        });
        const diffScope = await collectDiffScope({
            repoRoot,
            runner: resolved.runner,
            ...(baseRef === undefined ? {} : { baseRef }),
        });
        return {
            mode,
            files: markerScanFiles({ entries: diffScope.entries }).filter(
                (file) => isSourceFile({ file }),
            ),
            base: diffScope.base,
            mergeBase: diffScope.mergeBase,
            head: diffScope.head,
        };
    }
    if (mode === "files") {
        return {
            mode,
            files: (files ?? []).filter((file) => isSourceFile({ file })),
        };
    }
    return {
        mode,
        files: inventory.filter((file) => isSourceFile({ file })),
    };
}

/**
 * Run the audit over the checkout and render one JSON line.
 *
 * @param request The checkout, mode, optional files/base, presentation and deps.
 * @param request.repoRoot The checkout to audit.
 * @param request.mode The audit scope mode.
 * @param request.files Narrowed files in `files` mode.
 * @param request.base Explicit base ref in `diff` mode.
 * @param request.presentation Presentation mode.
 * @param request.deps Injectable effects; production passes none.
 * @returns `ok` with the rendered line, or a typed usage/failure outcome.
 */
export async function auditReport({
    repoRoot,
    mode,
    files,
    base,
    presentation,
    deps = {},
}: AuditRequest): Promise<AuditOutcome> {
    const resolved = resolveAuditDeps(deps);
    try {
        const inventory = await resolved.trackedFilesFn({ repoRoot });
        const configText = await readOptionalText({
            path: join(repoRoot, CONFIG_FILE),
            readTextFn: resolved.readTextFn,
        });
        const sonarText = await readOptionalText({
            path: join(repoRoot, SONAR_FILE),
            readTextFn: resolved.readTextFn,
        });
        const configFindings = auditConfig({ configText, sonarText });
        const configInvalid = configFindings.some(
            (finding) => finding.rule === "audit/config-invalid",
        );
        let declarationFindings: Diagnostic[] = [];
        let declarations = emptyDeclarations();
        if (!configInvalid) {
            const config = (await resolved.loadConfigFn({
                repoRoot,
                fs: { readText: resolved.readTextFn },
            })) ?? { version: "" };
            const contentScope = resolveScope({
                files: inventory,
                include: config.scope?.include,
            });
            const auditDecl = auditDeclarations({
                config,
                files: contentScope,
                allFiles: inventory,
            });
            declarationFindings = auditDecl.findings;
            declarations = auditDecl.declarations;
        }
        const scope = await scopeFor({
            mode,
            files,
            base,
            repoRoot,
            inventory,
            resolved,
        });
        const markerDiagnostics: Diagnostic[] = [];
        for (const file of scope.files) {
            const text = await resolved.readTextFn({
                path: join(repoRoot, file),
            });
            markerDiagnostics.push(...markerFindings({ file, text }));
        }
        const findings = [
            ...configFindings,
            ...declarationFindings,
            ...markerDiagnostics,
        ];
        const line = renderAudit({
            findings,
            scope,
            declarations,
            presentation,
            isKnownRule: resolved.isKnownRuleFn,
        });
        return { kind: "ok", line };
    } catch (error) {
        if (error instanceof BaseRefError) {
            return { kind: "usage-error", message: error.message };
        }
        return {
            kind: "failure",
            message: error instanceof Error ? error.message : String(error),
        };
    }
}
