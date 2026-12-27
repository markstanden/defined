// Tests for lib/explain.mts: the read-only, offline guidance surface (#74).
// Run: node --test runtime/lib/explain.test.mts

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { afterEach, test } from "node:test";

import { cleanupTempDirs, makeTempDir } from "../test-helpers.mts";
import { explainTopic } from "./explain.mts";
import { isKnownTopic, STEP_IDS, unknownTopic } from "./explain-topics.mts";
import { renderExplanation } from "../core/explain-render.mts";
import { DEFECT_RULES, INTENT_LEAD_RULES, SUPPRESSIBLE_RULES } from "../core/test-review/rules.mts";
import type { DefinedConfig } from "./config.mts";

afterEach(cleanupTempDirs);

/** Deps that never touch the filesystem: fake docs, fake config, fake probe. */
function fakeDeps({
    config = { version: "" } as DefinedConfig,
    consumerConfig = undefined as string | undefined,
    doc = "# Fake doc\nbody\n",
} = {}) {
    return {
        standardsDirFn: () => "/gate/standards",
        readFileFn: async () => doc,
        loadConfigFn: async () => config,
        existsFn: (path: string) =>
            consumerConfig !== undefined && path.endsWith(`/${consumerConfig}`),
    };
}

test("explainTopic_typecheckSeeded_reportsHouseOwnership", async () => {
    // Act
    const e = await explainTopic({
        topic: "typecheck",
        repoRoot: "/repo",
        deps: fakeDeps({
            config: { version: "", seed: ["tsconfig"] },
        }),
    });

    // Assert
    assert.deepEqual(e?.owner, {
        side: "house",
        detail: "standards/tsconfig.json (seeded)",
    });
});

test("explainTopic_typecheckDisabled_reportsConsumerOwnership", async () => {
    // Act
    const e = await explainTopic({
        topic: "typecheck",
        repoRoot: "/repo",
        deps: fakeDeps({
            config: { version: "", typecheck: { disable: true } },
        }),
    });

    // Assert
    assert.deepEqual(e?.owner, {
        side: "consumer",
        detail: ".defined.json typecheck.disable",
    });
});

test("explainTopic_step_returnsHouseDocAndGuidance", async () => {
    // Act — one explain call; the fake deps are built inline.
    const e = await explainTopic({
        topic: "shell",
        repoRoot: "/repo",
        deps: fakeDeps({ doc: "# Shell standards\n" }),
    });

    // Assert
    assert.deepEqual(e, {
        topic: "shell",
        kind: "step",
        owner: { side: "house", detail: "image toolchain (shellcheck, shfmt)" },
        doc: "standards/shell.md",
        guidance: "# Shell standards\n",
    });
});

test("explainTopic_shellcheckRule_routesToTheShellDoc", async () => {
    // Act
    const e = await explainTopic({
        topic: "SC2086",
        repoRoot: "/repo",
        deps: fakeDeps(),
    });

    // Assert
    assert.equal(e.kind, "rule");
    assert.equal(e.doc, "standards/shell.md");
});

test("explainTopic_yamllintRule_routesToTheYamlDoc", async () => {
    // Act
    const e = await explainTopic({
        topic: "line-length",
        repoRoot: "/repo",
        deps: fakeDeps(),
    });

    // Assert
    assert.equal(e.kind, "rule");
    assert.equal(e.doc, "standards/yaml.md");
    assert.deepEqual(e.owner, {
        side: "house",
        detail: "runtime/config/yamllint.yml",
    });
});

test("explainTopic_complexityRule_reportsTheConsumerTuningAsMixed", async () => {
    // Act
    const e = await explainTopic({
        topic: "complexity",
        repoRoot: "/repo",
        deps: fakeDeps({
            config: { version: "", eslint: { complexityMax: 12 } },
        }),
    });

    // Assert
    assert.equal(e.doc, "standards/node-eslint.md");
    assert.deepEqual(e.owner, {
        side: "mixed",
        detail: ".defined.json eslint.complexityMax",
    });
});

test("explainTopic_bothComplexityTunables_listsThemInReportOrder", async () => {
    // Act — the README's own example: both floors raised together.
    const e = await explainTopic({
        topic: "house/cognitive-complexity",
        repoRoot: "/repo",
        deps: fakeDeps({
            config: {
                version: "",
                eslint: { complexityMax: 12, cognitiveComplexityMax: 12 },
            },
        }),
    });

    // Assert
    assert.deepEqual(e.owner, {
        side: "mixed",
        detail: ".defined.json eslint.complexityMax, eslint.cognitiveComplexityMax",
    });
});

