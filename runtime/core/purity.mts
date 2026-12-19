// core/purity.mts — purity/CQS policy selection over the gate's git scope.
//
// The step receives the git inventory (tracked plus untracked, non-ignored) and
// the validated `.defined.json` policy; this module turns the two into the
// shape the baked rule consumes. No filesystem reads: selection is a pure
// function of the file list, so there is no second walk and no scratch copy.
//
// Selectors are positive: an exact repo-relative path or a documented glob
// (`*` one segment, `**` zero or more segments, `?` one character). Every
// selector must match at least one supported in-scope file; a stale selector is
// a configuration error, never a silent pass. CQS targets are exact files and
// local top-level binding names — the rule reports a stale or unsupported
// symbol against the source.

import type {
    PurityBoundaryRule,
    PurityConfig,
    PurityEffect,
    PurityTarget,
} from "../lib/config.mts";
import { matchesGlob } from "./glob.mts";
import type { LayerRanking } from "../lib/import-graph.mts";
import { hasJsTsExtension, isTestFile } from "./js-files.mts";

/** One file's command/query declarations, as the baked rule sees them. */
export interface PurityFilePolicy {
    /** Names that must not return a value. */
    commands: string[];
    /** Names that must not write observable state. */
    queries: string[];
}

/** The effect frontier: the judged files, and each adapter's own effects. */
export interface PurityEffectsPolicy {
    /** Frontier files, in git order. */
    scope: string[];
    /** Adapter file → the only effects it may use. */
    allow: Record<string, PurityEffect[]>;
}

/** The resolved policy handed to the baked rule through the environment. */
export interface PurityPolicy {
    /** Repo-relative pure modules, deduped, in git order. */
    pure: string[];
    /** Per-file CQS declarations; files with no declaration are absent. */
    cqs: Record<string, PurityFilePolicy>;
    /**
     * The effect frontier and its adapters. Absent when `.defined.json`
     * declares none, so the serialised policy is unchanged for a pure-only
     * repository.
     */
    effects?: PurityEffectsPolicy;
    /** Importing file → the exact repo files it may not import. */
    boundaries?: Record<string, string[]>;
}

/** Deterministic code-unit ordering (never the ambient locale). */
export function compareStrings(left: string, right: string): number {
    if (left < right) {
        return -1;
    }
    if (left > right) {
        return 1;
    }
    return 0;
}

/**
 * True when the repo-relative `file` matches the positive `selector`.
 * Exact selectors compare literally; `*` never crosses `/`, `**` spans zero or
 * more whole segments, and `?` matches one non-separator character. The dialect
 * itself lives in core/glob.mts, shared with `scope.include`.
 */
export function selectorMatches({
    selector,
    file,
}: {
    selector: string;
    file: string;
}): boolean {
    return matchesGlob({ selector, file });
}

/**
 * Group CQS targets of one role into a new per-file policy record, copying any
 * existing declarations without writing them.
 *
 * @param input The existing policy record and the targets to add.
 * @param input.cqs Per-file CQS declarations to copy; defaults to empty.
 * @param input.targets Targets of one role to group by file.
 * @param input.role Policy array the target names are added to.
 * @returns A new per-file policy record with the targets appended in order.
 */
export function groupTargets({
    cqs = {},
    targets,
    role,
}: {
    cqs?: Readonly<Record<string, PurityFilePolicy>>;
    targets: readonly PurityTarget[];
    role: "commands" | "queries";
}): Record<string, PurityFilePolicy> {
    const grouped: Record<string, PurityFilePolicy> = {};
    for (const [file, policy] of Object.entries(cqs)) {
        grouped[file] = {
            commands: [...policy.commands],
            queries: [...policy.queries],
        };
    }
    for (const target of targets) {
        if (grouped[target.file] === undefined) {
            grouped[target.file] = { commands: [], queries: [] };
        }
        grouped[target.file]![role].push(target.name);
    }
    return grouped;
}

/**
 * Resolve the declared policy against the gated file list.
 *
 * `files` is the content scope (`.defined.json` `scope.include` narrowed, or
 * the whole git inventory when it is absent) and decides what purity judges.
 * `allFiles` is the whole git inventory and exists only to diagnose a throw:
 * it separates a stale selector or target (nothing in the repository matches)
 * from one pointing outside the declared content scope.
 *
 * Throws when a selector matches no supported file, or a CQS target names a
 * file purity cannot judge — both are policy errors the operator must fix, not
 * findings about the code. The resulting file order follows the inventory,
 * so repeated runs are deterministic.
 */
