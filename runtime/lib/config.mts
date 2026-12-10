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
//   loadConfig({ repoRoot })  — read + validate, or return empty config
//   CoverageConfig            — per-ecosystem coverage minimums
//   DefinedConfig             — full parsed config shape
//
// The runner is injected so tests need no filesystem.

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { hasJsTsExtension } from "./js-files.mts";
import { migrationDirection, ratchetConfig } from "./ratchet.mts";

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
     * declared an effect adapter in `purity.effects.allow`. Omitted defaults to
     * `{ line: min(80, aggregate line) }`, so it never disables the per-file
     * check; a `legacyCodebase` migration raises the target toward the repo
     * aggregate. The aggregate still counts exempt files.
     */
    fileMinimums?: CoverageMinimums;
    /**
     * Explicit relationship to a declared node check this coverage command
     * also executes (issue #66): the named check is skipped in `node-checks`
     * and the coverage command runs once. Never inferred from command text.
     */
    satisfies?: CoverageSatisfies;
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

/** Artefacts a consumer may opt into through `.defined.json` `seed`. */
export const SEED_TOKENS = [
    "editorconfig",
    "gitattributes",
    "eslintConfig",
    "dotnetProps",
    "tsconfig",
    "agentsBlock",
    "workflow",
] as const;

/** One installable gate artefact, named in the `seed` allowlist. */
export type SeedToken = (typeof SEED_TOKENS)[number];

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

/** The effect vocabulary, in the order validation reports it. */
export const PURITY_EFFECTS: readonly PurityEffect[] = [
    "clock",
    "timer",
    "random",
    "console",
    "env",
    "process",
    "fetch",
    "fs",
    "subprocess",
    "network",
];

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
    /** Repo-relative paths or globs naming the files they may not import. */
    deny: string[];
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

export interface DefinedConfig {
    /**
     * Immutable image tag (7–40 hex chars). Empty when omitted — the launcher
     * then uses the current published default image (`latest`).
     */
    version: string;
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
function isAbsent(raw: unknown): raw is null | undefined {
    return raw === undefined || raw === null;
}

const SHA_RE = /^[0-9a-f]{7,40}$/u;

function validateVersion(version: unknown): string {
    if (typeof version !== "string" || !SHA_RE.test(version)) {
        throw new Error(
            `.defined.json: "version" must be a 7–40 character hex SHA`,
        );
    }
    return version;
}

const MINIMUM_METRICS = ["line", "branch", "function"] as const;

/** One metric entry: known name, integer percentage 0–100. */
function validateMinimumEntry(
    key: string,
    field: string,
    metric: string,
    value: unknown,
): void {
    if (!(MINIMUM_METRICS as readonly string[]).includes(metric)) {
        throw new Error(
            `.defined.json: unknown minimum metric "${metric}" in "coverage.${key}.${field}"`,
        );
    }
    // Integers only: the gate's comparison is exact integer arithmetic, and a
    // fractional floor would compare in float (29% of 100 lines can read as
    // 28.999999999999996). Reject it at the boundary rather than mis-gate.
    if (
        typeof value !== "number" ||
        !Number.isInteger(value) ||
        value < 0 ||
        value > 100
    ) {
        throw new Error(
            `.defined.json: "coverage.${key}.${field}.${metric}" must be an integer 0–100`,
        );
    }
}

function validateMinimums(
    key: string,
    raw: unknown,
    field = "minimums",
): CoverageMinimums | undefined {
    if (isAbsent(raw)) {
        return undefined;
    }
    const entry = expectObject(`coverage.${key}.${field}`, raw);
    const result: CoverageMinimums = {};
    for (const [metric, value] of Object.entries(entry)) {
        validateMinimumEntry(key, field, metric, value);
        result[metric as keyof CoverageMinimums] = value as number;
    }
    return result;
}

function validateSatisfies(
    key: string,
    raw: unknown,
): CoverageSatisfies | undefined {
    if (isAbsent(raw)) {
        return undefined;
    }
    const entry = expectObject(`coverage.${key}.satisfies`, raw);
    rejectUnknownKeys(
        entry,
        new Set(["package", "check"]),
        `coverage.${key}.satisfies`,
    );
    const check = expectNonEmptyString(
        `coverage.${key}.satisfies.check`,
        entry.check,
    );
    const pkg =
        entry.package === undefined
            ? ""
            : validateNodePackageDir(
                  `coverage.${key}.satisfies`,
                  entry.package,
              );
    return { package: pkg, check };
}

function validateCoverageEntry(key: string, raw: unknown): CoverageConfig {
    const entry = expectObject(`coverage.${key}`, raw);
    return {
        command: expectNonEmptyString(`coverage.${key}.command`, entry.command),
        minimums: validateMinimums(key, entry.minimums),
        fileMinimums: validateMinimums(key, entry.fileMinimums, "fileMinimums"),
        satisfies: validateSatisfies(key, entry.satisfies),
    };
}

function validateCoverage(raw: unknown): DefinedConfig["coverage"] {
    if (isAbsent(raw)) {
        return undefined;
    }
    const coverage = expectObject("coverage", raw);
    const result: NonNullable<DefinedConfig["coverage"]> = {};
    for (const [key, value] of Object.entries(coverage)) {
        if (key !== "node" && key !== "dotnet") {
            throw new Error(
                `.defined.json: unknown coverage ecosystem "${key}"`,
            );
        }
        result[key as keyof NonNullable<DefinedConfig["coverage"]>] =
            validateCoverageEntry(key, value);
    }
    return result;
}

const NODE_KEYS = new Set(["packages", "checks", "dir", "install"]);
const NODE_PACKAGE_KEYS = new Set(["dir", "install", "checks"]);
const NODE_CHECK_KEYS = new Set(["name", "command", "fix"]);

function rejectUnknownKeys(
    entry: Record<string, unknown>,
    allowed: Set<string>,
    where: string,
): void {
    for (const key of Object.keys(entry)) {
        if (!allowed.has(key)) {
            throw new Error(`.defined.json: unknown ${where} key "${key}"`);
        }
    }
}

/** Throw when raw is not a plain JSON object; return it narrowed. */
function expectObject(where: string, raw: unknown): Record<string, unknown> {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        throw new TypeError(`.defined.json: "${where}" must be an object`);
    }
    return raw as Record<string, unknown>;
}

