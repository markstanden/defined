// lib/config.mts — .defined.json reader and typed configuration.
//
// Reads the consumer's .defined.json at the repo root. The file is the single
// source of truth: it holds the optional immutable image pin (replacing the
// old .defined-version), the artefacts the gate installs ("seed" allowlist),
// optional per-ecosystem coverage configuration, and optional consumer Node
// project checks ("node" key).
//
// Version contract: an omitted `version` means "use the current published
// default image" (the launcher resolves it); a present `version` is an
// immutable pin and must be a 7–40 char hex SHA. The gate itself never uses
// the pin — only the launcher does — so an empty version is always valid here.
//
// Public surface:
//   loadConfig({ repoRoot })         — read + validate + ratchet, or empty config
//   loadWorkingConfig({ repoRoot })  — read + validate the working file only
//   CoverageConfig                   — per-ecosystem coverage minimums
//   DefinedConfig                    — full parsed config shape
//
// The runner is injected so tests need no filesystem.

import { join } from "node:path";

import { parseConfigText, type SeedToken } from "../core/config-parse.mts";
import { isErrno } from "../core/errno.mts";
import {
    currentBaseConfig,
    isBaseApplied,
    baseFileInventory,
} from "../core/base-session.mts";
import { nodeFs, type FileSystem } from "./adapters/fs.mts";
import { ratchetConfig } from "../core/ratchet.mts";

const CONFIG_FILE = ".defined.json";

export interface CoverageMinimums {
    /** Line coverage percentage (integer 0–100). Omitted = not checked. */
    line?: number;
    /** Branch coverage percentage (integer 0–100). Omitted = not checked. */
    branch?: number;
    /** Function coverage percentage (integer 0–100). Omitted = not checked. */
    function?: number;
}

/** The node check a coverage command runs, so the check is not run twice. */
export interface CoverageSatisfies {
    /** Package directory (`""` is the repo root); default repo root. */
    package: string;
    /** The `node.checks` name this coverage command also executes. */
    check: string;
}

export interface CoverageConfig {
    /** Shell command to generate coverage reports (fix mode). */
    command: string;
    /** Minimums to enforce across the whole report. Omitted key = not checked. */
    minimums?: CoverageMinimums;
    /**
     * Per-file minimums: every instrumented file must meet them, except a file
     * declared an effect adapter in `purity.effects.allow` (node), or a file
     * matching `exclude` (both ecosystems). Omitted defaults to the house
     * `{ line: 100, branch: 100, function: 100 }` for node coverage and to the
     * line-only `{ line: min(80, aggregate line) }` for .NET coverage, whose
     * Cobertura report has no per-file function metric, so it never disables
     * the per-file check. A `legacyCodebase` migration stages a raise, its
     * `from` grandfathering a base file below the default; the aggregate still
     * counts exempt files.
     */
    fileMinimums?: CoverageMinimums;
    /**
     * Node only: the per-file floor for files declared effect adapters in
     * `purity.effects.allow`, replacing the `fileMinimums` they would otherwise
     * face. Must state `line`; every declared metric is at least 80. Omitted
     * means adapters face `fileMinimums`, so no floor is lowered implicitly.
     */
    adapterMinimums?: CoverageMinimums;
    /**
     * Explicit relationship to a declared node check this coverage command
     * also executes (issue #66): the named check is skipped in `node-checks`
     * and the coverage command runs once. Never inferred from command text.
     * Node only: the config parse rejects it under `coverage.dotnet`, which has
     * no equivalent list.
     */
    satisfies?: CoverageSatisfies;
    /**
     * The source population the report must contain: repo-relative selectors
     * over the git inventory. A tracked file matching `source`, not matching
     * `exclude` and absent from the report fails the step, so a module no test
     * loads cannot leave the denominator. Omitted = no population check. Both
     * ecosystems honour it.
     */
    source?: string[];
    /**
     * Declared exceptions to `source` (generated, vendored, fixtures). Each
     * entry needs a reason in the change that adds it; the ratchet keeps the
     * base's entries and ignores a branch's new ones. An excluded file is also
     * skipped by the per-file floor; the aggregate still counts it. Both
     * ecosystems honour it.
     */
    exclude?: string[];
    /**
     * Repo-relative package root the report's relative `SF:` paths are written
     * against (for example `frontend` when Vitest runs there). Absent means
     * the report's relative paths are repo-relative. The base's value governs
     * while the base declares one. Both ecosystems honour it.
     */
    root?: string;
    /**
     * .NET only: repo-relative globs of Cobertura reports to merge by filename
     * before the aggregate and per-file floor checks. Omitted uses the fixed
     * `coverage.cobertura.xml` / `TestResults/coverage.cobertura.xml` path.
     */
    reports?: string[];
}

