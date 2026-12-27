// lib/explain-topics.mts — the pure topic catalogue behind `defined explain`.
//
// Recognition only: step ids, rule families and guides resolve to a TopicEntry
// with no filesystem, image or config read. `explain.mts` is the thin adapter
// that adds the pinned standards doc and the consumer's ownership probe. Keeping
// the tables here lets the result renderer ask `isKnownTopic` without gaining
// adapter reach (#74, 2026-12-12).

import type { DefinedConfig } from "./config.mts";
import { AUDIT_RULE_IDS } from "../core/audit-rules.mts";
import { DEFECT_RULES, INTENT_LEAD_RULES, SUPPRESSIBLE_RULES } from "../core/test-review/rules.mts";

export { AUDIT_RULE_IDS };

export type OwnerSide = "house" | "consumer" | "mixed" | "n/a";

export interface Owner {
    /** Who governs the topic's effective configuration. */
    side: OwnerSide;
    /** The owning config file or baked path, mutable or not. */
    detail: string;
}

export const STEP_IDS: readonly string[] = [
    "naming",
    "node-deps",
    "node",
    "eslint",
    "purity",
    "architecture",
    "test-hygiene",
    "node-checks",
    "typecheck",
    "node-coverage",
    "dotnet",
    "dotnet-coverage",
    "shell",
    "smoke",
    "yaml",
    "workflow",
    "tofu",
    "bootstrap",
];

export interface OwnerContext {
    /** The consumer's loaded `.defined.json` (an empty object when absent). */
    config: DefinedConfig;
    /** Consumer ESLint config basename at the repo root, if any. */
    consumerEslintConfigName?: string;
}

export interface TopicEntry {
    /** The topic kind: a run-plan step, a rule, or a house guide. */
    kind: "step" | "rule" | "guide";
    /** Path relative to standards/, or null when no house doc covers it. */
    docRel: string | null;
    /** One-line at-a-glance pointer shown when there is no standards doc. */
    notice?: string;
    /** Who governs the topic's effective configuration. */
    owner: (ctx: OwnerContext) => Owner;
}

/** A fixed owner: the house config travels with the image. */
function house(detail: string, side: OwnerSide = "house"): (ctx: OwnerContext) => Owner {
    return () => ({ side, detail });
}

/**
 * The consumer config that governs, or undefined when the repo seeded the
 * gate-owned copy — the root probe must not read the installed file as the
 * consumer's own.
 */
function governingConsumerConfigName(ctx: OwnerContext): string | undefined {
    if (ctx.config.seed?.includes("eslintConfig") === true) {
        return undefined;
    }
    return ctx.consumerEslintConfigName;
}

/**
 * ESLint ownership: a repo-owned config wins (`consumer`) unless the repo
 * seeded the gate-owned copy; then an explicit disable, then a house config
 * tuned by `complexityMax`/`cognitiveComplexityMax`/`requireJsdoc` (`mixed`),
 * else the house config.
 */
function eslintOwner(ctx: OwnerContext): Owner {
    const consumerConfig = governingConsumerConfigName(ctx);
    if (consumerConfig !== undefined) {
        return { side: "consumer", detail: consumerConfig };
    }
    if (ctx.config.eslint?.disable === true) {
        return { side: "consumer", detail: ".defined.json eslint.disable" };
    }
    const tuned = tunedEslintKeys(ctx.config.eslint);
    if (tuned.length > 0) {
        return {
            side: "mixed",
            detail: `.defined.json ${tuned.join(", ")}`,
        };
    }
    return { side: "house", detail: "standards/eslint.config.mjs" };
}

/** The `.defined.json` keys that tune the house ESLint config, in report order. */
const ESLINT_TUNABLES = [
    ["complexityMax", "eslint.complexityMax"],
    ["cognitiveComplexityMax", "eslint.cognitiveComplexityMax"],
    ["requireJsdoc", "eslint.requireJsdoc"],
] as const;

/** The labels of the ESLint tunables the consumer declared. */
function tunedEslintKeys(eslint: DefinedConfig["eslint"] | undefined): string[] {
    return ESLINT_TUNABLES.filter(([key]) => eslint?.[key] !== undefined).map(([, label]) => label);
}