/** Throw when value is not a non-empty string; return it narrowed. */
function expectNonEmptyString(where: string, value: unknown): string {
    if (typeof value !== "string" || value.trim() === "") {
        throw new Error(`.defined.json: "${where}" must be a non-empty string`);
    }
    return value;
}

/** Throw when value is not a non-empty array; return it narrowed. */
function expectNonEmptyArray(where: string, value: unknown): unknown[] {
    if (!Array.isArray(value) || value.length === 0) {
        throw new Error(`.defined.json: "${where}" must be a non-empty array`);
    }
    return value;
}

/** Normalise a declared package dir: strip a leading "./" and trailing slashes. */
function normaliseDir(dir: string): string {
    let result = dir.startsWith("./") ? dir.slice(2) : dir;
    while (result.endsWith("/")) {
        result = result.slice(0, -1);
    }
    return result;
}

function validateNodeCheck(where: string, raw: unknown): NodeCheck {
    const entry = expectObject(where, raw);
    rejectUnknownKeys(entry, NODE_CHECK_KEYS, where);
    return {
        name: expectNonEmptyString(`${where}.name`, entry.name),
        command: expectNonEmptyString(`${where}.command`, entry.command),
        fix:
            entry.fix === undefined
                ? undefined
                : expectNonEmptyString(`${where}.fix`, entry.fix),
    };
}

/** A declared package dir: a string, normalised, `.` meaning the repo root. */
function validateNodePackageDir(where: string, value: unknown): string {
    if (typeof value !== "string") {
        throw new TypeError(`.defined.json: "${where}.dir" must be a string`);
    }
    const normalised = normaliseDir(value);
    return normalised === "." ? "" : normalised;
}

/** A dependency-restore command: a non-empty string, or `false` to skip. */
function validateNodePackageInstall(
    where: string,
    value: unknown,
): string | false {
    if (value === false) {
        return false;
    }
    if (typeof value !== "string" || value.trim() === "") {
        throw new Error(
            `.defined.json: "${where}.install" must be a non-empty string or false`,
        );
    }
    return value;
}

function validateNodePackage(raw: unknown, where: string): NodePackageConfig {
    const entry = expectObject(where, raw);
    rejectUnknownKeys(entry, NODE_PACKAGE_KEYS, where);
    return {
        dir:
            entry.dir === undefined
                ? undefined
                : validateNodePackageDir(where, entry.dir),
        install:
            entry.install === undefined
                ? undefined
                : validateNodePackageInstall(where, entry.install),
        checks: expectNonEmptyArray(`${where}.checks`, entry.checks).map(
            (check, index) =>
                validateNodeCheck(`${where}.checks[${index}]`, check),
        ),
    };
}

/** The packages form: a non-empty array of package objects. */
function validateNodePackages(raw: unknown): NodeChecksConfig {
    return {
        packages: expectNonEmptyArray("node.packages", raw).map((pkg, index) =>
            validateNodePackage(pkg, `node.packages[${index}]`),
        ),
    };
}