export function selectPurityPolicy({
    config,
    files,
    allFiles = files,
}: {
    config: PurityConfig;
    files: string[];
    /** The whole git inventory, for the diagnostic only. Defaults to `files`. */
    allFiles?: string[];
}): PurityPolicy {
    const supported = files.filter((file) => hasJsTsExtension({ file }));
    const supportedAll = allFiles.filter((file) => hasJsTsExtension({ file }));
    const pure = resolvePureModules({ config, supported, supportedAll });
    requireTargetsInScope({ config, files, allFiles });
    const cqs = collectCqs(config);
    const effects = selectEffects({
        config,
        supported,
        supportedAll,
        allFiles,
    });
    const boundaries = selectBoundaries({ config, supported, supportedAll });
    return { pure, cqs, effects, boundaries };
}

/**
 * Resolve `pureModules` to its exact files, in git order.
 *
 * The architecture step consumes this too: a declared pure module's dependency
 * purity is an import-graph property, so the step needs the same selector
 * grammar and the same stale-selector errors. Selectors are positive, must
 * match a supported file, and resolve over `files` — the gated content scope,
 * or the whole inventory when the caller narrows the judged set elsewhere.
 *
 * @param input The policy, the judged files and the whole inventory.
 * @param input.config The consumer's purity policy.
 * @param input.files The gated content scope, or the whole inventory on a scan.
 * @param input.allFiles The whole inventory, for the stale-vs-out-of-scope
 *   diagnostic. Defaults to `files`.
 * @returns The selected files, in inventory order.
 */
export function selectPureModules({
    config,
    files,
    allFiles = files,
}: {
    config: PurityConfig;
    files: string[];
    allFiles?: string[];
}): string[] {
    return resolvePureModules({
        config,
        supported: files.filter((file) => hasJsTsExtension({ file })),
        supportedAll: allFiles.filter((file) => hasJsTsExtension({ file })),
    });
}

/**
 * Resolve `pureModules` against the non-test gated files, throwing on a stale
 * selector. Test files are never judged as pure modules, as they are never
 * part of the frontier.
 */
function resolvePureModules({
    config,
    supported,
    supportedAll,
}: {
    config: PurityConfig;
    supported: string[];
    supportedAll: string[];
}): string[] {
    return selectFiles({
        selectors: config.pureModules ?? [],
        supported: supported.filter((file) => !isTestFile({ file })),
        supportedAll: supportedAll.filter((file) => !isTestFile({ file })),
        testFiles: supportedAll.filter((file) => isTestFile({ file })),
        label: "pureModules",
    });
}

/**
 * The files any of `selectors` matches, in git order. Every selector must match
 * at least one supported file; a stale or out-of-scope one is a policy error.
 */
function selectFiles({
    selectors,
    supported,
    supportedAll,
    testFiles = [],
    label,
}: {
    selectors: string[];
    supported: string[];
    supportedAll: string[];
    /** Excluded test files, named in the diagnostic when a selector matches only them. */
    testFiles?: string[];
    label: string;
}): string[] {
    for (const selector of selectors) {
        requireSelectorInScope({
            selector,
            supported,
            supportedAll,
            testFiles,
            label,
        });
    }
    return supported.filter((file) =>
        selectors.some((selector) => selectorMatches({ selector, file })),
    );
}

/**
 * Resolve each import-direction rule to the exact files it forbids. Flattening
 * the globs here keeps the baked rule free of the selector dialect: it compares
 * one resolved path against a set. A `deny` rule names the forbidden targets; an
 * `allow` rule names the only permitted ones, so every other gated file is
 * denied. Test files are exempt, as they are from the effect frontier: a test
 * may legitimately reach across the boundary it proves.
 */
function selectBoundaries({
    config,
    supported,
    supportedAll,
}: {
    config: PurityConfig;
    supported: string[];
    supportedAll: string[];
}): Record<string, string[]> | undefined {
    if (config.boundaries === undefined) {
        return undefined;
    }
    const boundaries: Record<string, string[]> = {};
    config.boundaries.forEach((rule, index) => {
        const from = selectFiles({
            selectors: rule.from,
            supported,
            supportedAll,
            label: `boundaries[${index}].from`,
        });
        const deny = selectBoundaryTargets({
            rule,
            index,
            supported,
            supportedAll,
        });
        for (const file of from) {
            if (isTestFile({ file })) {
                continue;
            }
            boundaries[file] = [
                ...new Set([...(boundaries[file] ?? []), ...deny]),
            ].sort(compareStrings);
        }
    });
    return boundaries;
}

