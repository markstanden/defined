// core/ratchet.mts — the strictest merge of the base and working config.
//
// The gate stops trusting the branch's `.defined.json`: it reads the config at
// the base revision (the PR base, or `origin/HEAD` locally) and takes the
// stricter of the two, setting by setting. Tightening applies immediately;
// a weakening is ignored on the branch and takes effect only once it is on the
// base, after a deliberate, reviewed merge. An agent cannot get green by
// lowering a floor in the same PR.
//
// The merge is pure: both configs arrive already validated, no filesystem and
// no clock. `base` is `undefined` at first adoption (the base tree has no
// `.defined.json`), where the working config is taken as-is and the caller
// reports the adoption notice.
//
// The policy, in one table (the Phase 0.5 effective-config table):
//   coverage minimums           higher wins; an absent value is the house 80
//   coverage fileMinimums       higher wins among declared metrics; absent
//                               stays absent so the step applies the house
//                               default (100/100/100 node, capped line .NET)
//                               without hiding a migration's `from`
//   coverage adapterMinimums    higher wins per metric; absent = fileMinimums
//   coverage source/exclude/root  base-governed once a population exists:
//                               `source` unions, `exclude` keeps base entries
//                               the branch also lists, a branch `root` is
//                               ignored
//   coverage reports           union; base reports kept, a branch may add
//   coverage command            the working command governs once the base
//                               declares `source`; otherwise the base command
//                               governs while it exists
//   coverage satisfies          base-governed while the base declares it
//   eslint complexity ceilings  lower wins; `false` (dropped) is weakest
//   eslint requireJsdoc         dropped only when both sides drop it
//   eslint recommended          dropped only when both sides drop it
//   step disable flags          disabled only when both sides disable
//   scope.include               union; an absent side keeps the whole repo
//   tofu.dirs                   union; an absent side keeps auto-discovery
//   node checks                 union by name; the base definition governs
//   dotnet.workspaces           union; a present list adds to discovery
//   dotnet.testProjects         union; base entries kept, a list adds to the
//                               judged test projects
//   purity.pureModules          union; a base selector matching no working
//                               non-test JS/TS file is dropped so a moved or
//                               deleted path leaves no stale selector, while a
//                               working selector stays checked
//   purity.effects.scope        union
//   purity.boundaries           union, deduped
//   purity.layers               union by rank, selectors deduped
//   purity.commands/queries     union, deduped
//   purity.effects.allow        base entries only, plus a working entry whose
//                               path is absent from the base file inventory or
//                               outside the base frontier's scope; a narrowed
//                               capability and a removed adapter apply, a path
//                               inside the base frontier keeps base capabilities,
//                               and a new adapter file path or a path outside the
//                               base scope takes the new capability
//   seed                        union
//   legacyCodebase.migrations   base entries kept; a working entry applies
//                               only when its target is stricter
//
// A command cannot be ordered by strictness. A coverage command is safe to
// follow the branch only when the base pins the checked set with `source`:
// then a branch command that hides a base file still fails the population
// check, so widening the command (a new selector, a new directory) is not a
// weakening. Without a base population the command *is* the population, so
// the base's command governs and a branch change is ignored. `satisfies` and
// a node check's command (with a package's restore setting) stay base-governed
// while the base declares them: changing those is a base-level decision. The
// image `version` follows the working tree: the launcher resolves it and the
// gate never uses it.

import { matchesGlob } from "./glob.mts";
import { hasJsTsExtension, isTestFile } from "./js-files.mts";
import { compareStrings } from "./purity.mts";

import type {
    CoverageConfig,
    CoverageMinimums,
    DefinedConfig,
    DotnetConfig,
    EslintConfig,
    LegacyCodebaseConfig,
    LegacyMigration,
    NodeCheck,
    NodeChecksConfig,
    NodePackageConfig,
    PurityBoundaryRule,
    PurityConfig,
    PurityLayerRule,
    PurityEffect,
    PurityTarget,
    ScopeConfig,
    TofuConfig,
    TypecheckConfig,
} from "../lib/config.mts";

/** The direction a migration rule moves a setting. */
export type MigrationDirection = "higher" | "lower" | "toggle";

/** A migration over a numeric ratchet that higher values make stricter. */
const COVERAGE_MIGRATION_RE = /^coverage\.(minimums|fileMinimums)\.(line|branch|function)$/u;

/** Migration rules whose numeric ratchet is a ceiling (lower is stricter). */
const ESLINT_CEILING_MIGRATIONS: ReadonlySet<string> = new Set([
    "eslint.complexityMax",
    "eslint.cognitiveComplexityMax",
]);

/**
 * The direction a migration rule moves: a coverage percentage rises, an ESLint
 * complexity ceiling falls, and any other rule id is a gate toggle
 * (`from: "off"`, `to: "on"`). An unknown rule therefore takes the toggle
 * form, and a mistyped threshold fails its shape check rather than passing as
 * an unenforceable promise.
 *
 * @param rule The migration's rule name, exactly as `.defined.json` spells it.
 * @returns `"higher"`, `"lower"` or `"toggle"`.
 */
export function migrationDirection(rule: string): MigrationDirection {
    if (COVERAGE_MIGRATION_RE.test(rule)) {
        return "higher";
    }
    if (ESLINT_CEILING_MIGRATIONS.has(rule)) {
        return "lower";
    }
    return "toggle";
}