function validateNode(raw: unknown): NodeChecksConfig | undefined {
    if (isAbsent(raw)) {
        return undefined;
    }
    const entry = expectObject("node", raw);
    rejectUnknownKeys(entry, NODE_KEYS, "node");
    if (entry.packages !== undefined && entry.checks !== undefined) {
        throw new Error(
            `.defined.json: "node" cannot set both "packages" and "checks"`,
        );
    }
    if (entry.packages !== undefined) {
        return validateNodePackages(entry.packages);
    }
    if (entry.checks === undefined) {
        // `node` present but no checks declared: nothing to run, skip cleanly.
        return undefined;
    }
    // Flat form: one package, whose directory may be inferred from the
    // sole tracked package.json when `dir` is omitted.
    return {
        packages: [
            validateNodePackage(
                {
                    dir: entry.dir,
                    install: entry.install,
                    checks: entry.checks,
                },
                "node",
            ),
        ],
    };
}

const NAMING_KEYS = new Set(["command", "fix"]);

function validateNaming(raw: unknown): NamingConfig | undefined {
    if (isAbsent(raw)) {
        return undefined;
    }
    const entry = expectObject("naming", raw);
    rejectUnknownKeys(entry, NAMING_KEYS, "naming");
    const result: NamingConfig = {};
    for (const key of ["command", "fix"] as const) {
        if (entry[key] !== undefined) {
            result[key] = expectNonEmptyString(`naming.${key}`, entry[key]);
        }
    }
    // An empty `naming` object declares nothing: treat it as absent.
    if (Object.keys(result).length === 0) {
        return undefined;
    }
    if (result.fix !== undefined && result.command === undefined) {
        throw new Error(
            `.defined.json: "naming.fix" requires "naming.command"`,
        );
    }
    return result;
}

const TOFU_KEYS = new Set(["dirs"]);

/** A repo-relative, non-escaping module directory. `.` is the repo root. */
function validateTofuDir(where: string, raw: unknown): string {
    const value = expectNonEmptyString(where, raw);
    const normalised = normaliseDir(value);
    if (
        normalised === "" ||
        normalised === ".." ||
        normalised.startsWith("../") ||
        normalised.startsWith("/")
    ) {
        throw new Error(
            `.defined.json: "${where}" must be a repo-relative directory`,
        );
    }
    return normalised;
}

function validateTofu(raw: unknown): TofuConfig | undefined {
    if (isAbsent(raw)) {
        return undefined;
    }
    if (typeof raw !== "object" || Array.isArray(raw)) {
        throw new TypeError(`.defined.json: "tofu" must be an object`);
    }
    const entry = raw as Record<string, unknown>;
    rejectUnknownKeys(entry, TOFU_KEYS, "tofu");
    if (entry.dirs === undefined) {
        // `tofu` present but nothing declared: auto-discovery applies.
        return undefined;
    }
    if (!Array.isArray(entry.dirs) || entry.dirs.length === 0) {
        throw new Error(`.defined.json: "tofu.dirs" must be a non-empty array`);
    }
    return {
        dirs: entry.dirs.map((dir, index) =>
            validateTofuDir(`tofu.dirs[${index}]`, dir),
        ),
    };
}

const ESLINT_KEYS = new Set([
    "disable",
    "complexityMax",
    "cognitiveComplexityMax",
    "requireJsdoc",
    "recommended",
]);

/** A complexity ceiling: a positive integer, or `false` to drop the rule. */
function validateComplexityMax({
    key,
    value,
}: {
    key: "complexityMax" | "cognitiveComplexityMax";
    value: unknown;
}): number | false {
    if (value === false) {
        return false;
    }
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
        throw new TypeError(
            `.defined.json: "eslint.${key}" must be a positive integer or false`,
        );
    }
    return value;
}

/** A boolean `.defined.json` field: validated when present, absent otherwise. */
function optionalBoolean({
    entry,
    key,
    where,
}: {
    entry: Record<string, unknown>;
    key: "disable" | "requireJsdoc" | "recommended";
    where: string;
}): boolean | undefined {
    const value = entry[key];
    if (value === undefined) {
        return undefined;
    }
    if (typeof value !== "boolean") {
        throw new TypeError(
            `.defined.json: "${where}.${key}" must be a boolean`,
        );
    }
    return value;
}

function validateEslint(raw: unknown): EslintConfig | undefined {
    if (isAbsent(raw)) {
        return undefined;
    }
    const entry = expectObject("eslint", raw);
    rejectUnknownKeys(entry, ESLINT_KEYS, "eslint");
    const result: EslintConfig = {};
    const disable = optionalBoolean({ entry, key: "disable", where: "eslint" });
    if (disable !== undefined) {
        result.disable = disable;
    }
    if (entry.complexityMax !== undefined) {
        result.complexityMax = validateComplexityMax({
            key: "complexityMax",
            value: entry.complexityMax,
        });
    }
    if (entry.cognitiveComplexityMax !== undefined) {
        result.cognitiveComplexityMax = validateComplexityMax({
            key: "cognitiveComplexityMax",
            value: entry.cognitiveComplexityMax,
        });
    }
    const requireJsdoc = optionalBoolean({
        entry,
        key: "requireJsdoc",
        where: "eslint",
    });
    if (requireJsdoc !== undefined) {
        result.requireJsdoc = requireJsdoc;
    }
    const recommended = optionalBoolean({
        entry,
        key: "recommended",
        where: "eslint",
    });
    if (recommended !== undefined) {
        result.recommended = recommended;
    }
    // `eslint` present but nothing declared: the house step still runs.
    return Object.keys(result).length === 0 ? undefined : result;
}