/**
 * The exact files one boundary rule forbids: the declared `deny` list, or the
 * complement of the `allow` list over the gated files. Exactly one of the two
 * is declared; a hand-built policy violating that is a policy error.
 */
function selectBoundaryTargets({
    rule,
    index,
    supported,
    supportedAll,
}: {
    rule: PurityBoundaryRule;
    index: number;
    supported: string[];
    supportedAll: string[];
}): string[] {
    const exactlyOne = `purity: boundaries[${index}] must declare exactly one of "deny" or "allow"`;
    if (rule.deny !== undefined) {
        if (rule.allow !== undefined) {
            throw new Error(exactlyOne);
        }
        return selectFiles({
            selectors: rule.deny,
            supported,
            supportedAll,
            label: `boundaries[${index}].deny`,
        });
    }
    if (rule.allow === undefined) {
        throw new Error(exactlyOne);
    }
    const allowed = new Set(
        selectFiles({
            selectors: rule.allow,
            supported,
            supportedAll,
            label: `boundaries[${index}].allow`,
        }),
    );
    return supported.filter((file) => !allowed.has(file));
}

/** Throw for every declared command or query outside the gated files. */
function requireTargetsInScope({
    config,
    files,
    allFiles,
}: {
    config: PurityConfig;
    files: string[];
    allFiles: string[];
}): void {
    for (const target of config.commands ?? []) {
        requireInScope({ target, files, allFiles, role: "command" });
    }
    for (const target of config.queries ?? []) {
        requireInScope({ target, files, allFiles, role: "query" });
    }
}

/** Group the declared CQS targets by file. */
function collectCqs(config: PurityConfig): Record<string, PurityFilePolicy> {
    const commands = groupTargets({
        targets: config.commands ?? [],
        role: "commands",
    });
    return groupTargets({
        cqs: commands,
        targets: config.queries ?? [],
        role: "queries",
    });
}

/**
 * Resolve the effect frontier: the files inside `scope`, and each adapter's
 * declaration checked against both the git scope and that frontier.
 */
function selectEffects({
    config,
    supported,
    supportedAll,
    allFiles,
}: {
    config: PurityConfig;
    supported: string[];
    supportedAll: string[];
    allFiles: string[];
}): PurityEffectsPolicy | undefined {
    if (config.effects === undefined) {
        return undefined;
    }
    const selectors = config.effects.scope;
    const scope = selectFiles({
        selectors,
        supported,
        supportedAll,
        label: "effects.scope",
    }).filter((file) => !isTestFile({ file }));
    const allow: Record<string, PurityEffect[]> = {};
    for (const [file, effects] of Object.entries(config.effects.allow)) {
        requireAdapter({ file, supported, scope, allFiles });
        allow[file] = effects;
    }
    // A frontier that names only the adapters guards no pure code: the repo has
    // opted into the policy but exempted everything it touches. The fix is a
    // wider scope (for example the `coverage.node.source` selectors).
    if (
        Object.keys(allow).length > 0 &&
        scope.every((file) => Object.hasOwn(allow, file))
    ) {
        throw new Error(
            "purity: effects.scope matches only declared adapters — widen it to cover the code you own (for example your coverage.node.source selectors)",
        );
    }
    return { scope, allow };
}

/**
 * Throw unless an adapter file is inside the content scope and the frontier.
 * The two are distinct: a file the gate does not judge at all is a different
 * mistake from one it judges but does not guard, and each has its own fix.
 */
function requireAdapter({
    file,
    supported,
    scope,
    allFiles,
}: {
    file: string;
    supported: string[];
    scope: string[];
    allFiles: string[];
}): void {
    if (!allFiles.includes(file)) {
        throw new Error(
            `purity: effects.allow["${file}"] names a file that is not in the git scope`,
        );
    }
    if (!supported.includes(file)) {
        throw new Error(
            `purity: effects.allow["${file}"] is outside the content scope declared by scope.include — widen the scope or move the entry`,
        );
    }
    if (!scope.includes(file)) {
        throw new Error(
            `purity: effects.allow["${file}"] is outside purity.effects.scope — widen the scope or move the entry`,
        );
    }
}

/**
 * Throw unless `selector` matches at least one supported file purity judges.
 * One matching only test files names the exclusion; one matching only outside
 * the gated files names an example and the two fixes; one matching nothing
 * anywhere is stale.
 */