test("explainTopic_houseCognitiveComplexity_routesToTheEslintDoc", async () => {
    // Act
    const e = await explainTopic({
        topic: "house/cognitive-complexity",
        repoRoot: "/repo",
        deps: fakeDeps({
            config: { version: "", eslint: { cognitiveComplexityMax: 12 } },
        }),
    });

    // Assert
    assert.equal(e.kind, "rule");
    assert.equal(e.doc, "standards/node-eslint.md");
    assert.deepEqual(e.owner, {
        side: "mixed",
        detail: ".defined.json eslint.cognitiveComplexityMax",
    });
});

test("explainTopic_jsdocRule_carriesTheHouseDocAndOwner", async () => {
    // Act
    const e = await explainTopic({
        topic: "jsdoc/require-jsdoc",
        repoRoot: "/repo",
        deps: fakeDeps({ config: { version: "" } }),
    });

    // Assert
    assert.equal(e.doc, "standards/node-eslint.md");
    assert.deepEqual(e.owner, {
        side: "house",
        detail: "standards/eslint.config.mjs",
    });
});

test("explainTopic_jsdocRule_reportsTheConsumerTuningAsMixed", async () => {
    // Act
    const e = await explainTopic({
        topic: "jsdoc/require-jsdoc",
        repoRoot: "/repo",
        deps: fakeDeps({
            config: { version: "", eslint: { requireJsdoc: false } },
        }),
    });

    // Assert
    assert.deepEqual(e.owner, {
        side: "mixed",
        detail: ".defined.json eslint.requireJsdoc",
    });
});

test("explainTopic_repoOwnedEslintConfig_reportsConsumerOwnership", async () => {
    // Act
    const e = await explainTopic({
        topic: "eslint",
        repoRoot: "/repo",
        deps: fakeDeps({ consumerConfig: "eslint.config.mjs" }),
    });

    // Assert
    assert.deepEqual(e.owner, {
        side: "consumer",
        detail: "eslint.config.mjs",
    });
});

test("explainTopic_seededEslintConfig_reportsHouseOwnership", async () => {
    // Act
    const e = await explainTopic({
        topic: "eslint",
        repoRoot: "/repo",
        deps: fakeDeps({
            config: { version: "", seed: ["eslintConfig"] },
            consumerConfig: "eslint.config.mjs",
        }),
    });

    // Assert — the root config exists, but the seed makes it the gate's copy.
    assert.deepEqual(e.owner, {
        side: "house",
        detail: "standards/eslint.config.mjs",
    });
});

test("explainTopic_architecture_noticeNamesRankedLayers", async () => {
    // Act
    const e = await explainTopic({
        topic: "architecture",
        repoRoot: "/repo",
        deps: fakeDeps(),
    });

    // Assert
    assert.match(e.notice ?? "", /ranked layers \(purity\.layers\)/u);
});

test("unknownTopic_advertisesOnlyTopicsExplainServes", () => {
    // Act
    const message = unknownTopic("no-such-topic").message;

    // Assert — every advertised rule id resolves, and the layer rule is listed.
    const advertised = [...new Set(message.match(/defined\/[a-z-]+/gu) ?? [])];
    assert.ok(
        advertised.includes("defined/layer-direction"),
        `advertised: ${advertised.join(", ")}`,
    );
    assert.deepEqual(
        advertised.filter((id) => !isKnownTopic(id)),
        [],
    );
});

test("unknownTopic_pointsAtPurityForTheEffectVocabulary", () => {
    // Act
    const message = unknownTopic("clockish").message;

    // Assert
    assert.match(message, /effect vocabulary lives under purity/u);
    assert.match(message, /defined explain purity/u);
});

test("explainTopic_stepWithoutAStandardsDoc_carriesANotice", async () => {
    // Act
    const e = await explainTopic({
        topic: "tofu",
        repoRoot: "/repo",
        deps: fakeDeps(),
    });

    // Assert
    assert.equal(e.doc, null);
    assert.equal(e.guidance, null);
    assert.match(e.notice!, /tflint|tofu/u);
});

test("explainTopic_nodeCoverage_routesToTheCoverageDoc", async () => {
    // Act
    const e = await explainTopic({
        topic: "node-coverage",
        repoRoot: "/repo",
        deps: fakeDeps(),
    });

    // Assert
    assert.equal(e.doc, "standards/coverage.md");
});