const TYPECHECK_KEYS = new Set(["disable"]);

function validateTypecheck(raw: unknown): TypecheckConfig | undefined {
    if (isAbsent(raw)) {
        return undefined;
    }
    const entry = expectObject("typecheck", raw);
    rejectUnknownKeys(entry, TYPECHECK_KEYS, "typecheck");
    const disable = optionalBoolean({
        entry,
        key: "disable",
        where: "typecheck",
    });
    // `typecheck` present but nothing declared: the step still runs.
    return disable === undefined ? undefined : { disable };
}

function validateSeedToken(where: string, raw: unknown): SeedToken {
    if (
        typeof raw !== "string" ||
        !(SEED_TOKENS as readonly string[]).includes(raw)
    ) {
        throw new Error(
            `.defined.json: "${where}" must be one of ${SEED_TOKENS.join(", ")}`,
        );
    }
    return raw as SeedToken;
}

/** The opted-in artefacts in first-seen order; undefined when none is. */
function validateSeed(raw: unknown): SeedToken[] | undefined {
    if (isAbsent(raw)) {
        return undefined;
    }
    return dedupeBy(
        expectNonEmptyArray("seed", raw).map((token, index) =>
            validateSeedToken(`seed[${index}]`, token),
        ),
        (token) => token,
    );
}

const DOTNET_KEYS = new Set(["disable", "workspaces"]);

const DOTNET_WORKSPACE_SUFFIXES = [".sln", ".slnx", ".csproj"] as const;

/** A repo-relative solution or project path: no glob, no escape, no absolute. */
function validateDotnetWorkspace(where: string, raw: unknown): string {
    const path = withoutDotSlash(expectNonEmptyString(where, raw));
    if (
        !isRepoRelativePath(path) ||
        path.includes("*") ||
        path.includes("?") ||
        !DOTNET_WORKSPACE_SUFFIXES.some((suffix) => path.endsWith(suffix))
    ) {
        throw new Error(
            `.defined.json: "${where}" must be a repo-relative *.sln, *.slnx or *.csproj path`,
        );
    }
    return path;
}

function validateDotnetWorkspaces(raw: unknown): string[] {
    return dedupeBy(
        expectNonEmptyArray("dotnet.workspaces", raw).map((path, index) =>
            validateDotnetWorkspace(`dotnet.workspaces[${index}]`, path),
        ),
        (path) => path,
    );
}

function validateDotnetDisable(value: unknown): boolean {
    if (typeof value !== "boolean") {
        throw new TypeError(
            `.defined.json: "dotnet.disable" must be a boolean`,
        );
    }
    return value;
}

function validateDotnet(raw: unknown): DotnetConfig | undefined {
    if (isAbsent(raw)) {
        return undefined;
    }
    const entry = expectObject("dotnet", raw);
    rejectUnknownKeys(entry, DOTNET_KEYS, "dotnet");
    const result: DotnetConfig = {
        ...(entry.disable === undefined
            ? {}
            : { disable: validateDotnetDisable(entry.disable) }),
        ...(entry.workspaces === undefined
            ? {}
            : { workspaces: validateDotnetWorkspaces(entry.workspaces) }),
    };
    if (Object.keys(result).length === 0) {
        // `dotnet` present but nothing declared: detection applies.
        return undefined;
    }
    if (result.disable === true && result.workspaces !== undefined) {
        throw new Error(
            `.defined.json: "dotnet.disable" cannot be combined with "dotnet.workspaces"`,
        );
    }
    return result;
}

const SCOPE_KEYS = new Set(["include"]);

/**
 * A content-scope selector: the shared glob dialect with a trailing slash as
 * sugar for the directory's whole subtree (`terraform/` reads as
 * `terraform/**`), so the obvious spelling does what the operator means.
 */
function validateScopeSelector(where: string, raw: unknown): string {
    let selector = withoutDotSlash(expectNonEmptyString(where, raw));
    if (selector.endsWith("/")) {
        selector += "**";
    }
    if (!isRepoRelativePath(selector)) {
        throw new Error(
            `.defined.json: "${where}" must be a repo-relative path or glob`,
        );
    }
    return selector;
}

function validateScope(raw: unknown): ScopeConfig | undefined {
    if (isAbsent(raw)) {
        return undefined;
    }
    const entry = expectObject("scope", raw);
    rejectUnknownKeys(entry, SCOPE_KEYS, "scope");
    if (entry.include === undefined) {
        // `scope` present but nothing declared: the whole git scope applies.
        return undefined;
    }
    return {
        include: dedupeBy(
            expectNonEmptyArray("scope.include", entry.include).map(
                (selector, index) =>
                    validateScopeSelector(`scope.include[${index}]`, selector),
            ),
            (selector) => selector,
        ),
    };
}