/** One consumer-declared Node check (lint/typecheck/test/...). */
export interface NodeCheck {
    /** Stable label used in gate output. */
    name: string;
    /** Shell command to run; resolved against the package's local binaries. */
    command: string;
    /** Optional deterministic autofix run before `command` in fix mode only. */
    fix?: string;
}

/** A Node package the checks run against. */
export interface NodePackageConfig {
    /**
     * Package directory relative to the repo root; `""` is the repo root.
     * Omitted means "the sole tracked package.json", whatever its depth.
     */
    dir?: string;
    /** Dependency-restore command; `false` skips restore; absent auto-detects. */
    install?: string | false;
    /** Checks to run, in order. */
    checks: NodeCheck[];
}

/** Node project-checks configuration (`.defined.json` `node` key). */
export interface NodeChecksConfig {
    /** The packages (or package) to restore and check. */
    packages: NodePackageConfig[];
}

/** Consumer-supplied naming rules (`.defined.json` `naming` key). */
export interface NamingConfig {
    /** Command that checks naming over the repo's git scope. */
    command?: string;
    /** Optional deterministic autofix run before `command` in fix mode only. */
    fix?: string;
}

/** Consumer scope: a positive allowlist over the repo's git inventory. */
export interface ScopeConfig {
    /**
     * Repo-relative selectors (`*` one segment, `**` zero or more, `?` one
     * character) the content checks may see. Absent = the whole git scope,
     * which stays the default: narrowing is an explicit opt-in. The scope
     * filters what is reported and never the working copy, so a build still
     * sees every file it needs.
     */
    include: string[];
}

/** Consumer OpenTofu module layout (`.defined.json` `tofu` key). */
export interface TofuConfig {
    /**
     * Module directories (repo-relative) to lint/init/validate. Absent means
     * auto-discover the top-most tracked `.tf` directories.
     */
    dirs?: string[];
}

/** Consumer ESLint configuration (`.defined.json` `eslint` key). */
export interface EslintConfig {
    /** True switches the house ESLint step off for this repo. */
    disable?: boolean;
    /**
     * Cyclomatic-complexity ceiling for the house config's `complexity` rule:
     * a positive integer per-function max, or `false` to drop the rule.
     * Absent = the house default (10). Only the house config honours it — a
     * repo-owned config governs itself.
     */
    complexityMax?: number | false;
    /**
     * Cognitive-complexity ceiling for the house config's
     * `house/cognitive-complexity` rule: a positive integer per-function max,
     * or `false` to drop the rule. Absent = the house default (10). Only the
     * house config honours it — a repo-owned config governs itself.
     */
    cognitiveComplexityMax?: number | false;
    /**
     * False drops the house config's public-API documentation rules
     * (`jsdoc/*`): a repo still building out its docs can silence the floor
     * deliberately, as with complexityMax. Absent = the house floor. Only the
     * house config honours it — a repo-owned config governs itself.
     */
    requireJsdoc?: boolean;
    /**
     * False drops the house config's typescript-eslint recommended rule set
     * (`tseslint.configs.recommended`): a repo not yet brought into line can
     * silence it deliberately. Absent = the set is on. Only the house config
     * honours it — a repo-owned config governs itself.
     */
    recommended?: boolean;
}

/** Consumer typecheck configuration (.defined.json `typecheck` key). */
export interface TypecheckConfig {
    /** True switches the typecheck step off for this repo. */
    disable?: boolean;
}

/** Consumer .NET configuration (`.defined.json` `dotnet` key). */
export interface DotnetConfig {
    /**
     * True switches the dotnet and dotnet-coverage steps off. It does not
     * affect file ownership: `Directory.Build.props` installs only when
     * `seed` names `dotnetProps`.
     */
    disable?: boolean;
    /**
     * Explicit workspaces (repo-relative `*.sln`, `*.slnx` or `*.csproj`
     * paths) to restore/format/build/test, in declared order. Replaces
     * discovery, which needs exactly one solution or one lone project: a repo
     * gating a subset of a multi-project solution names its workspaces here.
     * Absent = discovery. Never combined with `disable`.
     */
    workspaces?: string[];
    /**
     * The test projects the declared suite owns (repo-relative `*.csproj`
     * paths). Dotnet discovery parity judges only these projects; tracked test
     * projects omitted from the list are reported as a selection notice, not a
     * finding, and each listed project must still be reached by
     * `coverage.dotnet.command` or carry a why-note. Omitted = the whole
     * inventory is judged.
     */
    testProjects?: string[];
}