test("explainTopic_dotnetCoverage_routesToTheCoverageDoc", async () => {
    // Act
    const e = await explainTopic({
        topic: "dotnet-coverage",
        repoRoot: "/repo",
        deps: fakeDeps(),
    });

    // Assert
    assert.equal(e.doc, "standards/coverage.md");
});

test("explainTopic_nodeCoverage_noticeNamesTheLcovPath", async () => {
    // Act
    const e = await explainTopic({
        topic: "node-coverage",
        repoRoot: "/repo",
        deps: fakeDeps(),
    });

    // Assert
    assert.match(e.notice!, /coverage\/lcov\.info/u);
});

test("explainTopic_dotnetCoverage_noticeNamesTheCoberturaPaths", async () => {
    // Act
    const e = await explainTopic({
        topic: "dotnet-coverage",
        repoRoot: "/repo",
        deps: fakeDeps(),
    });

    // Assert
    assert.match(e.notice!, /coverage\.cobertura\.xml/u);
});

test("explainTopic_bootstrap_routesToTheDependabotDoc", async () => {
    // Act
    const e = await explainTopic({
        topic: "bootstrap",
        repoRoot: "/repo",
        deps: fakeDeps(),
    });

    // Assert
    assert.equal(e.doc, "standards/dependabot.md");
});

test("explainTopic_bootstrap_reportsTheSeedOptIn", async () => {
    // Act — a declared seed delegates ownership of the artefacts to the repo.
    const chose = await explainTopic({
        topic: "bootstrap",
        repoRoot: "/repo",
        deps: fakeDeps({
            config: { version: "", seed: ["dotnetProps"] },
        }),
    });

    // Assert
    assert.equal(chose.owner.side, "consumer");
    assert.equal(chose.owner.detail, ".defined.json seed");

    // Act — with no seed the gate installs nothing.
    const idle = await explainTopic({
        topic: "bootstrap",
        repoRoot: "/repo",
        deps: fakeDeps(),
    });

    // Assert
    assert.equal(idle.owner.side, "n/a");
});

test("explainTopic_eslintDisabled_reportsConsumerOwnership", async () => {
    // Act
    const e = await explainTopic({
        topic: "eslint",
        repoRoot: "/repo",
        deps: fakeDeps({
            config: { version: "", eslint: { disable: true } },
        }),
    });

    // Assert
    assert.deepEqual(e.owner, {
        side: "consumer",
        detail: ".defined.json eslint.disable",
    });
});

test("explainTopic_coverageRule_reportsConsumerOwnershipWhenDeclared", async () => {
    // Act
    const e = await explainTopic({
        topic: "coverage/line",
        repoRoot: "/repo",
        deps: fakeDeps({
            config: {
                version: "",
                coverage: { node: { command: "node --test --coverage" } },
            },
        }),
    });

    // Assert
    assert.deepEqual(e.owner, {
        side: "consumer",
        detail: ".defined.json coverage",
    });
});

test("explainTopic_dotnetCoverageStep_reportsConsumerOwnershipWhenDeclared", async () => {
    // Act
    const e = await explainTopic({
        topic: "dotnet-coverage",
        repoRoot: "/repo",
        deps: fakeDeps({
            config: {
                version: "",
                coverage: { dotnet: { command: "dotnet test" } },
            },
        }),
    });

    // Assert
    assert.deepEqual(e.owner, {
        side: "consumer",
        detail: ".defined.json coverage.dotnet",
    });
});

test("isKnownTopic_knownRuleAndStep_areKnownAndAForeignRuleIsNot", () => {
    // Act — pure recognition, no filesystem or image reach.
    const verdicts = [
        "house/no-boolean-flag",
        "complexity",
        "shell",
        "consumer/custom-rule",
        "",
    ].map(isKnownTopic);

    // Assert
    assert.deepEqual(verdicts, [true, true, true, false, false]);
});

test("explainTopic_unknownTopic_throwsAConciseError", async () => {
    // Act & Assert
    await assert.rejects(
        explainTopic({ topic: "SC99999", repoRoot: "/repo", deps: fakeDeps() }),
        /unknown topic 'SC99999'/u,
    );

    // Act & Assert
    await assert.rejects(
        explainTopic({
            topic: "no-such-rule",
            repoRoot: "/repo",
            deps: fakeDeps(),
        }),
        /unknown topic 'no-such-rule'/u,
    );
});