/** The house line floor when `.defined.json` declares no aggregate minimum. */
export const HOUSE_COVERAGE_LINE = 80;

/** The house complexity ceiling when `.defined.json` declares none. */
export const HOUSE_COMPLEXITY_MAX = 10;

/** True when neither side declares the section at all. */
function bothAbsent(left: unknown, right: unknown): boolean {
    return left === undefined && right === undefined;
}

/** Union two selector/threshold lists, first-seen order, duplicates dropped. */
function unionLists<T>(left: T[] | undefined, right: T[] | undefined): T[] {
    const result: T[] = [];
    const seen = new Set<string>();
    for (const value of [...(left ?? []), ...(right ?? [])]) {
        const key = JSON.stringify(value);
        if (!seen.has(key)) {
            seen.add(key);
            result.push(value);
        }
    }
    return result;
}

/** The stricter of two coverage values; an absent metric falls back. */
function maxCoverage(left: number | undefined, right: number | undefined, absent: number): number {
    return Math.max(left ?? absent, right ?? absent);
}

/** The higher of two optional values; absent on both stays absent. */
function maxDefined(left: number | undefined, right: number | undefined): number | undefined {
    if (left === undefined && right === undefined) {
        return undefined;
    }
    return Math.max(left ?? 0, right ?? 0);
}

/** A per-file floor with its line metric always stated. */
type FileFloor = CoverageMinimums & { line: number };

/**
 * The house per-file floor when `.defined.json` declares no `fileMinimums`:
 * 100/100/100 for every file the per-file check judges. A repo that cannot
 * meet it stages the raise with a dated `legacyCodebase` migration. The
 * aggregate minimums never cap it.
 *
 * @returns The strict per-file floor for node coverage.
 */
export function defaultFileMinimums(): FileFloor {
    return { line: 100, branch: 100, function: 100 };
}

/**
 * The per-file floor for a report format with no per-file function metric
 * (Cobertura, so .NET coverage): the line only, capped at the house 80 so a
 * repo below the house line keeps its own aggregate as the floor. .NET has no
 * impure-edge declaration mechanism, so it keeps this floor rather than the
 * node 100/100/100 default.
 *
 * @param input The coverage entry whose aggregate sets the cap.
 * @param input.minimums The entry's whole-report minimums, if declared.
 * @returns A line-only floor, never above the aggregate line.
 */
export function cappedLineFileMinimums({ minimums }: { minimums?: CoverageMinimums }): FileFloor {
    return {
        line: Math.min(HOUSE_COVERAGE_LINE, minimums?.line ?? HOUSE_COVERAGE_LINE),
    };
}

/**
 * Merge the two sides' declared file floors. A declaration is the repo's
 * floor, not a weakening of a previous one: an undeclared side has no opinion,
 * so a declared lower floor applies as written and is reviewed in the config
 * diff. An undeclared metric stays absent: the step applies the house default
 * to an absent floor, and materialising it here would make the migration
 * grandfathering read the default as a declared floor.
 */
function mergeFileMinimums({
    base,
    working,
}: {
    base: CoverageConfig;
    working: CoverageConfig;
}): CoverageMinimums | undefined {
    const merged: CoverageMinimums = {};
    for (const metric of ["line", "branch", "function"] as const) {
        const value = maxDefined(base.fileMinimums?.[metric], working.fileMinimums?.[metric]);
        if (value !== undefined) {
            merged[metric] = value;
        }
    }
    return Object.keys(merged).length === 0 ? undefined : merged;
}

/** Merge the whole-report minimums: higher per metric, absent means the house. */
function mergeMinimums({
    base,
    working,
}: {
    base: CoverageConfig;
    working: CoverageConfig;
}): CoverageMinimums {
    const merged: CoverageMinimums = {
        line: maxCoverage(base.minimums?.line, working.minimums?.line, HOUSE_COVERAGE_LINE),
    };
    for (const metric of ["branch", "function"] as const) {
        const value = maxDefined(base.minimums?.[metric], working.minimums?.[metric]);
        if (value !== undefined) {
            merged[metric] = value;
        }
    }
    return merged;
}

/**
 * Merge the two sides' declared adapter floors. Higher wins per metric, an
 * undeclared side has no opinion, and a floor absent on both sides stays absent
 * so adapters face `fileMinimums`.
 */
function mergeAdapterMinimums({
    base,
    working,
}: {
    base: CoverageConfig;
    working: CoverageConfig;
}): CoverageMinimums | undefined {
    if (base.adapterMinimums === undefined && working.adapterMinimums === undefined) {
        return undefined;
    }
    const merged: CoverageMinimums = {};
    for (const metric of ["line", "branch", "function"] as const) {
        const value = maxDefined(base.adapterMinimums?.[metric], working.adapterMinimums?.[metric]);
        if (value !== undefined) {
            merged[metric] = value;
        }
    }
    return merged;
}

/**
 * One entry with its absent aggregate materialised: the house line. An
 * undeclared per-file floor stays absent so the step applies the ecosystem's
 * default and a migration's `from` is not clamped to it.
 *
 * @param entry The lone coverage entry to normalise.
 * @returns The entry with `minimums` always stated.
 */