/**
 * Bootstrap ownership: the gate owns the install mechanism, while the
 * selection of artefacts is the consumer's opt-in `.defined.json seed`.
 */
function bootstrapOwner(ctx: OwnerContext): Owner {
    return ctx.config.seed !== undefined
        ? { side: "consumer", detail: ".defined.json seed" }
        : {
              side: "n/a",
              detail: "installs nothing unless .defined.json seed names it",
          };
}

/**
 * Purity ownership: the image owns the rules and the pinned parser, while the
 * selection itself is the consumer's opt-in `.defined.json purity` object.
 */
function purityOwner(ctx: OwnerContext): Owner {
    return ctx.config.purity !== undefined
        ? { side: "consumer", detail: ".defined.json purity" }
        : {
              side: "n/a",
              detail: "skips unless .defined.json declares purity",
          };
}

/** Coverage rule ownership: the consumer config governs when it declares one. */
function coverageOwner(ctx: OwnerContext): Owner {
    return ctx.config.coverage !== undefined
        ? { side: "consumer", detail: ".defined.json coverage" }
        : {
              side: "n/a",
              detail: "skips unless .defined.json declares coverage",
          };
}

const STEP_ENTRIES: Record<string, TopicEntry> = {
    naming: {
        kind: "step",
        docRel: "naming.md",
        owner: (ctx) =>
            ctx.config.naming?.command !== undefined
                ? { side: "mixed", detail: ".defined.json naming.command" }
                : { side: "house", detail: "standards/naming.md" },
    },
    "node-deps": {
        kind: "step",
        docRel: "testing/node-testing.md",
        owner: house("gate-orchestrated restore"),
    },
    node: {
        kind: "step",
        docRel: "testing/node-testing.md",
        owner: house("runtime/steps/node.mts formatter defaults"),
    },
    eslint: { kind: "step", docRel: "node-eslint.md", owner: eslintOwner },
    purity: {
        kind: "step",
        docRel: "node-purity.md",
        notice: "opt-in pure modules and command/query contracts from .defined.json purity",
        owner: purityOwner,
    },
    architecture: {
        kind: "step",
        docRel: "architecture.md",
        notice: "default-on import cycles and ranked layers (purity.layers): one finding per cycle at the closing import, one per upward import, each with a why-note escape",
        owner: house("standards/architecture.md"),
    },
    "test-hygiene": {
        kind: "step",
        docRel: "testing/test-review.md",
        notice: "test-hygiene rules: does the test run, and can it fail",
        owner: house("runtime/core/test-review/"),
    },
    "node-checks": {
        kind: "step",
        docRel: "testing/node-testing.md",
        owner: (ctx) =>
            ctx.config.node !== undefined
                ? { side: "consumer", detail: ".defined.json node" }
                : {
                      side: "n/a",
                      detail: "skips unless .defined.json declares node checks",
                  },
    },
    typecheck: {
        kind: "step",
        docRel: "typecheck.md",
        notice: "skips unless a root tsconfig.json is tracked",
        owner: (ctx) => {
            if (ctx.config.typecheck?.disable === true) {
                return {
                    side: "consumer",
                    detail: ".defined.json typecheck.disable",
                };
            }
            if (ctx.config.seed?.includes("tsconfig")) {
                return {
                    side: "house",
                    detail: "standards/tsconfig.json (seeded)",
                };
            }
            return { side: "consumer", detail: "tsconfig.json (repo-owned)" };
        },
    },
    "node-coverage": {
        kind: "step",
        docRel: "coverage.md",
        notice: "reads coverage/lcov.info; minimums are consumer-configured",
        owner: (ctx) =>
            ctx.config.coverage?.node !== undefined
                ? { side: "consumer", detail: ".defined.json coverage.node" }
                : {
                      side: "n/a",
                      detail: "skips unless .defined.json declares coverage.node",
                  },
    },
    dotnet: {
        kind: "step",
        docRel: "documentation.md",
        notice: "runs dotnet format/build/test on the discovered or declared workspaces",
        owner: (ctx) => {
            if (ctx.config.dotnet?.disable === true) {
                return {
                    side: "consumer",
                    detail: ".defined.json dotnet.disable",
                };
            }
            if (ctx.config.dotnet?.workspaces !== undefined) {
                return {
                    side: "consumer",
                    detail: ".defined.json dotnet.workspaces",
                };
            }
            return { side: "house", detail: "auto-detected .NET projects" };
        },
    },
    "dotnet-coverage": {
        kind: "step",
        docRel: "coverage.md",
        notice: "reads coverage.cobertura.xml or TestResults/coverage.cobertura.xml; minimums are consumer-configured",
        owner: (ctx) =>
            ctx.config.coverage?.dotnet !== undefined
                ? { side: "consumer", detail: ".defined.json coverage.dotnet" }
                : {
                      side: "n/a",
                      detail: "skips unless .defined.json declares coverage.dotnet",
                  },
    },
    shell: {
        kind: "step",
        docRel: "shell.md",
        owner: house("image toolchain (shellcheck, shfmt)"),
    },
    smoke: {
        kind: "step",
        docRel: null,
        notice: "probes container execution (git --version); no user-facing policy",
        owner: house("n/a", "n/a"),
    },
    yaml: {
        kind: "step",
        docRel: "yaml.md",
        owner: house("runtime/config/yamllint.yml"),
    },
    workflow: {
        kind: "step",
        docRel: "naming.md",
        owner: house("image toolchain (actionlint, zizmor, gitleaks)"),
    },
    tofu: {
        kind: "step",
        docRel: null,
        notice: "runs tflint/init/validate over tracked .tf modules",
        owner: (ctx) =>
            ctx.config.tofu !== undefined
                ? { side: "consumer", detail: ".defined.json tofu" }
                : {
                      side: "n/a",
                      detail: "skips unless tracked .tf modules are present",
                  },
    },
    bootstrap: {
        kind: "step",
        docRel: "dependabot.md",
        notice: "installs only what .defined.json seed opts into, and keeps each copy at the gate's; see the README adoption section",
        owner: bootstrapOwner,
    },
};

