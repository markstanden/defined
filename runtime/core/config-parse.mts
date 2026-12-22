// core/config-parse.mts — the pure half of the `.defined.json` reader.
//
// Parsing and schema validation touch nothing outside their argument: no
// filesystem, no environment, no clock. runtime/lib/config.mts keeps the
// reader that touches the repository, so an adapter-surface check can tell the
// two apart and so the base revision's copy is validated by the same function.

import type {
    CoverageConfig,
    CoverageMinimums,
    CoverageSatisfies,
    DefinedConfig,
    DotnetConfig,
    EslintConfig,
    LegacyCodebaseConfig,
    LegacyMigration,
    NamingConfig,
    NodeFormatter,
    NodeCheck,
    NodeChecksConfig,
    NodePackageConfig,
    PurityBoundaryRule,
    PurityConfig,
    PurityEffect,
    PurityLayerRule,
    PurityTarget,
    PurityEffectsConfig,
    ScopeConfig,
    TofuConfig,
    TypecheckConfig,
} from "../lib/config.mts";
import { hasJsTsExtension } from "./js-files.mts";
import { migrationDirection } from "./ratchet.mts";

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

const NODE_FORMATTERS = ["prettier", "oxfmt"] as const;

function validateFormatter(raw: unknown): NodeFormatter | undefined {
    if (raw === undefined) {
        return undefined;
    }
    if (
        typeof raw !== "string" ||
        !(NODE_FORMATTERS as readonly string[]).includes(raw)
    ) {
        throw new Error(
            `.defined.json: "formatter" must be "prettier" or "oxfmt"`,
        );
    }
    return raw as NodeFormatter;
}

const MINIMUM_METRICS = ["line", "branch", "function"] as const;

/** One metric entry: known name, integer percentage 0–100, or `minimum`–100. */
function validateMinimumEntry(
    key: string,
    field: string,
    metric: string,
    value: unknown,
    floor = 0,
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
        value < floor ||
        value > 100
    ) {
        throw new Error(
            floor === 0
                ? `.defined.json: "coverage.${key}.${field}.${metric}" must be an integer 0–100`
                : `.defined.json: "coverage.${key}.${field}.${metric}" must be an integer at least ${floor} and at most 100`,
        );
    }
}

function validateMinimums(
    key: string,
    raw: unknown,
    field = "minimums",
    floor = 0,
): CoverageMinimums | undefined {
    if (isAbsent(raw)) {
        return undefined;
    }
    const entry = expectObject(`coverage.${key}.${field}`, raw);
    const result: CoverageMinimums = {};
    for (const [metric, value] of Object.entries(entry)) {
        validateMinimumEntry(key, field, metric, value, floor);
        result[metric as keyof CoverageMinimums] = value as number;
    }
    return result;
}

/**
 * The adapter floor: a declared lowering for `purity.effects.allow` files. It
 * must state the line metric so the floor is never silently narrower than the
 * file floor, and every declared metric respects the house per-file minimum.
 *
 * @param key The ecosystem key, always `node`.
 * @param raw The raw `adapterMinimums` value from `.defined.json`.
 * @returns The validated floor, or undefined when absent.
 */