/** One declared command or query implementation. */
export interface PurityTarget {
    /** Exact repo-relative file path (no glob). */
    file: string;
    /** Top-level local binding name of the implementation. */
    name: string;
}

/**
 * The ambient effects an adapter may be charged with. Deterministic built-ins
 * (`node:path`, `node:url`, `node:crypto`) are never effects and are always
 * allowed, so they have no name here.
 */
export type PurityEffect =
    | "clock"
    | "timer"
    | "random"
    | "console"
    | "env"
    | "process"
    | "fetch"
    | "fs"
    | "subprocess"
    | "network";

/** Where effects may appear, and which adapter owns each one. */
export interface PurityEffectsConfig {
    /**
     * Repo-relative paths or globs marking the code that must be effect-free
     * apart from declared adapters. Absent from `purity` = no frontier.
     */
    scope: string[];
    /** Adapter file → the only effects it may use. Non-empty. */
    allow: Record<string, PurityEffect[]>;
}

/** One import-direction rule: files matching `from` may not import `deny`. */
export interface PurityBoundaryRule {
    /** Repo-relative paths or globs naming the importing files. */
    from: string[];
    /**
     * Repo-relative paths or globs naming the files they may not import.
     * Exactly one of `deny` and `allow` is declared.
     */
    deny?: string[];
    /**
     * Repo-relative paths or globs naming the only files they may import:
     * every gated file outside the set is denied to them. Exactly one of `deny` and
     * `allow` is declared.
     */
    allow?: string[];
}

/** One declared rank: files matching `selectors` belong to it. */
export interface PurityLayerRule {
    /**
     * The rank, a non-negative integer. Lower is more foundational: a runtime
     * import from a lower rank into a higher rank is a finding. Each rank is
     * declared once across the list.
     */
    rank: number;
    /** Repo-relative paths or globs naming the files in this rank. */
    selectors: string[];
}

/** Consumer purity/CQS policy (`.defined.json` `purity` key). */
export interface PurityConfig {
    /**
     * Positive repo-relative file paths or globs (`*`, `**`, `?`) whose
     * runtime imports, loaders, ambient effects and parameter writes are
     * rejected. Absent = no pure modules.
     */
    pureModules?: string[];
    /** Functions that must not return a value. Absent = none. */
    commands?: PurityTarget[];
    /** Functions that must not write observable state. Absent = none. */
    queries?: PurityTarget[];
    /**
     * The effect frontier: inside `scope`, each file is pure apart from the
     * effects named for it in `allow`. Absent = no effect rule.
     */
    effects?: PurityEffectsConfig;
    /**
     * Import-direction rules: a file matching `from` may not import a file
     * matching `deny`. Absent = no boundary rules.
     */
    boundaries?: PurityBoundaryRule[];
    /**
     * Ranked layers: the declared ranks, each naming the files that belong to
     * it. Read by the architecture step; an import from a lower rank into a
     * higher rank is a finding. Absent = no layer rule.
     */
    layers?: PurityLayerRule[];
}

/**
 * One staged migration: a dated, owned promise to raise a repo to a stricter
 * standard while its pre-existing code lags. Never a weakening — the target is
 * stricter than the starting value, new code meets it from the first commit,
 * and the legacy set is derived from the base tree, never from a branch-local
 * list.
 */
export interface LegacyMigration {
    /**
     * The ratchet the migration raises: a coverage percentage
     * (`coverage.<minimums|fileMinimums>.<metric>`), an ESLint ceiling
     * (`eslint.complexityMax`, `eslint.cognitiveComplexityMax`), or a gated
     * rule id (`from: "off"`, `to: "on"`).
     */
    rule: string;
    /** The base value: a percentage/ceiling, or `"off"` for a gated rule. */
    from: number | "off";
    /** The stricter target: a percentage/ceiling, or `"on"`. */
    to: number | "on";
    /** The person accountable for the migration. */
    owner: string;
    /** The issue or ticket tracking the work. */
    ticket: string;
    /** The ISO date (`YYYY-MM-DD`) by which the target must be met. */
    due: string;
    /** How the legacy set is derived, e.g. "base tree at the migration date". */
    legacy?: string;
}

/** Consumer staged migrations (`.defined.json` `legacyCodebase` key). */
export interface LegacyCodebaseConfig {
    /** Why this repo stages migrations rather than meeting the standard now. */
    purpose?: string;
    /** The staged migrations; each is a promise, never an allowance. */
    migrations: LegacyMigration[];
}

/** The formatting engine the node step may run. */
export type NodeFormatter = "prettier" | "oxfmt";