/**
 * House guides that are neither a run-plan step nor a rule id: whole-document
 * guidance a reader asks for by name. Synthetic like `bootstrap`, but never part
 * of the run plan.
 */
const GUIDE_ENTRIES: Record<string, TopicEntry> = {
    comply: {
        kind: "guide",
        docRel: "run-modes.md",
        notice: "run locally: bootstrap, repair and verify in one pass — run comply alone, never chain comply && scan or comply && verify, because comply already ends with the same no-fix verification pass and the second verb doubles CPU for no new signal",
        owner: house("standards/run-modes.md"),
    },
    verify: {
        kind: "guide",
        docRel: "run-modes.md",
        notice: "the read-only pipeline check; do not chain it after comply — comply already ends with the same no-fix pass",
        owner: house("standards/run-modes.md"),
    },
    scan: {
        kind: "guide",
        docRel: "run-modes.md",
        notice: "the read-only install-less static tier that never adopts or repairs: skips dynamic steps and names them in one selection notice — coverage floors, typecheck and test execution need comply for the full verdict; use scan --files as the inner loop, never after comply",
        owner: house("standards/run-modes.md"),
    },
    "mutation-friendly": {
        kind: "guide",
        docRel: "testing/mutation-friendly.md",
        notice: "mutation-friendly code and tests: the five predictors, code and test rules, non-vacuity, and the staged-migration contract",
        owner: house("standards/testing/mutation-friendly.md"),
    },
    legacyCodebase: {
        kind: "guide",
        docRel: "testing/mutation-friendly.md",
        notice: ".defined.json legacyCodebase: a dated migration raises a repo to a stricter standard; it never weakens a ratchet or exempts new code, and a gated finding (a house ESLint rule or a purity contract) is staged by path:rule:<trimmed source line>; a base-tracked finding first exposed by widening scope in the same branch can be staged too, while new code still fails from day one",
        owner: (ctx) =>
            ctx.config.legacyCodebase !== undefined
                ? {
                      side: "consumer",
                      detail: ".defined.json legacyCodebase.migrations",
                  }
                : {
                      side: "n/a",
                      detail: "no staged migration declared",
                  },
    },
    "property-testing": {
        kind: "guide",
        docRel: "testing/property-testing.md",
        notice: "the C#/FsCheck property shape: law, generator and shrinker, seed ledger, canary and layout",
        owner: house("standards/testing/property-testing.md"),
    },
    "property-testing-typescript": {
        kind: "guide",
        docRel: "testing/property-testing-typescript.md",
        notice: "the TypeScript/fast-check property shape: law, generator, seed channel, canary and layout",
        owner: house("standards/testing/property-testing-typescript.md"),
    },
    "property-testing-conventions": {
        kind: "guide",
        docRel: "testing/property-testing-conventions.md",
        notice: "the canonical PT1–PT17 property conventions shared by the C# and TypeScript shapes",
        owner: house("standards/testing/property-testing-conventions.md"),
    },
    "node-testing": {
        kind: "guide",
        docRel: "testing/node-testing.md",
        notice: "Node testing conventions: node:test, Arrange/Act/Assert, table rows as tests, fixture git config",
        owner: house("standards/testing/node-testing.md"),
    },
    "unit-testing": {
        kind: "guide",
        docRel: "testing/unit-testing.md",
        notice: ".NET unit-testing conventions: xUnit naming, structure and boundary rows",
        owner: house("standards/testing/unit-testing.md"),
    },
    property: {
        kind: "guide",
        docRel: "testing/property-testing-conventions.md",
        notice: "property-testing conventions PT1–PT17 shared by C# and TypeScript",
        owner: house("standards/testing/property-testing-conventions.md"),
    },
    testing: {
        kind: "guide",
        docRel: "testing/test-review.md",
        notice: "test-review rule catalogue and why-note grammar",
        owner: house("standards/testing/test-review.md"),
    },
    audit: {
        kind: "guide",
        docRel: "run-modes.md",
        notice: "read-only gate-circumvention report: repo config weakenings, exclusions, declarations and source markers as one JSON line of findings; not a gate verdict — exits 0 whenever the report rendered",
        owner: house("standards/run-modes.md"),
    },
    formatter: {
        kind: "guide",
        docRel: "testing/node-testing.md",
        notice: 'Oxfmt is the default node formatter; set .defined.json formatter to "prettier" to opt into Prettier (or "oxfmt" explicitly)',
        owner: house("runtime/steps/node.mts formatter defaults"),
    },
};