test("explainTopic_everyStepIdResolves", async () => {
    // Arrange — one case per known step id.
    const topics = STEP_IDS;

    // Act
    const explanations = await Promise.all(
        topics.map((topic) => explainTopic({ topic, repoRoot: "/repo", deps: fakeDeps() })),
    );

    // Assert
    assert.deepEqual(
        explanations.map((explanation) => explanation.kind),
        topics.map(() => "step"),
    );
});

test("explainTopic_propertyTestingGuide_routesToThePropertyDoc", async () => {
    // Act
    const e = await explainTopic({
        topic: "property-testing",
        repoRoot: "/repo",
        deps: fakeDeps({ doc: "# Property testing\n" }),
    });

    // Assert
    assert.deepEqual(e, {
        topic: "property-testing",
        kind: "guide",
        owner: {
            side: "house",
            detail: "standards/testing/property-testing.md",
        },
        doc: "standards/testing/property-testing.md",
        guidance: "# Property testing\n",
        notice: "the C#/FsCheck property shape: law, generator and shrinker, seed ledger, canary and layout",
    });
});

test("explainTopic_propertyTestingTypeScriptGuide_routesToTheTypeScriptPropertyDoc", async () => {
    // Act
    const e = await explainTopic({
        topic: "property-testing-typescript",
        repoRoot: "/repo",
        deps: fakeDeps({ doc: "# TypeScript property testing\n" }),
    });

    // Assert
    assert.deepEqual(e, {
        topic: "property-testing-typescript",
        kind: "guide",
        owner: {
            side: "house",
            detail: "standards/testing/property-testing-typescript.md",
        },
        doc: "standards/testing/property-testing-typescript.md",
        guidance: "# TypeScript property testing\n",
        notice: "the TypeScript/fast-check property shape: law, generator, seed channel, canary and layout",
    });
});

test("explainTopic_propertyTestingConventionsGuide_routesToTheSharedDoc", async () => {
    // Act
    const e = await explainTopic({
        topic: "property-testing-conventions",
        repoRoot: "/repo",
        deps: fakeDeps({ doc: "# Property conventions\n" }),
    });

    // Assert
    assert.deepEqual(e, {
        topic: "property-testing-conventions",
        kind: "guide",
        owner: {
            side: "house",
            detail: "standards/testing/property-testing-conventions.md",
        },
        doc: "standards/testing/property-testing-conventions.md",
        guidance: "# Property conventions\n",
        notice: "the canonical PT1–PT17 property conventions shared by the C# and TypeScript shapes",
    });
});

// Why not use property here: fixed guide-alias list, not a relationship over a domain
const TESTING_GUIDE_ALIASES = [
    {
        topic: "node-testing",
        doc: "standards/testing/node-testing.md",
    },
    {
        topic: "unit-testing",
        doc: "standards/testing/unit-testing.md",
    },
    {
        topic: "property",
        doc: "standards/testing/property-testing-conventions.md",
    },
    {
        topic: "testing",
        doc: "standards/testing/test-review.md",
    },
] as const;

for (const row of TESTING_GUIDE_ALIASES) {
    test(`explainTopic_${row.topic}_routesToItsTestingGuide`, async () => {
        // Act
        const e = await explainTopic({
            topic: row.topic,
            repoRoot: "/repo",
            deps: fakeDeps({ doc: "# Testing guide\n" }),
        });

        // Assert
        assert.deepEqual(
            {
                kind: e.kind,
                doc: e.doc,
                owner: e.owner,
            },
            {
                kind: "guide",
                doc: row.doc,
                owner: { side: "house", detail: row.doc },
            },
        );
    });
}

test("explainTopic_runModeGuides_routeToTheRunModesDoc", async () => {
    // Arrange
    const topics = ["comply", "verify", "scan", "audit"];

    // Act
    const explanations = await Promise.all(
        topics.map((topic) =>
            explainTopic({
                topic,
                repoRoot: "/repo",
                deps: fakeDeps({ doc: "# Run modes\n" }),
            }),
        ),
    );

    // Assert
    assert.deepEqual(
        explanations.map((explanation) => [explanation.kind, explanation.doc]),
        topics.map(() => ["guide", "standards/run-modes.md"]),
    );
    assert.match(explanations[0]!.notice ?? "", /never chain comply/u);
    assert.match(explanations[1]!.notice ?? "", /do not chain it after comply/u);
    assert.match(explanations[2]!.notice ?? "", /static tier/u);
    assert.match(explanations[2]!.notice ?? "", /never after comply/u);
    assert.match(explanations[3]!.notice ?? "", /read-only/u);
    assert.match(explanations[3]!.notice ?? "", /JSON/u);
});