function normaliseCoverageEntry(entry: CoverageConfig): CoverageConfig {
    const fileMinimums = mergeFileMinimums({ base: entry, working: entry });
    return {
        command: entry.command,
        minimums: mergeMinimums({ base: entry, working: entry }),
        ...(fileMinimums === undefined ? {} : { fileMinimums }),
        ...(entry.adapterMinimums === undefined ? {} : { adapterMinimums: entry.adapterMinimums }),
        ...(entry.satisfies === undefined ? {} : { satisfies: entry.satisfies }),
        ...(entry.source === undefined ? {} : { source: entry.source }),
        ...(entry.exclude === undefined ? {} : { exclude: entry.exclude }),
        ...(entry.root === undefined ? {} : { root: entry.root }),
        ...(entry.reports === undefined ? {} : { reports: entry.reports }),
    };
}

/**
 * Selector lists merge upward: a branch may add an item, never remove a base
 * one, so a population or report set cannot be narrowed in the same PR.
 */
function mergeSelectorUnion(
    base: string[] | undefined,
    working: string[] | undefined,
): string[] | undefined {
    const merged = unionLists(base, working);
    return merged.length === 0 ? undefined : merged;
}

/**
 * Exclusions merge base-only once a population exists: a branch may remove one
 * (stricter), never add one. When the base declares no `source`, the branch is
 * adopting the check and its exclusions apply as written; there is no existing
 * population to weaken.
 */
function mergeExclude({
    base,
    working,
    baseHasSource,
}: {
    base: string[] | undefined;
    working: string[] | undefined;
    baseHasSource: boolean;
}): string[] | undefined {
    if (!baseHasSource) {
        return working;
    }
    if (base === undefined) {
        return undefined;
    }
    if (working === undefined) {
        return undefined;
    }
    const kept = new Set(working);
    const merged = base.filter((value) => kept.has(value));
    return merged.length === 0 ? undefined : merged;
}

/** The population settings merged into one coverage entry. */
function mergePopulation({
    base,
    working,
}: {
    base: CoverageConfig;
    working: CoverageConfig;
}): Pick<CoverageConfig, "source" | "exclude" | "root"> {
    const merged: Pick<CoverageConfig, "source" | "exclude" | "root"> = {};
    // The report root is a path mapping, not a floor. Once the base declares a
    // population, its root governs and a branch change is ignored; before that,
    // the branch is adopting the check and its root applies.
    const baseHasSource = base.source !== undefined;
    if (baseHasSource) {
        if (base.root !== undefined) {
            merged.root = base.root;
        }
    } else if (working.root !== undefined) {
        merged.root = working.root;
    }
    const source = mergeSelectorUnion(base.source, working.source);
    if (source !== undefined) {
        merged.source = source;
    }
    const exclude = mergeExclude({
        base: base.exclude,
        working: working.exclude,
        baseHasSource,
    });
    if (exclude !== undefined) {
        merged.exclude = exclude;
    }
    return merged;
}

/**
 * Merge one ecosystem's coverage entry. Both sides present: the command
 * follows the working tree once the base declares a `source` population (the
 * base command otherwise), the population and `satisfies` wiring stay
 * base-governed, and the floors merge upward. A removed entry is ignored, and
 * a lone entry still declares its effective floors.
 *
 * @param base The base-revision entry, if any.
 * @param working The branch's entry, if any.
 * @returns The merged entry, or undefined when both sides are absent.
 */
function mergeCoverageEntry(
    base: CoverageConfig | undefined,
    working: CoverageConfig | undefined,
): CoverageConfig | undefined {
    if (base === undefined) {
        return working === undefined ? undefined : normaliseCoverageEntry(working);
    }
    if (working === undefined) {
        return normaliseCoverageEntry(base);
    }
    const fileMinimums = mergeFileMinimums({ base, working });
    const adapterMinimums = mergeAdapterMinimums({ base, working });
    const reports = mergeSelectorUnion(base.reports, working.reports);
    const merged: CoverageConfig = {
        // A command cannot be ordered by strictness. Once the base pins the
        // population with `source`, a branch may widen what its command runs
        // and measures without shrinking the checked set, so the working
        // command governs. Without a base population the command *is* the
        // population, so the base governs and a branch change is ignored.
        command: base.source === undefined ? base.command : working.command,
        minimums: mergeMinimums({ base, working }),
        ...(fileMinimums === undefined ? {} : { fileMinimums }),
        ...(adapterMinimums === undefined ? {} : { adapterMinimums }),
        ...(reports === undefined ? {} : { reports }),
        ...mergePopulation({ base, working }),
    };
    if (base.satisfies !== undefined) {
        merged.satisfies = base.satisfies;
    }
    return merged;
}

function mergeCoverage(
    base: DefinedConfig["coverage"],
    working: DefinedConfig["coverage"],
): DefinedConfig["coverage"] {
    const node = mergeCoverageEntry(base?.node, working?.node);
    const dotnet = mergeCoverageEntry(base?.dotnet, working?.dotnet);
    if (node === undefined && dotnet === undefined) {
        return undefined;
    }
    const merged: NonNullable<DefinedConfig["coverage"]> = {};
    if (node !== undefined) {
        merged.node = node;
    }
    if (dotnet !== undefined) {
        merged.dotnet = dotnet;
    }
    return merged;
}