const PURITY_KEYS = new Set([
    "pureModules",
    "commands",
    "queries",
    "effects",
    "boundaries",
]);
const PURITY_TARGET_KEYS = new Set(["file", "name"]);

/** Strip one leading "./" so selectors and targets share one spelling. */
function withoutDotSlash(value: string): string {
    return value.startsWith("./") ? value.slice(2) : value;
}

/** True for a non-empty, forward-slash, non-escaping repo-relative path. */
function isRepoRelativePath(path: string): boolean {
    if (path === "" || path === "." || path === "..") {
        return false;
    }
    if (path.startsWith("/") || path.includes("\\")) {
        return false;
    }
    return path
        .split("/")
        .every(
            (segment) => segment !== "" && segment !== "." && segment !== "..",
        );
}

/** A positive pure-module selector: exact path or `*`/`**`/`?` glob. */
function validatePureSelector(where: string, raw: unknown): string {
    const selector = withoutDotSlash(expectNonEmptyString(where, raw));
    if (!isRepoRelativePath(selector)) {
        throw new Error(
            `.defined.json: "${where}" must be a repo-relative path or glob`,
        );
    }
    return selector;
}

const TARGET_FILE_RULE =
    "a repo-relative JS/TS file (.js, .mjs, .cjs, .jsx, .ts, .mts, .cts, .tsx)";

/** An exact repo-relative JS/TS file (no glob, no escape, no absolute). */
function validatePurityTargetFile(where: string, raw: unknown): string {
    const file = withoutDotSlash(expectNonEmptyString(where, raw));
    if (
        !isRepoRelativePath(file) ||
        file.includes("*") ||
        file.includes("?") ||
        !hasJsTsExtension({ file })
    ) {
        throw new Error(
            `.defined.json: "${where}" must be ${TARGET_FILE_RULE}`,
        );
    }
    return file;
}

const JS_IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;

/** One adapter's capability list: known names, deduped, declared order kept. */
function validateEffectList({
    file,
    raw,
}: {
    file: string;
    raw: unknown;
}): PurityEffect[] {
    const where = `purity.effects.allow["${file}"]`;
    const effects: PurityEffect[] = [];
    for (const value of expectNonEmptyArray(where, raw)) {
        if (
            typeof value !== "string" ||
            !PURITY_EFFECTS.includes(value as PurityEffect)
        ) {
            throw new Error(
                `.defined.json: unknown effect ${JSON.stringify(value)} for "${file}" — expected one of ${PURITY_EFFECTS.join(", ")}`,
            );
        }
        effects.push(value as PurityEffect);
    }
    return [...new Set(effects)];
}

/** The adapter map: exact JS/TS files, each naming at least one effect. */
function validateEffectAllow(raw: unknown): Record<string, PurityEffect[]> {
    if (isAbsent(raw)) {
        throw new Error(
            `.defined.json: "purity.effects.allow" must be a non-empty object`,
        );
    }
    const entry = expectObject("purity.effects.allow", raw);
    const keys = Object.keys(entry);
    if (keys.length === 0) {
        throw new Error(
            `.defined.json: "purity.effects.allow" must be a non-empty object`,
        );
    }
    const allow: Record<string, PurityEffect[]> = {};
    for (const key of keys) {
        const file = validatePurityTargetFile(
            `purity.effects.allow["${key}"]`,
            key,
        );
        allow[file] = validateEffectList({ file, raw: entry[key] });
    }
    return allow;
}

/** The effect frontier's selectors, deduped, declared order kept. */
function validateEffectScope(raw: unknown): string[] {
    return validateSelectorList("purity.effects.scope", raw);
}

const EFFECTS_KEYS = new Set(["scope", "allow"]);

/** The effect frontier: where effects may appear, and each adapter's set. */
function validateEffects(raw: unknown): PurityEffectsConfig {
    const entry = expectObject("purity.effects", raw);
    rejectUnknownKeys(entry, EFFECTS_KEYS, "purity.effects");
    return {
        scope: validateEffectScope(entry.scope),
        allow: validateEffectAllow(entry.allow),
    };
}

/** A top-level binding name: an ASCII JavaScript identifier. */
function validatePurityTargetName(where: string, raw: unknown): string {
    if (typeof raw !== "string" || !JS_IDENTIFIER_RE.test(raw)) {
        throw new Error(`.defined.json: "${where}" must be a JS identifier`);
    }
    return raw;
}

function validatePurityTarget(where: string, raw: unknown): PurityTarget {
    const entry = expectObject(where, raw);
    rejectUnknownKeys(entry, PURITY_TARGET_KEYS, where);
    return {
        file: validatePurityTargetFile(`${where}.file`, entry.file),
        name: validatePurityTargetName(`${where}.name`, entry.name),
    };
}