test("explainTopic_mutationFriendlyGuide_routesToTheMutationDoc", async () => {
    // Act
    const e = await explainTopic({
        topic: "mutation-friendly",
        repoRoot: "/repo",
        deps: fakeDeps({ doc: "# Mutation friendly\n" }),
    });

    // Assert
    assert.deepEqual(e, {
        topic: "mutation-friendly",
        kind: "guide",
        owner: {
            side: "house",
            detail: "standards/testing/mutation-friendly.md",
        },
        doc: "standards/testing/mutation-friendly.md",
        guidance: "# Mutation friendly\n",
        notice: "mutation-friendly code and tests: the five predictors, code and test rules, non-vacuity, and the staged-migration contract",
    });
});

test("explainTopic_legacyCodebaseGuide_reportsTheDeclaredMigration", async () => {
    // Act
    const e = await explainTopic({
        topic: "legacyCodebase",
        repoRoot: "/repo",
        deps: fakeDeps({
            config: {
                version: "",
                legacyCodebase: {
                    migrations: [
                        {
                            rule: "coverage.fileMinimums.line",
                            from: 80,
                            to: 97,
                            owner: "mark",
                            ticket: "#123",
                            due: "2026-12-31",
                        },
                    ],
                },
            },
        }),
    });

    // Assert
    assert.equal(e.kind, "guide");
    assert.deepEqual(e.owner, {
        side: "consumer",
        detail: ".defined.json legacyCodebase.migrations",
    });
    assert.equal(e.doc, "standards/testing/mutation-friendly.md");
});

test("explainTopic_legacyCodebaseGuide_reportsNoDeclaredMigration", async () => {
    // Act
    const e = await explainTopic({
        topic: "legacyCodebase",
        repoRoot: "/repo",
        deps: fakeDeps(),
    });

    // Assert
    assert.deepEqual(e.owner, {
        side: "n/a",
        detail: "no staged migration declared",
    });
});

test("renderExplanation_isOneCompactJsonLine", async () => {
    // Arrange — an explanation to render.
    const e = await explainTopic({
        topic: "shell",
        repoRoot: "/repo",
        deps: fakeDeps(),
    });

    // Act
    const line = renderExplanation(e);

    // Assert
    assert.equal(line.includes("\n"), false, "single line");
    assert.deepEqual(JSON.parse(line), e);
});

test("explainTopic_purityRules_routeToThePurityDoc", async () => {
    // Arrange
    const topics = [
        "defined/pure-module",
        "defined/cqs-command",
        "defined/cqs-query",
        "defined/cqs-targets",
        "defined/effect-adapter",
        "defined/adapter-surface",
        "defined/import-boundary",
    ];

    // Act
    const explanations = await Promise.all(
        topics.map((topic) => explainTopic({ topic, repoRoot: "/repo", deps: fakeDeps() })),
    );

    // Assert
    assert.deepEqual(
        explanations.map((explanation) => [explanation.kind, explanation.doc]),
        topics.map(() => ["rule", "standards/node-purity.md"]),
    );
});

test("explainTopic_clockAndTimerAliases_routeToThePurityDoc", async () => {
    // Arrange
    const topics = ["clock", "timer"];

    // Act
    const explanations = await Promise.all(
        topics.map((topic) => explainTopic({ topic, repoRoot: "/repo", deps: fakeDeps() })),
    );

    // Assert
    assert.deepEqual(
        explanations.map((explanation) => [explanation.kind, explanation.doc]),
        topics.map(() => ["rule", "standards/node-purity.md"]),
    );
});

test("explainTopic_formatterGuide_routesToTheNodeTestingDoc", async () => {
    // Act
    const explanation = await explainTopic({
        topic: "formatter",
        repoRoot: "/repo",
        deps: fakeDeps(),
    });

    // Assert
    assert.equal(explanation.kind, "guide");
    assert.equal(explanation.doc, "standards/testing/node-testing.md");
    assert.match(explanation.notice ?? "", /Oxfmt/u);
});