export interface DefinedConfig {
    /**
     * Immutable image tag (7–40 hex chars). Empty when omitted — the launcher
     * then uses the current published default image (`latest`).
     */
    version: string;
    /**
     * Node formatter selection. Omitted means prettier, the house default;
     * each repo chooses its formatter here rather than through the environment.
     */
    formatter?: NodeFormatter;
    /** Per-ecosystem coverage configuration. Absent key = step skips. */
    coverage?: {
        /** Node coverage command + minimums; absent key = step skips. */
        node?: CoverageConfig;
        /** .NET coverage command + minimums; absent key = step skips. */
        dotnet?: CoverageConfig;
    };
    /** Node project checks. Absent key = the node-checks step skips. */
    node?: NodeChecksConfig;
    /** Consumer naming rules. Absent key = no consumer rules. */
    naming?: NamingConfig;
    /** OpenTofu module layout. Absent key = auto-discover tracked .tf dirs. */
    tofu?: TofuConfig;
    /** ESLint switch. Absent key = the house ESLint step runs. */
    eslint?: EslintConfig;
    /**
     * Typecheck switch. Absent key = the step runs when the repo tracks a
     * root tsconfig.json; it skips when none is tracked.
     */
    typecheck?: TypecheckConfig;
    /**
     * The gate-installed artefacts this repo opts into. Absent = nothing is
     * installed; a named artefact is gate-owned (`comply` keeps it at the
     * gate's copy, `verify` reports drift).
     */
    seed?: SeedToken[];
    /** .NET switch and explicit workspaces. Absent key = discovery applies. */
    dotnet?: DotnetConfig;
    /** Purity/CQS policy. Absent key = the purity step skips. */
    purity?: PurityConfig;
    /**
     * Content-check scope. Absent key = the whole git scope, the default.
     * Present narrows which files the content checks report on.
     */
    scope?: ScopeConfig;
    /**
     * Staged migrations up to a stricter standard. Absent key = none. A
     * migration never lowers a ratchet: it must name a stricter target, an
     * owner, a ticket and a due date, and it reports on every run.
     */
    legacyCodebase?: LegacyCodebaseConfig;
}

/** Empty config: all coverage steps skip, version is empty. */
const EMPTY: DefinedConfig = { version: "" };

/** True for a JSON value the schema treats as absent. */

/**
 * Read and validate the working tree's .defined.json. The result is not merged
 * with the base config, so a caller can tell what the branch itself declares —
 * a migration the branch omits has been retired. Returns undefined only when
 * the file is absent, which is not a retirement signal. Throws on malformed
 * content or any read error other than ENOENT.
 *
 * @param input The repo root and the injected reader.
 * @param input.repoRoot Root holding `.defined.json`.
 * @param input.fs Filesystem port slice for the config read; defaults to nodeFs.
 * @returns The parsed working config, or undefined when the file is absent.
 */
export async function loadWorkingConfig({
    repoRoot,
    fs = nodeFs,
}: {
    repoRoot: string;
    fs?: Pick<FileSystem, "readText">;
}): Promise<DefinedConfig | undefined> {
    const path = join(repoRoot, CONFIG_FILE);
    try {
        return parseConfigText({ content: await fs.readText({ path }) });
    } catch (err) {
        if (isErrno(err, "ENOENT")) {
            return undefined;
        }
        throw err;
    }
}

/**
 * Read and validate .defined.json from repoRoot. Returns empty config when the
 * file is absent (coverage steps skip). With a base config registered the
 * result is the strictest merge of the base and the working tree, so a branch
 * cannot weaken a ratchet. Throws on malformed content.
 *
 * @param input The repo root and the injected reader.
 * @param input.repoRoot Root holding `.defined.json`.
 * @param input.fs Filesystem port slice for the config read; defaults to nodeFs.
 * @param input.workingFiles The working tree's inventory, for callers that
 *   resolve `pureModules` selectors; omitted keeps base selectors unfiltered.
 * @returns The effective config: the working file, ratcheted against the base
 *   when one is registered.
 */
export async function loadConfig({
    repoRoot,
    fs = nodeFs,
    workingFiles = null,
}: {
    repoRoot: string;
    fs?: Pick<FileSystem, "readText">;
    workingFiles?: readonly string[] | null;
}): Promise<DefinedConfig> {
    const working = (await loadWorkingConfig({ repoRoot, fs })) ?? EMPTY;
    return isBaseApplied()
        ? ratchetConfig({
              base: currentBaseConfig(),
              working,
              baseFiles: baseFileInventory(),
              workingFiles,
          })
        : working;
}