function targetKey(target: PurityTarget): string {
    return `${target.file}\0${target.name}`;
}

/** Dedupe by key, preserving first-seen order (a policy is not a set of copies). */
function dedupeBy<T>(items: T[], key: (item: T) => string): T[] {
    const seen = new Set<string>();
    return items.filter((item) => {
        const value = key(item);
        if (seen.has(value)) {
            return false;
        }
        seen.add(value);
        return true;
    });
}

function validatePurityTargets(where: string, raw: unknown): PurityTarget[] {
    return dedupeBy(
        expectNonEmptyArray(where, raw).map((entry, index) =>
            validatePurityTarget(`${where}[${index}]`, entry),
        ),
        targetKey,
    );
}

/** One selector list, deduped, declared order kept. */
function validateSelectorList(where: string, raw: unknown): string[] {
    return dedupeBy(
        expectNonEmptyArray(where, raw).map((selector, index) =>
            validatePureSelector(`${where}[${index}]`, selector),
        ),
        (selector) => selector,
    );
}

function validatePureModules(raw: unknown): string[] {
    return validateSelectorList("purity.pureModules", raw);
}

const BOUNDARY_KEYS = new Set(["from", "deny"]);

/** One import-direction rule: both selector lists are required and non-empty. */
function validateBoundaryRule(where: string, raw: unknown): PurityBoundaryRule {
    const entry = expectObject(where, raw);
    rejectUnknownKeys(entry, BOUNDARY_KEYS, where);
    return {
        from: validateSelectorList(`${where}.from`, entry.from),
        deny: validateSelectorList(`${where}.deny`, entry.deny),
    };
}

function validateBoundaries(raw: unknown): PurityBoundaryRule[] {
    return expectNonEmptyArray("purity.boundaries", raw).map((entry, index) =>
        validateBoundaryRule(`purity.boundaries[${index}]`, entry),
    );
}

/** Reject the same symbol declared in both roles. */
function rejectPurityConflict(result: PurityConfig): void {
    const commands = new Set((result.commands ?? []).map(targetKey));
    for (const query of result.queries ?? []) {
        if (commands.has(targetKey(query))) {
            throw new Error(
                `.defined.json: "${query.name}" in "${query.file}" is declared as both a command and a query`,
            );
        }
    }
}

function validatePurity(raw: unknown): PurityConfig | undefined {
    if (isAbsent(raw)) {
        return undefined;
    }
    const entry = expectObject("purity", raw);
    rejectUnknownKeys(entry, PURITY_KEYS, "purity");
    const result: PurityConfig = {};
    if (entry.pureModules !== undefined) {
        result.pureModules = validatePureModules(entry.pureModules);
    }
    if (entry.commands !== undefined) {
        result.commands = validatePurityTargets(
            "purity.commands",
            entry.commands,
        );
    }
    if (entry.queries !== undefined) {
        result.queries = validatePurityTargets("purity.queries", entry.queries);
    }
    if (entry.effects !== undefined) {
        result.effects = validateEffects(entry.effects);
    }
    if (entry.boundaries !== undefined) {
        result.boundaries = validateBoundaries(entry.boundaries);
    }
    // `purity` present but nothing declared opts out, like every other key.
    if (Object.keys(result).length === 0) {
        return undefined;
    }
    rejectPurityConflict(result);
    return result;
}

/** A gate toggle is one shape: the rule is off, and the migration turns it on. */
function validateToggleTargets({
    where,
    rule,
    from,
    to,
}: {
    where: string;
    rule: string;
    from: unknown;
    to: unknown;
}): Pick<LegacyMigration, "from" | "to"> {
    if (from !== "off" || to !== "on") {
        throw new Error(
            `.defined.json: "${where}" rule "${rule}" is a gate toggle — "from" must be "off" and "to" must be "on"`,
        );
    }
    return { from, to };
}

/** Both migration ends are integers; a range can only be compared as numbers. */
function integerTargets({
    where,
    rule,
    from,
    to,
}: {
    where: string;
    rule: string;
    from: unknown;
    to: unknown;
}): { from: number; to: number } {
    if (typeof from !== "number" || typeof to !== "number") {
        throw new TypeError(
            `.defined.json: "${where}" rule "${rule}" needs integer "from" and "to" values`,
        );
    }
    if (!Number.isInteger(from) || !Number.isInteger(to)) {
        throw new TypeError(
            `.defined.json: "${where}" rule "${rule}" needs integer "from" and "to" values`,
        );
    }
    return { from, to };
}