test("explainTopic_auditRuleIds_routeToTheAuditDoc", async () => {
    // Arrange — the ten canon audit rule ids.
    const topics = [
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

    // Act
    const explanations = await Promise.all(
        topics.map((topic) => explainTopic({ topic, repoRoot: "/repo", deps: fakeDeps() })),
    );

    // Assert
    assert.deepEqual(
        explanations.map((explanation) => [explanation.kind, explanation.doc]),
        topics.map(() => ["rule", "standards/audit.md"]),
    );
});

test("unknownTopic_listsAuditAmongHouseGuides", () => {
    // Act
    const message = unknownTopic("no-such-topic").message;

    // Assert
    assert.match(message, /house guides: [^;]*audit/u);
});

test("unknownTopic_listsAuditRuleFamily", () => {
    // Act
    const message = unknownTopic("no-such-topic").message;

    // Assert
    assert.match(message, /audit\/<rule>/u);
});

test("unknownTopic_listsTheTestingGuideAliases", () => {
    // Act
    const message = unknownTopic("no-such-topic").message;

    // Assert
    assert.match(message, /house guides: [^;]*node-testing, unit-testing, property, testing/u);
});

/** Rule ids listed in the test-review standards tables, in document order. */
function documentedTestReviewRules(): string[] {
    const doc = readFileSync(
        new URL("../../standards/testing/test-review.md", import.meta.url),
        "utf8",
    );
    return [...doc.matchAll(/^\| `([a-z][a-z-]+)` /gmu)].map((match) => match[1]!);
}

test("explainTopic_everyDocumentedTestReviewRule_routesToTheTestReviewDoc", async () => {
    // Arrange
    const topics = documentedTestReviewRules();

    // Act
    const explanations = await Promise.all(
        topics.map((topic) => explainTopic({ topic, repoRoot: "/repo", deps: fakeDeps() })),
    );

    // Assert
    assert.ok(topics.length >= 30, "the doc lists the rule catalogue");
    assert.deepEqual(
        explanations.map((explanation) => [explanation.kind, explanation.doc]),
        topics.map(() => ["rule", "standards/testing/test-review.md"]),
    );
});

test("explainTopic_everyEngineTestReviewRule_routesToTheTestReviewDoc", async () => {
    // Arrange
    const topics = [...DEFECT_RULES, ...SUPPRESSIBLE_RULES, ...INTENT_LEAD_RULES];

    // Act
    const explanations = await Promise.all(
        topics.map((topic) => explainTopic({ topic, repoRoot: "/repo", deps: fakeDeps() })),
    );

    // Assert
    assert.deepEqual(
        explanations.map((explanation) => explanation.doc),
        topics.map(() => "standards/testing/test-review.md"),
    );
});

test("explainTopic_testReviewRule_isHouseOwned", async () => {
    // Act
    const explanation = await explainTopic({
        topic: "compound-assertion",
        repoRoot: "/repo",
        deps: fakeDeps(),
    });

    // Assert
    assert.deepEqual(explanation.owner, {
        side: "house",
        detail: "runtime/core/test-review/",
    });
});

test("explainTopic_purityOwner_isConsumerWhenDeclaredAndNotApplicableOtherwise", async () => {
    // Arrange
    const declared = fakeDeps({
        config: {
            version: "",
            purity: { pureModules: ["lib/a.ts"] },
        } as DefinedConfig,
    });

    // Act
    const [undeclaredExplanation, declaredExplanation] = await Promise.all([
        explainTopic({ topic: "purity", repoRoot: "/repo", deps: fakeDeps() }),
        explainTopic({ topic: "purity", repoRoot: "/repo", deps: declared }),
    ]);

    // Assert
    assert.equal(undeclaredExplanation.owner.side, "n/a");
    assert.equal(declaredExplanation.owner.side, "consumer");
});

test("explainTopic_ownershipBranches_matchTheConfig", async () => {
    // Arrange — one config per branch and the owner it must produce.
    const cases = [
        [
            "naming",
            { version: "", naming: { command: "n" } },
            { side: "mixed", detail: ".defined.json naming.command" },
        ],
        [
            "node-checks",
            { version: "" },
            {
                side: "n/a",
                detail: "skips unless .defined.json declares node checks",
            },
        ],
        [
            "node-checks",
            { version: "", node: {} },
            { side: "consumer", detail: ".defined.json node" },
        ],
        [
            "node",
            { version: "" },
            { side: "house", detail: "runtime/steps/node.mts formatter defaults" },
        ],
        [
            "node-coverage",
            { version: "" },
            {
                side: "n/a",
                detail: "skips unless .defined.json declares coverage.node",
            },
        ],
        [
            "node-coverage",
            { version: "", coverage: { node: { command: "c" } } },
            { side: "consumer", detail: ".defined.json coverage.node" },
        ],
        [
            "dotnet",
            { version: "", dotnet: { disable: true } },
            { side: "consumer", detail: ".defined.json dotnet.disable" },
        ],
        [
            "dotnet",
            { version: "", dotnet: { workspaces: ["a"] } },
            { side: "consumer", detail: ".defined.json dotnet.workspaces" },
        ],
        ["dotnet", { version: "" }, { side: "house", detail: "auto-detected .NET projects" }],
        [
            "tofu",
            { version: "" },
            {
                side: "n/a",
                detail: "skips unless tracked .tf modules are present",
            },
        ],
        ["tofu", { version: "", tofu: {} }, { side: "consumer", detail: ".defined.json tofu" }],
        [
            "bootstrap",
            { version: "" },
            {
                side: "n/a",
                detail: "installs nothing unless .defined.json seed names it",
            },
        ],
    ];

    // Act
    const owners = await Promise.all(
        cases.map(([topic, config]) =>
            explainTopic({
                topic: String(topic),
                repoRoot: "/repo",
                deps: fakeDeps({ config: config as DefinedConfig }),
            }).then((explanation) => explanation.owner),
        ),
    );

    // Assert
    assert.deepEqual(
        owners,
        cases.map(([, , owner]) => owner),
    );
});

test("explainTopic_prefixAndNamedRules_routeToTheirDocs", async () => {
    // Arrange
    const topics = [
        "regexp/no-super-linear-backtracking",
        "jsdoc/require-param",
        "@typescript-eslint/naming-convention",
        "comments",
        "quoted-strings",
    ];

    // Act
    const docs = await Promise.all(
        topics.map((topic) =>
            explainTopic({
                topic,
                repoRoot: "/repo",
                deps: fakeDeps(),
            }).then((explanation) => explanation.doc),
        ),
    );

    // Assert
    assert.deepEqual(docs, [
        "standards/node-eslint.md",
        "standards/node-eslint.md",
        "standards/naming/typescript.md",
        "standards/yaml.md",
        "standards/yaml.md",
    ]);
});

test("explainTopic_everyHouseCodeShapeRule_routesToNodeEslint", async () => {
    // Arrange
    const topics = [
        "house/no-boolean-flag",
        "house/duplicate-conditionals",
        "house/optional-spread-duplication",
        "house/regex-density",
    ];

    // Act
    const explanations = await Promise.all(
        topics.map((topic) => explainTopic({ topic, repoRoot: "/repo", deps: fakeDeps() })),
    );

    // Assert
    assert.deepEqual(
        explanations.map((explanation) => [explanation.kind, explanation.doc]),
        topics.map(() => ["rule", "standards/node-eslint.md"]),
    );
    assert.ok(explanations.every((explanation) => explanation.owner.side === "house"));
});

test("explainTopic_defaultFsDeps_readsTheStandardsDoc", async () => {
    // Arrange
    const repoRoot = await makeTempDir("explain-default-");

    // Act
    const e = await explainTopic({
        topic: "shell",
        repoRoot,
        deps: {
            standardsDirFn: () => resolve(import.meta.dirname, "../../standards"),
            loadConfigFn: async () => ({ version: "" }),
        },
    });

    // Assert
    assert.equal(e.doc, "standards/shell.md");
    assert.ok((e.guidance ?? "").startsWith("# Shell standards"));
});

test("explainTopic_defaultFsDeps_readsTheShellSuppressionGrammar", async () => {
    // Arrange
    const repoRoot = await makeTempDir("explain-shell-");

    // Act
    const e = await explainTopic({
        topic: "shell",
        repoRoot,
        deps: {
            standardsDirFn: () => resolve(import.meta.dirname, "../../standards"),
            loadConfigFn: async () => ({ version: "" }),
        },
    });

    // Assert
    assert.match(e.guidance ?? "", /# shellcheck disable=<id> # <category>: <reason>/u);
    assert.match(e.guidance ?? "", /deliberate/u);
    assert.match(e.guidance ?? "", /false positive/u);
    assert.match(e.guidance ?? "", /sourced-library output/u);
});

test("explainTopic_defaultFsDeps_readsTheAuditGuideDispositionRegisterFormat", async () => {
    // Arrange
    const repoRoot = await makeTempDir("explain-audit-guide-");

    // Act
    const e = await explainTopic({
        topic: "audit",
        repoRoot,
        deps: {
            standardsDirFn: () => resolve(import.meta.dirname, "../../standards"),
            loadConfigFn: async () => ({ version: "" }),
        },
    });

    // Assert
    assert.equal(e.doc, "standards/run-modes.md");
    assert.match(e.guidance ?? "", /Disposition register/u);
    assert.match(
        e.guidance ?? "",
        /^\| Rule\s+\| Location\s+\| Verdict\s+\| Reason\s+\| Review \/ removal\s+\|$/mu,
    );
});

test("explainTopic_auditRule_defaultFsDeps_readsTheAuditDoc", async () => {
    // Arrange
    const repoRoot = await makeTempDir("explain-audit-");

    // Act
    const e = await explainTopic({
        topic: "audit/suppression-marker",
        repoRoot,
        deps: {
            standardsDirFn: () => resolve(import.meta.dirname, "../../standards"),
            loadConfigFn: async () => ({ version: "" }),
        },
    });

    // Assert
    assert.equal(e.doc, "standards/audit.md");
    assert.match(e.guidance ?? "", /audit\/suppression-marker/u);
    assert.match(e.guidance ?? "", /docs\/defined\/audit\.md/u);
    assert.match(e.guidance ?? "", /Disposition register/u);
    assert.match(e.guidance ?? "", /widening scope/u);
});

test("explainTopic_coverageRule_defaultFsDeps_distinguishesDeclaredFloorsFromTheHouseDefault", async () => {
    // Arrange
    const repoRoot = await makeTempDir("explain-coverage-");

    // Act
    const e = await explainTopic({
        topic: "coverage/line",
        repoRoot,
        deps: {
            standardsDirFn: () => resolve(import.meta.dirname, "../../standards"),
            loadConfigFn: async () => ({ version: "" }),
        },
    });

    // Assert
    assert.match(e.guidance ?? "", /house per-file default/u);
    assert.match(e.guidance ?? "", /declared per-repo `fileMinimums`/u);
});

test("explainTopic_trims the topic before resolving", async () => {
    // Act
    const explanation = await explainTopic({
        topic: "  shell  ",
        repoRoot: "/repo",
        deps: fakeDeps(),
    });

    // Assert
    assert.equal(explanation.topic, "shell");
    assert.equal(explanation.kind, "step");
});

test("explainTopic_unknownMessage names the known steps and rule families", async () => {
    // Act & Assert
    await assert.rejects(
        explainTopic({ topic: "nope", repoRoot: "/repo", deps: fakeDeps() }),
        (error: Error) =>
            error.message.includes("known steps: naming, node-deps") &&
            error.message.includes("house/cognitive-complexity") &&
            error.message.includes("defined/cqs-targets") &&
            error.message.includes("test-review rule ids"),
    );
});

test("explainTopic_coverageRuleIds_routeToCoverage", async () => {
    // Arrange — the step's diagnostics and migration rules both carry these ids.
    const topics = ["coverage/line", "coverage/source", "coverage.fileMinimums.line"];

    // Act
    const explanations = await Promise.all(
        topics.map((topic) => explainTopic({ topic, repoRoot: "/repo", deps: fakeDeps() })),
    );

    // Assert
    assert.deepEqual(
        explanations.map((explanation) => [explanation.kind, explanation.doc]),
        topics.map(() => ["rule", "standards/coverage.md"]),
    );
});

/** Every shipping runtime source file, recursively. */
function runtimeSources(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
            return entry.name === "config" ? [] : runtimeSources(path);
        }
        if (
            extname(entry.name) !== ".mts" ||
            entry.name.endsWith(".test.mts") ||
            entry.name === "fixture.mts"
        ) {
            return [];
        }
        return [path];
    });
}

test("every literal rule id in the runtime resolves to guidance", async () => {
    // Arrange — a diagnostic whose rule id has no explain entry is a dead end.
    const root = resolve(import.meta.dirname, "..");
    const ids = new Set<string>();
    for (const path of runtimeSources(root)) {
        for (const match of readFileSync(path, "utf8").matchAll(/rule:\s*"([^"]+)"/gu)) {
            ids.add(match[1]!);
        }
    }

    // Act
    const unresolved: string[] = [];
    for (const id of ids) {
        try {
            await explainTopic({
                topic: id,
                repoRoot: "/repo",
                deps: fakeDeps(),
            });
        } catch (error) {
            // Only an unknown topic is evidence; any other failure is a bug.
            if (!(error instanceof Error) || !error.message.startsWith("unknown topic")) {
                throw error;
            }
            unresolved.push(id);
        }
    }

    // Assert
    assert.deepEqual([...unresolved].sort(), []);
});