/** The stricter of two complexity ceilings; absent is the house 10, false is off. */
function mergeCeiling(
    left: number | false | undefined,
    right: number | false | undefined,
): number | false | undefined {
    if (left === undefined && right === undefined) {
        return undefined;
    }
    const values = [left ?? HOUSE_COMPLEXITY_MAX, right ?? HOUSE_COMPLEXITY_MAX].filter(
        (value): value is number => value !== false,
    );
    return values.length === 0 ? false : Math.min(...values);
}

/** The ESLint complexity-ceiling keys. */
type CeilingKey = "complexityMax" | "cognitiveComplexityMax";

/** The ESLint opt-out switches. */
type SwitchKey = "disable" | "requireJsdoc" | "recommended";

/** Merge the complexity ceilings: lower wins, `false` is the weakest. */
function mergeEslintCeilings(
    left: EslintConfig,
    right: EslintConfig,
): Pick<EslintConfig, CeilingKey> {
    const merged: Pick<EslintConfig, CeilingKey> = {};
    for (const key of ["complexityMax", "cognitiveComplexityMax"] as const) {
        const value = mergeCeiling(left[key], right[key]);
        if (value !== undefined) {
            merged[key] = value;
        }
    }
    return merged;
}

/** Merge the step switch and the opt-out flags: only both sides weaken. */
function mergeEslintSwitches(
    left: EslintConfig,
    right: EslintConfig,
): Pick<EslintConfig, SwitchKey> {
    const merged: Pick<EslintConfig, SwitchKey> = {};
    if (left.disable === true && right.disable === true) {
        merged.disable = true;
    }
    for (const key of ["requireJsdoc", "recommended"] as const) {
        if (left[key] === false && right[key] === false) {
            merged[key] = false;
        }
    }
    return merged;
}

function mergeEslint(
    base: EslintConfig | undefined,
    working: EslintConfig | undefined,
): EslintConfig | undefined {
    if (bothAbsent(base, working)) {
        return undefined;
    }
    const left = base ?? {};
    const right = working ?? {};
    const merged: EslintConfig = {
        ...mergeEslintSwitches(left, right),
        ...mergeEslintCeilings(left, right),
    };
    return Object.keys(merged).length === 0 ? undefined : merged;
}

function mergeTypecheck(
    base: TypecheckConfig | undefined,
    working: TypecheckConfig | undefined,
): TypecheckConfig | undefined {
    const disabled = base?.disable === true && working?.disable === true;
    return disabled ? { disable: true } : undefined;
}

function mergeDotnet(
    base: DotnetConfig | undefined,
    working: DotnetConfig | undefined,
): DotnetConfig | undefined {
    if (bothAbsent(base, working)) {
        return undefined;
    }
    const left = base ?? {};
    const right = working ?? {};
    const workspaces = unionLists(left.workspaces, right.workspaces);
    const testProjects = unionLists(left.testProjects, right.testProjects);
    const merged: DotnetConfig = {
        ...(left.disable === true && right.disable === true ? { disable: true } : {}),
        ...(workspaces.length > 0 ? { workspaces } : {}),
        ...(testProjects.length > 0 ? { testProjects } : {}),
    };
    return Object.keys(merged).length === 0 ? undefined : merged;
}

function mergeScope(
    base: ScopeConfig | undefined,
    working: ScopeConfig | undefined,
): ScopeConfig | undefined {
    if (base?.include === undefined || working?.include === undefined) {
        return undefined;
    }
    return { include: unionLists(base.include, working.include) };
}

function mergeTofu(
    base: TofuConfig | undefined,
    working: TofuConfig | undefined,
): TofuConfig | undefined {
    if (base?.dirs === undefined && working?.dirs === undefined) {
        return undefined;
    }
    if (base?.dirs === undefined || working?.dirs === undefined) {
        // An absent `dirs` is auto-discovery, which sees at least the declared
        // set: the widening side wins, as with an absent scope.
        return undefined;
    }
    return { dirs: unionLists(base.dirs, working.dirs) };
}

/** Dedupe targets by file and binding name, first-seen order. */
function unionTargets(
    left: PurityTarget[] | undefined,
    right: PurityTarget[] | undefined,
): PurityTarget[] {
    const result: PurityTarget[] = [];
    const seen = new Set<string>();
    for (const target of [...(left ?? []), ...(right ?? [])]) {
        const key = `${target.file}\0${target.name}`;
        if (!seen.has(key)) {
            seen.add(key);
            result.push(target);
        }
    }
    return result;
}

/** Union ranked layers by rank, unioning each rank's selectors. */
function unionLayers(
    left: PurityLayerRule[] | undefined,
    right: PurityLayerRule[] | undefined,
): PurityLayerRule[] {
    const byRank = new Map<number, string[]>();
    for (const layer of [...(left ?? []), ...(right ?? [])]) {
        byRank.set(layer.rank, unionLists(byRank.get(layer.rank) ?? [], layer.selectors));
    }
    return [...byRank].map(([rank, selectors]) => ({ rank, selectors }));
}