function validateNumericTargets({
    where,
    rule,
    direction,
    from,
    to,
}: {
    where: string;
    rule: string;
    direction: "higher" | "lower";
    from: unknown;
    to: unknown;
}): Pick<LegacyMigration, "from" | "to"> {
    const ends = integerTargets({ where, rule, from, to });
    const limit = direction === "higher" ? 100 : Number.MAX_SAFE_INTEGER;
    if (ends.from < 0 || ends.to < 0 || ends.from > limit || ends.to > limit) {
        throw new Error(
            `.defined.json: "${where}" "from" and "to" must be integers 0–${limit}`,
        );
    }
    const tightens =
        direction === "higher" ? ends.to > ends.from : ends.to < ends.from;
    if (!tightens) {
        throw new Error(
            `.defined.json: "${where}" rule "${rule}" must tighten the ratchet — "to" (${ends.to}) is not stricter than "from" (${ends.from})`,
        );
    }
    return ends;
}

function validateMigrationTargets({
    where,
    rule,
    from,
    to,
}: {
    where: string;
    rule: string;
    from: unknown;
    to: unknown;
}): Pick<LegacyMigration, "from" | "to"> {
    const direction = migrationDirection(rule);
    if (direction === "toggle") {
        return validateToggleTargets({ where, rule, from, to });
    }
    return validateNumericTargets({ where, rule, direction, from, to });
}

/** Validate the ISO calendar date a migration is due by. */
function validateMigrationDue(where: string, raw: unknown): string {
    const due = expectNonEmptyString(where, raw);
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(due)) {
        throw new Error(`.defined.json: "${where}" must be an ISO date`);
    }
    const parsed = new Date(`${due}T00:00:00Z`);
    if (
        Number.isNaN(parsed.getTime()) ||
        parsed.toISOString().slice(0, 10) !== due
    ) {
        throw new Error(`.defined.json: "${where}" is not a calendar date`);
    }
    return due;
}

const MIGRATION_KEYS = new Set([
    "rule",
    "from",
    "to",
    "owner",
    "ticket",
    "due",
    "legacy",
]);

function validateMigration({
    where,
    raw,
}: {
    where: string;
    raw: unknown;
}): LegacyMigration {
    const entry = expectObject(where, raw);
    rejectUnknownKeys(entry, MIGRATION_KEYS, where);
    const rule = expectNonEmptyString(`${where}.rule`, entry.rule);
    const { from, to } = validateMigrationTargets({
        where,
        rule,
        from: entry.from,
        to: entry.to,
    });
    const migration: LegacyMigration = {
        rule,
        from,
        to,
        owner: expectNonEmptyString(`${where}.owner`, entry.owner),
        ticket: expectNonEmptyString(`${where}.ticket`, entry.ticket),
        due: validateMigrationDue(`${where}.due`, entry.due),
    };
    if (entry.legacy !== undefined) {
        migration.legacy = expectNonEmptyString(
            `${where}.legacy`,
            entry.legacy,
        );
    }
    return migration;
}

const LEGACY_KEYS = new Set(["purpose", "migrations"]);

function validateLegacyCodebase(
    raw: unknown,
): LegacyCodebaseConfig | undefined {
    if (isAbsent(raw)) {
        return undefined;
    }
    const entry = expectObject("legacyCodebase", raw);
    rejectUnknownKeys(entry, LEGACY_KEYS, "legacyCodebase");
    const seen = new Set<string>();
    const migrations = expectNonEmptyArray(
        "legacyCodebase.migrations",
        entry.migrations,
    ).map((migration, index) => {
        const where = `legacyCodebase.migrations[${index}]`;
        const parsed = validateMigration({ where, raw: migration });
        if (seen.has(parsed.rule)) {
            throw new Error(
                `.defined.json: "${where}" repeats the rule "${parsed.rule}" — one migration per rule`,
            );
        }
        seen.add(parsed.rule);
        return parsed;
    });
    const result: LegacyCodebaseConfig = { migrations };
    if (entry.purpose !== undefined) {
        result.purpose = expectNonEmptyString(
            "legacyCodebase.purpose",
            entry.purpose,
        );
    }
    return result;
}

function validateParsed(raw: unknown): DefinedConfig {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        throw new Error(`.defined.json: must be a JSON object`);
    }
    const obj = raw as Record<string, unknown>;
    if (obj.workflow !== undefined) {
        throw new Error(
            `.defined.json: "workflow" is retired — remove the key to install nothing, or add "workflow" to "seed" to install the gate workflow`,
        );
    }
    // Omitted version = "use the current published default image". A present
    // version must be an immutable pin; empty/null/non-string are errors.
    const version =
        obj.version === undefined ? "" : validateVersion(obj.version);
    const coverage = validateCoverage(obj.coverage);
    const node = validateNode(obj.node);
    const naming = validateNaming(obj.naming);
    const tofu = validateTofu(obj.tofu);
    const eslint = validateEslint(obj.eslint);
    const typecheck = validateTypecheck(obj.typecheck);
    const seed = validateSeed(obj.seed);
    const dotnet = validateDotnet(obj.dotnet);
    const purity = validatePurity(obj.purity);
    const scope = validateScope(obj.scope);
    const legacyCodebase = validateLegacyCodebase(obj.legacyCodebase);
    if (dotnet?.disable === true && coverage?.dotnet !== undefined) {
        throw new Error(
            `.defined.json: "dotnet.disable" cannot be combined with "coverage.dotnet"`,
        );
    }
    return {
        version,
        coverage,
        node,
        naming,
        tofu,
        eslint,
        typecheck,
        seed,
        dotnet,
        purity,
        scope,
        legacyCodebase,
    };
}