/** yamllint rule names the gate recognises (house overrides + common defaults). */
const YAMLLINT_RULES = new Set([
    "line-length",
    "document-start",
    "truthy",
    "comments",
    "indentation",
    "key-duplicates",
    "trailing-spaces",
    "empty-lines",
    "new-line-at-end-of-file",
    "braces",
    "brackets",
    "colons",
    "commas",
    "hyphens",
    "new-lines",
    "octal-values",
    "quoted-strings",
]);

/**
 * The test-hygiene rule ids documented in standards/testing/test-review.md.
 * The engine's catalogue is the one home for the ids; the doc-driven test in
 * explain.test.mts guards the two against drift.
 */
const TEST_REVIEW_RULES: ReadonlySet<string> = new Set([
    ...DEFECT_RULES,
    ...SUPPRESSIBLE_RULES,
    ...INTENT_LEAD_RULES,
]);

/** The in-house ESLint rule ids documented in standards/node-eslint.md. */
const HOUSE_ESLINT_RULES: ReadonlySet<string> = new Set([
    "house/no-boolean-flag",
    "house/duplicate-conditionals",
    "house/optional-spread-duplication",
    "house/regex-density",
]);

/** The purity rule ids, in the order standards/node-purity.md lists them. */
export const PURITY_RULE_IDS: readonly string[] = [
    "defined/pure-module",
    "defined/cqs-command",
    "defined/cqs-query",
    "defined/cqs-targets",
    "defined/effect-adapter",
    "defined/adapter-surface",
    "defined/import-boundary",
];