function validateAdapterMinimums(
    key: string,
    raw: unknown,
): CoverageMinimums | undefined {
    if (isAbsent(raw)) {
        return undefined;
    }
    const minimums = validateMinimums(key, raw, "adapterMinimums", 80);
    if (minimums?.line === undefined) {
        throw new Error(
            `.defined.json: "coverage.${key}.adapterMinimums" must state a line floor`,
        );
    }
    return minimums;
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

const COVERAGE_KEYS = new Set([
    "command",
    "minimums",
    "fileMinimums",
    "source",
    "exclude",
    "root",
]);

/**
 * `satisfies` names a `node.checks` entry the coverage command also runs, and
 * `adapterMinimums` lowers the floor for declared effect adapters. .NET has
 * neither concept, so both keys are rejected under `coverage.dotnet` rather
 * than accepted and ignored.
 */
const NODE_COVERAGE_KEYS = new Set([
    ...COVERAGE_KEYS,
    "satisfies",
    "adapterMinimums",
]);

/** `reports` merges Cobertura files and has no node analogue. */
const DOTNET_COVERAGE_KEYS = new Set([...COVERAGE_KEYS, "reports"]);

function validateCoverageEntry(key: string, raw: unknown): CoverageConfig {
    const entry = expectObject(`coverage.${key}`, raw);
    rejectUnknownKeys(
        entry,
        key === "node" ? NODE_COVERAGE_KEYS : DOTNET_COVERAGE_KEYS,
        `coverage.${key}`,
    );
    return {
        command: expectNonEmptyString(`coverage.${key}.command`, entry.command),
        minimums: validateMinimums(key, entry.minimums),
        fileMinimums: validateMinimums(
            key,
            entry.fileMinimums,
            "fileMinimums",
            80,
        ),
        ...(key === "node"
            ? {
                  adapterMinimums: validateAdapterMinimums(
                      key,
                      entry.adapterMinimums,
                  ),
              }
            : {}),
        satisfies: validateSatisfies(key, entry.satisfies),
        ...(entry.source === undefined
            ? {}
            : {
                  source: validateSelectorList(
                      `coverage.${key}.source`,
                      entry.source,
                  ),
              }),
        ...(entry.exclude === undefined
            ? {}
            : {
                  exclude: validateSelectorList(
                      `coverage.${key}.exclude`,
                      entry.exclude,
                  ),
              }),
        ...(entry.root === undefined
            ? {}
            : {
                  root: validateCoverageRoot(
                      `coverage.${key}.root`,
                      entry.root,
                  ),
              }),
        ...(key === "dotnet" && entry.reports !== undefined
            ? {
                  reports: validateSelectorList(
                      "coverage.dotnet.reports",
                      entry.reports,
                  ),
              }
            : {}),
    };
}

/** A coverage root: a repo-relative directory, `.` meaning the repo root. */
function validateCoverageRoot(where: string, raw: unknown): string {
    const normalised = withoutDotSlash(expectNonEmptyString(where, raw));
    if (normalised === ".") {
        return "";
    }
    if (!isRepoRelativePath(normalised)) {
        throw new Error(
            `.defined.json: "${where}" must be a repo-relative directory`,
        );
    }
    return normalised;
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

const DOTNET_KEYS = new Set(["disable", "workspaces", "testProjects"]);

const DOTNET_WORKSPACE_SUFFIXES = [".sln", ".slnx", ".csproj"] as const;
const DOTNET_TEST_PROJECT_SUFFIXES = [".csproj"] as const;

/** A repo-relative solution or project path: no glob, no escape, no absolute. */
function validateDotnetPath({
    where,
    raw,
    suffixes,
    label,
}: {
    where: string;
    raw: unknown;
    suffixes: readonly string[];
    label: string;
}): string {
    const path = withoutDotSlash(expectNonEmptyString(where, raw));
    if (
        !isRepoRelativePath(path) ||
        path.includes("*") ||
        path.includes("?") ||
        !suffixes.some((suffix) => path.endsWith(suffix))
    ) {
        throw new Error(
            `.defined.json: "${where}" must be a repo-relative ${label} path`,
        );
    }
    return path;
}

function validateDotnetWorkspace(where: string, raw: unknown): string {
    return validateDotnetPath({
        where,
        raw,
        suffixes: DOTNET_WORKSPACE_SUFFIXES,
        label: "*.sln, *.slnx or *.csproj",
    });
}

function validateDotnetWorkspaces(raw: unknown): string[] {
    return dedupeBy(
        expectNonEmptyArray("dotnet.workspaces", raw).map((path, index) =>
            validateDotnetWorkspace(`dotnet.workspaces[${index}]`, path),
        ),
        (path) => path,
    );
}

function validateDotnetTestProject(where: string, raw: unknown): string {
    return validateDotnetPath({
        where,
        raw,
        suffixes: DOTNET_TEST_PROJECT_SUFFIXES,
        label: "*.csproj",
    });
}

function validateDotnetTestProjects(raw: unknown): string[] {
    return dedupeBy(
        expectNonEmptyArray("dotnet.testProjects", raw).map((path, index) =>
            validateDotnetTestProject(`dotnet.testProjects[${index}]`, path),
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
        ...(entry.testProjects === undefined
            ? {}
            : { testProjects: validateDotnetTestProjects(entry.testProjects) }),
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
    if (result.disable === true && result.testProjects !== undefined) {
        throw new Error(
            `.defined.json: "dotnet.disable" cannot be combined with "dotnet.testProjects"`,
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
    "layers",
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

const BOUNDARY_KEYS = new Set(["from", "deny", "allow"]);

/** One import-direction rule: `from` plus exactly one of `deny` and `allow`. */
function validateBoundaryRule(where: string, raw: unknown): PurityBoundaryRule {
    const entry = expectObject(where, raw);
    rejectUnknownKeys(entry, BOUNDARY_KEYS, where);
    const declared = [entry.deny, entry.allow].filter(
        (list) => list !== undefined,
    );
    if (declared.length !== 1) {
        throw new Error(
            `.defined.json: "${where}" must declare exactly one of "deny" or "allow"`,
        );
    }
    const from = validateSelectorList(`${where}.from`, entry.from);
    if (entry.deny !== undefined) {
        return {
            from,
            deny: validateSelectorList(`${where}.deny`, entry.deny),
        };
    }
    return {
        from,
        allow: validateSelectorList(`${where}.allow`, entry.allow),
    };
}

function validateBoundaries(raw: unknown): PurityBoundaryRule[] {
    return expectNonEmptyArray("purity.boundaries", raw).map((entry, index) =>
        validateBoundaryRule(`purity.boundaries[${index}]`, entry),
    );
}

const LAYER_KEYS = new Set(["rank", "selectors"]);

/** A declared rank: a non-negative integer, unique across the list. */
function validateNonNegativeInteger(where: string, raw: unknown): number {
    if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0) {
        throw new Error(
            `.defined.json: "${where}" must be a non-negative integer`,
        );
    }
    return raw;
}

/** One ranked layer: its rank and the selectors naming its files. */
function validateLayerRule(where: string, raw: unknown): PurityLayerRule {
    const entry = expectObject(where, raw);
    rejectUnknownKeys(entry, LAYER_KEYS, where);
    return {
        rank: validateNonNegativeInteger(`${where}.rank`, entry.rank),
        selectors: validateSelectorList(`${where}.selectors`, entry.selectors),
    };
}

function validateLayers(raw: unknown): PurityLayerRule[] {
    const layers = expectNonEmptyArray("purity.layers", raw).map(
        (entry, index) => validateLayerRule(`purity.layers[${index}]`, entry),
    );
    if (new Set(layers.map((layer) => layer.rank)).size !== layers.length) {
        throw new Error(
            `.defined.json: "purity.layers" must declare each rank once`,
        );
    }
    return layers;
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
    if (entry.layers !== undefined) {
        result.layers = validateLayers(entry.layers);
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
    const formatter = validateFormatter(obj.formatter);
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
        formatter,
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