/** The base revision's config registered for this run; `undefined` = adoption. */
let baseConfig: DefinedConfig | undefined;

/** True once a base config (even an absent one) has been registered. */
let baseApplied = false;

/** The base revision's tracked files, while a ratchet session is open. */
let baseFiles: ReadonlySet<string> | null = null;

/** The extracted base tree, while a ratchet session is open. */
let baseTreeDirPath: string | null = null;

/**
 * Register the materialised base tree's directory so a rule that needs the base
 * source (the ESLint per-finding migration set) can lint it. Run-scoped, like
 * the base file inventory.
 *
 * @param dir Absolute path of the extracted base tree.
 */
export function applyBaseTreeDir(dir: string): void {
    baseTreeDirPath = dir;
}

/** Forget the registered base tree directory (end of a gate run). */
export function resetBaseTreeDir(): void {
    baseTreeDirPath = null;
}

/**
 * The extracted base tree's directory, or null when no ratchet session is open
 * (a direct step call: the stricter direction — there is no base to grandfather).
 *
 * @returns The absolute base tree path, or null.
 */
export function baseTreeDir(): string | null {
    return baseTreeDirPath;
}

/**
 * Register the base revision's tracked files so a migration can tell a
 * pre-existing file from new code. Run-scoped, like the base config.
 *
 * @param files Repo-relative paths at the base revision.
 */
export function applyBaseFiles(files: readonly string[]): void {
    baseFiles = new Set(files);
}

/** Forget the registered base file set (end of a gate run). */
export function resetBaseFiles(): void {
    baseFiles = null;
}

/**
 * The base revision's tracked paths, or null when no ratchet session is open.
 *
 * @returns A snapshot of the base inventory, or null.
 */
export function baseFileInventory(): readonly string[] | null {
    return baseFiles === null ? null : [...baseFiles];
}

/**
 * True when `file` existed at the base revision. With no base file set
 * registered (a direct step call in a test), every file reads as new, which is
 * the stricter direction: no grandfathering without evidence.
 *
 * @param file Repo-relative path to test.
 * @returns True when the path is in the registered base inventory.
 */
export function isBaseFile(file: string): boolean {
    return baseFiles?.has(file) ?? false;
}

/**
 * Register the base revision's config: every later `loadConfig` returns the
 * strictest merge of it and the working tree (lib/ratchet.mts). `undefined`
 * means the base has no `.defined.json` (first adoption), so the working
 * config is the baseline.
 *
 * This is run-scoped state: the CLI applies it once before the passes and
 * resets it afterwards, so steps keep calling `loadConfig` unchanged.
 *
 * @param base The validated base config, or `undefined` at first adoption.
 */
export function applyBaseConfig(base: DefinedConfig | undefined): void {
    baseConfig = base;
    baseApplied = true;
}

/** Forget the registered base config (end of a gate run). */
export function resetBaseConfig(): void {
    baseConfig = undefined;
    baseApplied = false;
}

/**
 * Parse and validate `.defined.json` text. The base revision's copy comes from
 * the base tree rather than the working filesystem, so the reader is shared.
 *
 * @param input The file's text.
 * @param input.content Raw JSON, exactly as committed.
 * @returns The validated config.
 * @throws On invalid JSON or a schema violation.
 */
export function parseConfigText({
    content,
}: {
    content: string;
}): DefinedConfig {
    let parsed: unknown;
    try {
        parsed = JSON.parse(content);
    } catch {
        throw new Error(`.defined.json: invalid JSON`);
    }
    return validateParsed(parsed);
}

/**
 * Read and validate .defined.json from repoRoot. Returns empty config when the
 * file is absent (coverage steps skip). With a base config registered the
 * result is the strictest merge of the base and the working tree, so a branch
 * cannot weaken a ratchet. Throws on malformed content.
 */
export async function loadConfig({
    repoRoot,
    readFileFn = readFile,
}: {
    repoRoot: string;
    readFileFn?: typeof readFile;
}): Promise<DefinedConfig> {
    const path = join(repoRoot, CONFIG_FILE);
    const working = existsSync(path)
        ? parseConfigText({ content: await readFileFn(path, "utf8") })
        : EMPTY;
    return baseApplied ? ratchetConfig({ base: baseConfig, working }) : working;
}