const SHELLCHECK_RE = /^SC\d{3,4}$/u;
const REGEXP_RE = /^regexp\/.+$/u;
const JSDOC_RE = /^jsdoc\/.+$/u;
// Kept as a literal: the census treats a constructed pattern's interpolation as
// grammar source. `explain-docs.test.mts` pins this regex against
// PURITY_RULE_IDS, so a new id cannot be added to one without the other.
const PURITY_RULE_RE =
    /^defined\/(?:pure-module|cqs-command|cqs-query|cqs-targets|effect-adapter|adapter-surface|import-boundary)$/u;

/** A coverage diagnostic or migration rule id (`coverage/line`, `coverage.fileMinimums.line`). */
const COVERAGE_RULE_RE = /^coverage(?:[/.]|$)/u;

/** The coverage rule ids the gate emits; the remedy-doc test pins coverage. */
export const COVERAGE_RULE_IDS: readonly string[] = [
    "coverage/line",
    "coverage/branch",
    "coverage/function",
    "coverage/source",
    "coverage/fileMinimums.line",
    "coverage/fileMinimums.branch",
    "coverage/fileMinimums.function",
];

/** The fixed rule ids the gate can emit outside the test-review engine. */
export const OWNED_RULE_IDS: readonly string[] = [
    ...HOUSE_ESLINT_RULES,
    "complexity",
    "house/cognitive-complexity",
    ...PURITY_RULE_IDS,
    "defined/import-cycle",
    "defined/layer-direction",
    ...COVERAGE_RULE_IDS,
    ...AUDIT_RULE_IDS,
];

const RULE_ENTRIES: Record<string, TopicEntry> = {
    shellcheck: {
        kind: "rule",
        docRel: "shell.md",
        owner: house("image toolchain (shellcheck)"),
    },
    yamllint: {
        kind: "rule",
        docRel: "yaml.md",
        owner: house("runtime/config/yamllint.yml"),
    },
    complexity: { kind: "rule", docRel: "node-eslint.md", owner: eslintOwner },
    "house/cognitive-complexity": {
        kind: "rule",
        docRel: "node-eslint.md",
        owner: eslintOwner,
    },
    "house/no-boolean-flag": {
        kind: "rule",
        docRel: "node-eslint.md",
        owner: eslintOwner,
    },
    "house/duplicate-conditionals": {
        kind: "rule",
        docRel: "node-eslint.md",
        owner: eslintOwner,
    },
    "house/optional-spread-duplication": {
        kind: "rule",
        docRel: "node-eslint.md",
        owner: eslintOwner,
    },
    "house/regex-density": {
        kind: "rule",
        docRel: "node-eslint.md",
        owner: eslintOwner,
    },
    regexp: { kind: "rule", docRel: "node-eslint.md", owner: eslintOwner },
    jsdoc: { kind: "rule", docRel: "node-eslint.md", owner: eslintOwner },
    "naming-convention": {
        kind: "rule",
        docRel: "naming/typescript.md",
        owner: eslintOwner,
    },
    purity: {
        kind: "rule",
        docRel: "node-purity.md",
        owner: purityOwner,
    },
    "import-cycle": {
        kind: "rule",
        docRel: "architecture.md",
        owner: house("standards/architecture.md"),
    },
    "layer-direction": {
        kind: "rule",
        docRel: "architecture.md",
        owner: house("standards/architecture.md"),
    },
    coverage: {
        kind: "rule",
        docRel: "coverage.md",
        owner: coverageOwner,
    },
    audit: {
        kind: "rule",
        docRel: "audit.md",
        owner: house("standards/audit.md"),
    },
    "test-review": {
        kind: "rule",
        docRel: "testing/test-review.md",
        owner: house("runtime/core/test-review/"),
    },
};

/** Short topic aliases and the rule entry each names. */
const RULE_TOPIC_ALIASES: Record<string, string> = {
    "defined/import-cycle": "import-cycle",
    "import-cycle": "import-cycle",
    "defined/layer-direction": "layer-direction",
    "layer-direction": "layer-direction",
    clock: "purity",
    timer: "purity",
};

/** The step or guide entry named directly by a topic, if any. */
function directEntry(topic: string): TopicEntry | undefined {
    return STEP_ENTRIES[topic] ?? GUIDE_ENTRIES[topic];
}