/** A copy of a selector list in code-unit order, for order-free identity keys. */
function orderedSelectors(selectors: readonly string[]): string[] {
    return [...selectors].sort(compareStrings);
}

/**
 * Dedupe boundary rules by their selectors, first-seen order. Selector order
 * is not identity: a rule whose lists are only reordered is the same rule.
 */
function unionBoundaries(
    left: PurityBoundaryRule[] | undefined,
    right: PurityBoundaryRule[] | undefined,
): PurityBoundaryRule[] {
    const result: PurityBoundaryRule[] = [];
    const seen = new Set<string>();
    for (const rule of [...(left ?? []), ...(right ?? [])]) {
        // Both target lists are keyed: an `allow` rule and a `deny` rule may
        // share a `from`, and two `allow` rules may differ only in `allow`.
        const key = JSON.stringify({
            from: orderedSelectors(rule.from),
            deny: rule.deny === undefined ? null : orderedSelectors(rule.deny),
            allow: rule.allow === undefined ? null : orderedSelectors(rule.allow),
        });
        if (!seen.has(key)) {
            seen.add(key);
            result.push(rule);
        }
    }
    return result;
}

/**
 * Merge one adapter's capabilities: the intersection, in the base's order. A
 * narrowed set tightens; a widened one is ignored. An empty intersection drops
 * the adapter, so the file becomes an unexempted frontier file. A working entry
 * for a path absent from the base file inventory applies as declared, and so
 * does the first entry for a base-tracked path the base frontier did not judge
 * (a branch widening the scope must declare the files it newly judges); a path
 * already inside the base frontier stays base-only. An unavailable inventory
 * (null or omitted) keeps every working-only entry ignored.
 *
 * @param input The two allow maps, the base revision's tracked paths and base scope.
 * @param input.base The base allow map.
 * @param input.working The working tree's allow map.
 * @param input.baseFiles Base revision's tracked paths, or null/undefined when
 *   the inventory is unavailable.
 * @param input.baseScope Base frontier scope selectors; omitted keeps the
 *   conservative base-tracked rule.
 * @returns A new allow map; the inputs are not written.
 */
export function mergeAllow({
    base,
    working,
    baseFiles,
    baseScope,
}: {
    base: Readonly<Record<string, readonly PurityEffect[]>>;
    working: Readonly<Record<string, readonly PurityEffect[]>>;
    baseFiles: readonly string[] | null | undefined;
    baseScope?: readonly string[] | null;
}): Record<string, PurityEffect[]> {
    const merged: Record<string, PurityEffect[]> = {};
    for (const [file, effects] of Object.entries(base)) {
        const workingEffects = working[file];
        if (workingEffects === undefined) {
            continue;
        }
        const kept = effects.filter((effect) => workingEffects.includes(effect));
        if (kept.length > 0) {
            merged[file] = kept;
        }
    }
    return {
        ...merged,
        ...newAllowEntries({ base, working, baseFiles, baseScope }),
    };
}

/**
 * The working allow entries the branch may introduce: a new file, or the
 * first declaration for a tracked file the base frontier did not judge. A
 * path inside the base frontier is never extended from the branch.
 *
 * @param input The two allow maps, the base tracked paths and base scope.
 * @param input.base The base allow map.
 * @param input.working The working tree's allow map.
 * @param input.baseFiles Base revision's tracked paths, or null/undefined when
 *   the inventory is unavailable.
 * @param input.baseScope Base frontier scope selectors; omitted means every
 *   tracked path is treated as already judged.
 * @returns A new map of working-only entries.
 */
function newAllowEntries({
    base,
    working,
    baseFiles,
    baseScope,
}: {
    base: Readonly<Record<string, readonly PurityEffect[]>>;
    working: Readonly<Record<string, readonly PurityEffect[]>>;
    baseFiles: readonly string[] | null | undefined;
    baseScope?: readonly string[] | null;
}): Record<string, PurityEffect[]> {
    const added: Record<string, PurityEffect[]> = {};
    if (baseFiles === null || baseFiles === undefined) {
        return added;
    }
    const inventory = new Set(baseFiles);
    for (const [file, effects] of Object.entries(working)) {
        if (Object.hasOwn(base, file)) {
            continue;
        }
        const judgedByBase =
            baseScope === undefined ||
            baseScope === null ||
            baseScope.some((selector) => matchesGlob({ selector, file }));
        if (!inventory.has(file) || !judgedByBase) {
            added[file] = [...effects];
        }
    }
    return added;
}

function mergeEffects(
    base: PurityConfig["effects"],
    working: PurityConfig["effects"],
    baseFiles: readonly string[] | null | undefined,
): PurityConfig["effects"] {
    if (base === undefined || working === undefined) {
        // A removed frontier is ignored; a new one applies (the base had none).
        return base ?? working;
    }
    return {
        scope: unionLists(base.scope, working.scope),
        allow: mergeAllow({
            base: base.allow,
            working: working.allow,
            baseFiles,
            baseScope: base.scope,
        }),
    };
}

/** True when `selector` matches a working non-test JS/TS file. */
function selectorHasWorkingFile({
    selector,
    workingFiles,
}: {
    selector: string;
    workingFiles: readonly string[];
}): boolean {
    return workingFiles.some(
        (file) =>
            hasJsTsExtension({ file }) && !isTestFile({ file }) && matchesGlob({ selector, file }),
    );
}