function requireSelectorInScope({
    selector,
    supported,
    supportedAll,
    testFiles = [],
    label = "pureModules",
}: {
    selector: string;
    supported: string[];
    supportedAll: string[];
    /** Excluded test files, named in the diagnostic when a selector matches only them. */
    testFiles?: string[];
    /** Which policy list the selector came from, for the diagnostic. */
    label?: string;
}): void {
    if (supported.some((file) => selectorMatches({ selector, file }))) {
        return;
    }
    const testFile = testFiles.find((file) =>
        selectorMatches({ selector, file }),
    );
    if (testFile !== undefined) {
        throw new Error(
            `purity: ${label} selector "${selector}" matches only test files (e.g. "${testFile}") — test files are never selected; remove the selector`,
        );
    }
    const outside = supportedAll.find((file) =>
        selectorMatches({ selector, file }),
    );
    if (outside !== undefined) {
        throw new Error(
            `purity: ${label} selector "${selector}" matches only files outside the content scope declared by scope.include (e.g. "${outside}") — widen the scope or remove the selector`,
        );
    }
    throw new Error(
        `purity: ${label} selector "${selector}" matches no supported file in the git scope`,
    );
}

/** Throw when a declared CQS target file is not a parseable file purity judges. */
function requireInScope({
    target,
    files,
    allFiles,
    role,
}: {
    target: PurityTarget;
    files: string[];
    allFiles: string[];
    role: "command" | "query";
}): void {
    if (
        files.includes(target.file) &&
        hasJsTsExtension({ file: target.file })
    ) {
        return;
    }
    if (!allFiles.includes(target.file)) {
        throw new Error(
            `purity: ${role} "${target.name}" is declared in "${target.file}", which is not in the git scope`,
        );
    }
    if (!hasJsTsExtension({ file: target.file })) {
        throw new Error(
            `purity: ${role} "${target.name}" is declared in "${target.file}", which is not a parseable JS/TS file`,
        );
    }
    throw new Error(
        `purity: ${role} "${target.name}" is declared in "${target.file}", which is outside the content scope declared by scope.include — widen the scope or move the declaration`,
    );
}

/**
 * True when the purity policy declares a rule the purity step judges.
 *
 * Ranked layers live under `purity` for a single policy home but are judged by
 * the architecture step, so a layers-only object must not start the purity
 * step: it selects no pure module, CQS target, frontier or boundary, and would
 * otherwise fail as an empty policy.
 *
 * @param purity The consumer's purity policy, or undefined.
 * @returns True when at least one purity-step rule is declared.
 */
export function hasPurityPolicy(
    purity: PurityConfig | undefined,
): purity is PurityConfig {
    return (
        purity !== undefined &&
        Object.keys(purity).some((key) => key !== "layers")
    );
}

/**
 * Resolve `purity.layers` to each rank's exact files, sorted by rank.
 *
 * Selectors are positive and must match a supported file; a stale one is a
 * policy error. Test files are exempt, as they are from the effect frontier and
 * boundary rules: a test may legitimately reach across the layers it proves. A
 * file claimed by two ranks has no single direction, so it is a policy error
 * rather than a silent first-wins.
 *
 * @param input The policy, the judged files and the whole inventory.
 * @param input.config The consumer's purity policy.
 * @param input.files The gated content scope, or the whole inventory on a scan.
 * @param input.allFiles The whole inventory, for the stale-vs-out-of-scope
 *   diagnostic. Defaults to `files`.
 * @returns The resolved ranks, or undefined when no layers are declared.
 */
export function selectLayers({
    config,
    files,
    allFiles = files,
}: {
    config: PurityConfig;
    files: string[];
    allFiles?: string[];
}): LayerRanking[] | undefined {
    if (config.layers === undefined) {
        return undefined;
    }
    const supported = files.filter((file) => hasJsTsExtension({ file }));
    const supportedAll = allFiles.filter((file) => hasJsTsExtension({ file }));
    const claimed = new Map<string, number>();
    const layers = config.layers.map((layer, index) => {
        const matched = selectFiles({
            selectors: layer.selectors,
            supported,
            supportedAll,
            label: `layers[${index}].selectors`,
        });
        const ranked: string[] = [];
        for (const file of matched) {
            if (isTestFile({ file })) {
                continue;
            }
            const previous = claimed.get(file);
            if (previous !== undefined) {
                throw new Error(
                    `purity: layers: "${file}" is declared in rank ${previous} and rank ${layer.rank}`,
                );
            }
            claimed.set(file, layer.rank);
            ranked.push(file);
        }
        return { rank: layer.rank, files: ranked };
    });
    return layers.sort((left, right) => left.rank - right.rank);
}

/** Serialise the policy for the baked ESLint config's staged policy file. */
export function purityPolicyJson({ policy }: { policy: PurityPolicy }): string {
    return JSON.stringify(policy);
}