/** The tool-owned rule a topic names, or undefined. */
function toolRuleEntry(topic: string): TopicEntry | undefined {
    if (SHELLCHECK_RE.test(topic)) {
        return RULE_ENTRIES.shellcheck;
    }
    if (YAMLLINT_RULES.has(topic)) {
        return RULE_ENTRIES.yamllint;
    }
    return undefined;
}

/** The rule entry a topic's spelling selects, or undefined. */
/** The prefix families: regexp, jsdoc, purity and coverage rule ids. */
function familyRuleEntry(topic: string): TopicEntry | undefined {
    if (REGEXP_RE.test(topic)) {
        return RULE_ENTRIES.regexp;
    }
    if (JSDOC_RE.test(topic)) {
        return RULE_ENTRIES.jsdoc;
    }
    if (PURITY_RULE_RE.test(topic)) {
        return RULE_ENTRIES.purity;
    }
    if (COVERAGE_RULE_RE.test(topic)) {
        return RULE_ENTRIES.coverage;
    }
    if (AUDIT_RULE_IDS.includes(topic)) {
        return RULE_ENTRIES.audit;
    }
    return undefined;
}

function matchedRuleEntry(topic: string): TopicEntry | undefined {
    const tool = toolRuleEntry(topic);
    if (tool !== undefined) {
        return tool;
    }
    if (topic === "complexity") {
        return RULE_ENTRIES.complexity;
    }
    if (topic === "house/cognitive-complexity") {
        return RULE_ENTRIES["house/cognitive-complexity"];
    }
    if (HOUSE_ESLINT_RULES.has(topic)) {
        return RULE_ENTRIES[topic];
    }
    const alias = RULE_TOPIC_ALIASES[topic];
    if (alias !== undefined) {
        return RULE_ENTRIES[alias];
    }
    const family = familyRuleEntry(topic);
    if (family !== undefined) {
        return family;
    }
    if (TEST_REVIEW_RULES.has(topic)) {
        return RULE_ENTRIES["test-review"];
    }
    if (topic === "@typescript-eslint/naming-convention") {
        return RULE_ENTRIES["naming-convention"];
    }
    return undefined;
}

/** Resolve a raw topic to its entry, or null when nothing recognises it. */
export function resolveTopic(raw: string): { topic: string; entry: TopicEntry } | null {
    const topic = raw.trim();
    const entry = directEntry(topic) ?? matchedRuleEntry(topic);
    return entry === undefined ? null : { topic, entry };
}

/**
 * Whether `topic` names a step, guide or rule `explain` can serve. Pure: the
 * report adds the `hint` field without reaching the image or the filesystem.
 * @param topic The raw rule id or step id.
 * @returns True when `explainTopic` would resolve it.
 */
export function isKnownTopic(topic: string): boolean {
    return resolveTopic(topic) !== null;
}

/** The concise stderr message an unknown topic produces. */
export function unknownTopic(raw: string): Error {
    return new Error(
        `unknown topic '${raw}' — known steps: ${STEP_IDS.join(", ")}; ` +
            "house guides: comply, verify, scan, audit, mutation-friendly, " +
            "legacyCodebase, formatter, property-testing, " +
            "property-testing-typescript, property-testing-conventions, " +
            "node-testing, unit-testing, property, testing; " +
            "known rules: shellcheck SC<code>, yamllint rules " +
            "(line-length, document-start, truthy, comments, …), eslint " +
            "complexity, house/cognitive-complexity, house/no-boolean-flag, " +
            "house/duplicate-conditionals, " +
            "house/optional-spread-duplication, house/regex-density, " +
            "regexp/<rule>, jsdoc/<rule>, " +
            "@typescript-eslint/naming-convention, defined/pure-module, " +
            "defined/cqs-command, defined/cqs-query, defined/cqs-targets, " +
            "defined/effect-adapter, defined/adapter-surface, " +
            "defined/import-boundary, defined/import-cycle, " +
            "defined/layer-direction, coverage/<rule>, audit/<rule>, " +
            "and the test-review rule ids (standards/testing/test-review.md); " +
            "the effect vocabulary lives under purity — run 'defined explain purity' for clock, timer, env, fs, …",
    );
}