/**
 * The union of base and working `pureModules` selectors. A base selector with
 * no matching working file is stale after a move or deletion and is dropped;
 * a working selector is always kept so the purity step still rejects its own
 * stale entry. Without a working inventory the base selectors are kept.
 */
function mergePureModules({
    base,
    working,
    workingFiles,
}: {
    base: string[] | undefined;
    working: string[] | undefined;
    workingFiles: readonly string[] | null | undefined;
}): string[] {
    const baseSelectors = base ?? [];
    const keptBase =
        workingFiles == null
            ? baseSelectors
            : baseSelectors.filter((selector) =>
                  selectorHasWorkingFile({ selector, workingFiles }),
              );
    return unionLists(keptBase, working);
}

/** The purity list fields that merge by union, each omitted when empty. */
function mergePurityLists(
    left: PurityConfig,
    right: PurityConfig,
    workingFiles: readonly string[] | null | undefined,
): PurityConfig {
    const merged: PurityConfig = {};
    const pureModules = mergePureModules({
        base: left.pureModules,
        working: right.pureModules,
        workingFiles,
    });
    const fields = [
        ["pureModules", pureModules],
        ["commands", unionTargets(left.commands, right.commands)],
        ["queries", unionTargets(left.queries, right.queries)],
        ["boundaries", unionBoundaries(left.boundaries, right.boundaries)],
        ["layers", unionLayers(left.layers, right.layers)],
    ] as const;
    for (const [key, value] of fields) {
        if (value.length > 0) {
            Object.assign(merged, { [key]: value });
        }
    }
    return merged;
}

function mergePurity(
    base: PurityConfig | undefined,
    working: PurityConfig | undefined,
    baseFiles: readonly string[] | null | undefined,
    workingFiles: readonly string[] | null | undefined,
): PurityConfig | undefined {
    if (bothAbsent(base, working)) {
        return undefined;
    }
    const left = base ?? {};
    const right = working ?? {};
    const merged = mergePurityLists(left, right, workingFiles);
    const effects = mergeEffects(left.effects, right.effects, baseFiles);
    if (effects !== undefined) {
        merged.effects = effects;
    }
    return Object.keys(merged).length === 0 ? undefined : merged;
}

/** Dedupe checks by name, first-seen order. */
function unionChecks(left: NodeCheck[], right: NodeCheck[]): NodeCheck[] {
    const result: NodeCheck[] = [];
    const seen = new Set<string>();
    for (const check of [...left, ...right]) {
        if (!seen.has(check.name)) {
            seen.add(check.name);
            result.push(check);
        }
    }
    return result;
}

function packageKey(pkg: NodePackageConfig): string {
    return pkg.dir ?? "";
}

/** Merge one package's checks by name; the base's definition governs. */
function mergePackage(base: NodePackageConfig, working: NodePackageConfig): NodePackageConfig {
    return {
        ...(base.dir === undefined ? {} : { dir: base.dir }),
        install: base.install,
        checks: unionChecks(base.checks, working.checks),
    };
}

function mergeNode(
    base: NodeChecksConfig | undefined,
    working: NodeChecksConfig | undefined,
): NodeChecksConfig | undefined {
    if (base === undefined || working === undefined) {
        return base ?? working;
    }
    const workingByKey = new Map(working.packages.map((pkg) => [packageKey(pkg), pkg]));
    const packages: NodePackageConfig[] = [];
    const seen = new Set<string>();
    for (const pkg of base.packages) {
        const key = packageKey(pkg);
        const other = workingByKey.get(key);
        packages.push(other === undefined ? pkg : mergePackage(pkg, other));
        seen.add(key);
    }
    for (const pkg of working.packages) {
        const key = packageKey(pkg);
        if (!seen.has(key)) {
            packages.push(pkg);
            seen.add(key);
        }
    }
    return { packages };
}

/** True when `candidate` sets a stricter target than `incumbent`. */
function tighterMigration(candidate: LegacyMigration, incumbent: LegacyMigration): boolean {
    if (migrationDirection(candidate.rule) === "higher") {
        return Number(candidate.to) > Number(incumbent.to);
    }
    if (migrationDirection(candidate.rule) === "lower") {
        return Number(candidate.to) < Number(incumbent.to);
    }
    // A toggle has one shape (off to on); an existing toggle migration is
    // already at its target.
    return false;
}

/** Refuse a migration whose staged check the base does not declare. */
function assertMigrationSupported({
    entry,
    base,
}: {
    entry: LegacyMigration;
    base: DefinedConfig;
}): void {
    if (!entry.rule.startsWith("coverage.")) {
        return;
    }
    if (base.coverage?.node === undefined && base.coverage?.dotnet === undefined) {
        throw new Error(
            `.defined.json: legacyCodebase migration "${entry.rule}" needs a base coverage entry — a migration stages existing code, so the base must declare the check`,
        );
    }
}

function mergeMigrations({
    base,
    working,
    baseConfig,
}: {
    base: LegacyMigration[];
    working: LegacyMigration[];
    baseConfig: DefinedConfig;
}): LegacyMigration[] {
    const byRule = new Map<string, LegacyMigration>();
    for (const entry of base) {
        byRule.set(entry.rule, entry);
    }
    for (const entry of working) {
        const incumbent = byRule.get(entry.rule);
        if (incumbent === undefined || tighterMigration(entry, incumbent)) {
            byRule.set(entry.rule, entry);
            assertMigrationSupported({ entry, base: baseConfig });
        }
    }
    return [...byRule.values()];
}

function mergeLegacyCodebase({
    base,
    working,
    baseConfig,
}: {
    base: LegacyCodebaseConfig | undefined;
    working: LegacyCodebaseConfig | undefined;
    baseConfig: DefinedConfig;
}): LegacyCodebaseConfig | undefined {
    if (bothAbsent(base, working)) {
        return undefined;
    }
    const left: LegacyCodebaseConfig = base ?? { migrations: [] };
    const right: LegacyCodebaseConfig = working ?? { migrations: [] };
    const migrations = mergeMigrations({
        base: left.migrations,
        working: right.migrations,
        baseConfig,
    });
    if (migrations.length === 0) {
        return undefined;
    }
    const merged: LegacyCodebaseConfig = { migrations };
    const purpose = left.purpose ?? right.purpose;
    if (purpose !== undefined) {
        merged.purpose = purpose;
    }
    return merged;
}

function mergeSeed(
    base: DefinedConfig["seed"],
    working: DefinedConfig["seed"],
): DefinedConfig["seed"] {
    const seed = unionLists(base, working);
    return seed.length === 0 ? undefined : seed;
}

/** One working allow entry the base-commit ratchet ignored for a base-tracked path. */
export interface IgnoredAllowEntry {
    /** The base-tracked path whose working allow entry was ignored. */
    readonly path: string;
    /** The capabilities the working config declares for the path. */
    readonly working: readonly PurityEffect[];
    /** The capabilities the ratchet enforces for the path. */
    readonly effective: readonly PurityEffect[];
}

/** Working settings the base-commit ratchet ignored on this run. */
export interface IgnoredRatchetConfig {
    /** Top-level config keys whose working setting the ratchet overrode. */
    readonly sections: readonly string[];
    /** Base node checks the working config removed; the ratchet keeps them. */
    readonly removedNodeChecks: readonly string[];
    /** Existing-path allow entries whose working capabilities the ratchet ignored. */
    readonly allowEntries: readonly IgnoredAllowEntry[];
}

/** One base package's checks that the working config no longer lists. */
function removedChecksForPackage({
    pkg,
    workingPackages,
}: {
    pkg: NodePackageConfig;
    workingPackages: ReadonlyMap<string, NodePackageConfig>;
}): string[] {
    const key = packageKey(pkg);
    const workingChecks = new Set(
        (workingPackages.get(key)?.checks ?? []).map((check) => check.name),
    );
    return pkg.checks
        .filter((check) => !workingChecks.has(check.name))
        .map((check) => (key === "" ? check.name : `${key}:${check.name}`));
}

/** Node checks the base declares that the working config no longer lists. */
function removedNodeChecksFor({
    base,
    working,
}: {
    base: DefinedConfig;
    working: DefinedConfig;
}): string[] {
    if (base.node === undefined) {
        return [];
    }
    const workingPackages = new Map(
        (working.node?.packages ?? []).map((pkg) => [packageKey(pkg), pkg]),
    );
    return base.node.packages.flatMap((pkg) => removedChecksForPackage({ pkg, workingPackages }));
}

const IGNORED_SECTIONS = [
    "coverage",
    "node",
    "eslint",
    "typecheck",
    "dotnet",
    "scope",
    "tofu",
    "purity",
    "seed",
    "naming",
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

function arraysEqual(left: readonly unknown[], right: readonly unknown[]): boolean {
    return (
        left.length === right.length &&
        left.every((value, index) => configValuesEqual(value, right[index]))
    );
}

function recordsEqual(left: Record<string, unknown>, right: Record<string, unknown>): boolean {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    return (
        leftKeys.length === rightKeys.length &&
        leftKeys.every(
            (key) => Object.hasOwn(right, key) && configValuesEqual(left[key], right[key]),
        )
    );
}

/**
 * Structural equality for validated config values: primitives by `Object.is`,
 * arrays by length and element order, records by own keys regardless of key
 * order.
 *
 * @param left One config value.
 * @param right The other config value.
 * @returns True when both values have the same structure and contents.
 */
export function configValuesEqual(left: unknown, right: unknown): boolean {
    if (Object.is(left, right)) {
        return true;
    }
    if (!isRecord(left) || !isRecord(right)) {
        return false;
    }
    if (Array.isArray(left) || Array.isArray(right)) {
        return Array.isArray(left) && Array.isArray(right) && arraysEqual(left, right);
    }
    return recordsEqual(left, right);
}

/** True when two capability sets name the same effects in any order. */
function capabilitiesEqual(left: readonly PurityEffect[], right: readonly PurityEffect[]): boolean {
    if (left.length !== right.length) {
        return false;
    }
    const sortedLeft = [...left].sort(compareStrings);
    const sortedRight = [...right].sort(compareStrings);
    return sortedLeft.every((capability, index) => capability === sortedRight[index]);
}

/**
 * Working allow entries for paths the ratchet kept at base capabilities. A
 * working entry that matches the effective capabilities is not an ignored
 * change; every other working entry names the path and both capability lists.
 */
function ignoredAllowEntriesFor({
    working,
    effective,
}: {
    working: DefinedConfig;
    effective: DefinedConfig;
}): IgnoredAllowEntry[] {
    const workingAllow = working.purity?.effects?.allow ?? {};
    const effectiveAllow = effective.purity?.effects?.allow ?? {};
    const entries: IgnoredAllowEntry[] = [];
    for (const [path, workingEffects] of Object.entries(workingAllow)) {
        const effectiveEffects = effectiveAllow[path] ?? [];
        if (capabilitiesEqual(workingEffects, effectiveEffects)) {
            continue;
        }
        entries.push({
            path,
            working: [...workingEffects],
            effective: [...effectiveEffects],
        });
    }
    return entries;
}

/**
 * Compare the effective ratchet with the working config ratcheted against
 * itself: any section that differs is a working setting the base revision
 * overrode. Node checks removed from the working config are reported separately
 * so the notice can name them; migration retirement is handled by the
 * migration notices instead.
 *
 * @param input The base and working configs plus the base file inventory.
 * @param input.base The validated base config.
 * @param input.working The validated working config.
 * @param input.baseFiles The base revision's tracked paths.
 * @param input.workingFiles The working tree's tracked paths.
 * @returns The ignored section names, removed node checks and ignored allow entries.
 */
export function ignoredRatchetConfig({
    base,
    working,
    baseFiles = null,
    workingFiles = null,
}: {
    base: DefinedConfig;
    working: DefinedConfig;
    baseFiles?: readonly string[] | null;
    workingFiles?: readonly string[] | null;
}): IgnoredRatchetConfig {
    const effective = ratchetConfig({
        base,
        working,
        baseFiles,
        workingFiles,
    });
    const workingOnly = ratchetConfig({
        base: working,
        working,
        baseFiles,
        workingFiles,
    });
    const removedNodeChecks = removedNodeChecksFor({ base, working });
    const allowEntries = ignoredAllowEntriesFor({ working, effective });
    const sections = IGNORED_SECTIONS.filter((section) => {
        if (section === "node" && removedNodeChecks.length > 0) {
            return false;
        }
        const effectiveValue =
            section === "purity" ? canonicalPurityValue(effective[section]) : effective[section];
        const workingValue =
            section === "purity"
                ? canonicalPurityValue(workingOnly[section])
                : workingOnly[section];
        return !configValuesEqual(effectiveValue, workingValue);
    });
    return { sections, removedNodeChecks, allowEntries };
}

/**
 * Purity config with union-list order normalised for the ignored-setting
 * comparison. Order is not policy: a base selector kept ahead of a working
 * addition must not read as an ignored working entry.
 */
function canonicalPurityValue(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value
            .map(canonicalPurityValue)
            .sort((left, right) =>
                compareStrings(String(JSON.stringify(left)), String(JSON.stringify(right))),
            );
    }
    if (!isRecord(value)) {
        return value;
    }
    return Object.fromEntries(
        Object.keys(value)
            .sort(compareStrings)
            .map((key) => [key, canonicalPurityValue(value[key])]),
    );
}

/**
 * Compute the config the gate enforces: the strictest of the base revision and
 * the working tree, field by field. Both inputs are already validated; the
 * only runtime failure is a migration the base cannot support.
 *
 * @param input The two configs to merge.
 * @param input.base The config at the base revision; `undefined` at first
 *   adoption, where the working config is taken as-is.
 * @param input.working The working tree's config (the branch under test).
 * @param input.baseFiles The base revision's tracked paths; an allow entry for
 *   a path absent from it applies, while a null or omitted inventory ignores
 *   every working-only entry.
 * @param input.workingFiles The working tree's inventory; when present, a base
 *   `pureModules` selector matching no supported non-test file is dropped.
 *   Null or omitted keeps every base selector.
 * @returns The effective config; treat it as read-only (sections with no merge
 *   rule may share objects with an input).
 * @throws When a working migration stages a coverage check the base lacks.
 */
export function ratchetConfig({
    base,
    working,
    baseFiles = null,
    workingFiles = null,
}: {
    base?: DefinedConfig;
    working: DefinedConfig;
    baseFiles?: readonly string[] | null;
    workingFiles?: readonly string[] | null;
}): DefinedConfig {
    if (base === undefined) {
        return working;
    }
    return {
        version: working.version,
        formatter: working.formatter,
        coverage: mergeCoverage(base.coverage, working.coverage),
        node: mergeNode(base.node, working.node),
        naming: base.naming ?? working.naming,
        tofu: mergeTofu(base.tofu, working.tofu),
        eslint: mergeEslint(base.eslint, working.eslint),
        typecheck: mergeTypecheck(base.typecheck, working.typecheck),
        seed: mergeSeed(base.seed, working.seed),
        dotnet: mergeDotnet(base.dotnet, working.dotnet),
        purity: mergePurity(base.purity, working.purity, baseFiles, workingFiles),
        scope: mergeScope(base.scope, working.scope),
        legacyCodebase: mergeLegacyCodebase({
            base: base.legacyCodebase,
            working: working.legacyCodebase,
            baseConfig: base,
        }),
    };
}
