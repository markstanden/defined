// Tests for core/purity.mts: selector matching and git-scope selection.
// Run: node --test runtime/core/purity.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import type { DefinedConfig, PurityConfig } from "../lib/config.mts";
import {
    compareStrings,
    groupTargets,
    purityPolicyJson,
    selectLayers,
    selectPurityPolicy,
    selectorMatches,
} from "./purity.mts";
import { ratchetConfig } from "../lib/ratchet.mts";

test("selectorMatches compares an exact path literally", () => {
    // Arrange
    const selector = "lib/system-status.mts";
    const files = [
        "lib/system-status.mts",
        "lib/system-status.mjs",
        "nested/lib/system-status.mts",
    ];

    // Act
    const actual = files.map((file) => selectorMatches({ selector, file }));

    // Assert
    assert.deepEqual(actual, [true, false, false]);
});

test("selectorMatches treats a single star as one path segment", () => {
    // Arrange
    const selector = "lib/*.ts";
    const files = ["lib/a.ts", "lib/a/b.ts", "lib/a.mts"];

    // Act
    const actual = files.map((file) => selectorMatches({ selector, file }));

    // Assert
    assert.deepEqual(actual, [true, false, false]);
});

test("selectorMatches lets **/ span zero or more directories", () => {
    // Arrange
    const selector = "lib/derive/**/*.ts";
    const files = [
        "lib/derive/receipt.ts",
        "lib/derive/nested/receipt.ts",
        "lib/derive/a/b/c/receipt.ts",
        "lib/other/receipt.ts",
    ];

    // Act
    const actual = files.map((file) => selectorMatches({ selector, file }));

    // Assert
    assert.deepEqual(actual, [true, true, true, false]);
});

test("selectorMatches supports a leading ** and a trailing **", () => {
    // Arrange
    const cases: Array<[string, string]> = [
        ["**/*.ts", "a.ts"],
        ["**/*.ts", "x/y/a.ts"],
        ["lib/**", "lib/a/b/c.ts"],
    ];

    // Act
    const actual = cases.map(([selector, file]) =>
        selectorMatches({ selector, file }),
    );

    // Assert
    assert.deepEqual(actual, [true, true, true]);
});

test("selectorMatches supports ? and treats other characters literally", () => {
    // Arrange
    const cases: Array<[string, string]> = [
        ["lib/a?.ts", "lib/ab.ts"],
        ["lib/a?.ts", "lib/a.ts"],
        ["lib/a[1].ts", "lib/a[1].ts"],
        ["lib/a(1).ts", "lib/a(1).ts"],
        ["lib/with space.ts", "lib/with space.ts"],
    ];

    // Act
    const actual = cases.map(([selector, file]) =>
        selectorMatches({ selector, file }),
    );

    // Assert
    assert.deepEqual(actual, [true, false, true, true, true]);
});

test("selectPurityPolicy dedupes overlapping selectors in git order", () => {
    // Arrange
    const config: PurityConfig = {
        pureModules: ["lib/**/*.ts", "lib/a.ts"],
    };
    const files = ["lib/b.ts", "lib/a.ts", "lib/nested/c.ts", "README.md"];

    // Act
    const policy = selectPurityPolicy({ config, files });

    // Assert
    assert.deepEqual(policy.pure, ["lib/b.ts", "lib/a.ts", "lib/nested/c.ts"]);
    assert.deepEqual(policy.cqs, {});
});

test("groupTargets_commands_returnsNamesGroupedByFile", () => {
    // Arrange
    const targets = [
        { file: "lib/receipts.mts", name: "saveReceipt" },
        { file: "lib/stock.ts", name: "reserveStock" },
        { file: "lib/receipts.mts", name: "voidReceipt" },
    ];

    // Act
    const grouped = groupTargets({ targets, role: "commands" });

    // Assert
    assert.deepEqual(grouped, {
        "lib/receipts.mts": {
            commands: ["saveReceipt", "voidReceipt"],
            queries: [],
        },
        "lib/stock.ts": { commands: ["reserveStock"], queries: [] },
    });
});

const GROUP_EXISTING_CASES: readonly {
    readonly name: string;
    readonly role: "commands" | "queries";
    readonly target: { readonly file: string; readonly name: string };
    readonly expected: Record<
        string,
        { commands: string[]; queries: string[] }
    >;
}[] = [
    {
        name: "Commands",
        role: "commands",
        target: { file: "lib/receipts.mts", name: "voidReceipt" },
        expected: {
            "lib/receipts.mts": {
                commands: ["saveReceipt", "voidReceipt"],
                queries: ["readReceipt"],
            },
        },
    },
    {
        name: "Queries",
        role: "queries",
        target: { file: "lib/receipts.mts", name: "listReceipts" },
        expected: {
            "lib/receipts.mts": {
                commands: ["saveReceipt"],
                queries: ["readReceipt", "listReceipts"],
            },
        },
    },
];

for (const row of GROUP_EXISTING_CASES) {
    test(`groupTargets_existingCqsWithNew${row.name}_mergesIntoNewRecord`, () => {
        // Arrange
        const existing = {
            "lib/receipts.mts": {
                commands: ["saveReceipt"],
                queries: ["readReceipt"],
            },
        };

        // Act
        const grouped = groupTargets({
            cqs: existing,
            targets: [row.target],
            role: row.role,
        });

        // Assert
        assert.deepEqual(grouped, row.expected);
        assert.notEqual(grouped, existing);
    });

    test(`groupTargets_existingCqsWithNew${row.name}_leavesInputUntouched`, () => {
        // Arrange
        const existing = {
            "lib/receipts.mts": {
                commands: ["saveReceipt"],
                queries: ["readReceipt"],
            },
        };
        const before = structuredClone(existing);

        // Act
        const grouped = groupTargets({
            cqs: existing,
            targets: [row.target],
            role: row.role,
        });

        // Assert
        assert.deepEqual(existing, before);
        assert.notEqual(
            grouped["lib/receipts.mts"]?.commands,
            existing["lib/receipts.mts"].commands,
        );
        assert.notEqual(
            grouped["lib/receipts.mts"]?.queries,
            existing["lib/receipts.mts"].queries,
        );
    });
}

test("selectPurityPolicy groups command and query targets by file", () => {
    // Arrange
    const config: PurityConfig = {
        commands: [{ file: "lib/receipts.mts", name: "saveReceipt" }],
        queries: [
            { file: "lib/receipts.mts", name: "readReceipt" },
            { file: "lib/stock.ts", name: "readStock" },
        ],
    };

    // Act
    const policy = selectPurityPolicy({
        config,
        files: ["lib/receipts.mts", "lib/stock.ts"],
    });

    // Assert
    assert.deepEqual(policy.cqs, {
        "lib/receipts.mts": {
            commands: ["saveReceipt"],
            queries: ["readReceipt"],
        },
        "lib/stock.ts": { commands: [], queries: ["readStock"] },
    });
});

test("selectPurityPolicy rejects a selector matching no supported file", () => {
    // Arrange
    const config: PurityConfig = { pureModules: ["lib/missing.ts"] };

    // Act & Assert
    assert.throws(
        () => selectPurityPolicy({ config, files: ["lib/a.ts"] }),
        /pureModules selector "lib\/missing\.ts" matches no supported file in the git scope/u,
    );
});

test("selectPurityPolicy rejects a selector matching only unsupported files", () => {
    // Arrange
    const config: PurityConfig = { pureModules: ["docs/*.md"] };

    // Act & Assert
    assert.throws(
        () =>
            selectPurityPolicy({
                config,
                files: ["docs/readme.md", "lib/a.ts"],
            }),
        /pureModules selector "docs\/\*\.md" matches no supported file in the git scope/u,
    );
});

test("selectPurityPolicy names a selector that only matches outside the content scope", () => {
    // Arrange
    const config: PurityConfig = { pureModules: ["legacy/**"] };

    // Act & Assert
    assert.throws(
        () =>
            selectPurityPolicy({
                config,
                files: ["src/a.mts"],
                allFiles: ["src/a.mts", "legacy/a.mts"],
            }),
        /pureModules selector "legacy\/\*\*" matches only files outside the content scope declared by scope\.include \(e\.g\. "legacy\/a\.mts"\)/u,
    );
});

test("selectPurityPolicy reports a target outside the gated files", () => {
    // Arrange
    const config: PurityConfig = {
        commands: [{ file: "lib/receipts.mts", name: "saveReceipt" }],
    };

    // Act & Assert
    assert.throws(
        () => selectPurityPolicy({ config, files: ["lib/other.mts"] }),
        /purity: command "saveReceipt" is declared in "lib\/receipts\.mts", which is not in the git scope/u,
    );
});

test("selectPurityPolicy names a target declared outside the content scope", () => {
    // Arrange
    const config: PurityConfig = {
        commands: [{ file: "legacy/receipts.mts", name: "saveReceipt" }],
    };

    // Act & Assert
    assert.throws(
        () =>
            selectPurityPolicy({
                config,
                files: ["src/a.mts"],
                allFiles: ["src/a.mts", "legacy/receipts.mts"],
            }),
        /purity: command "saveReceipt" is declared in "legacy\/receipts\.mts", which is outside the content scope declared by scope\.include/u,
    );
});

test("selectPurityPolicy reports a target that is not a parseable file", () => {
    // Arrange
    const config: PurityConfig = {
        commands: [{ file: "docs/notes.md", name: "saveReceipt" }],
    };

    // Act & Assert
    assert.throws(
        () => selectPurityPolicy({ config, files: ["docs/notes.md"] }),
        /purity: command "saveReceipt" is declared in "docs\/notes\.md", which is not a parseable JS\/TS file/u,
    );
});

test("selectPurityPolicy reports a query target outside the gated files", () => {
    // Arrange
    const config: PurityConfig = {
        queries: [{ file: "lib/receipts.mts", name: "readReceipt" }],
    };

    // Act & Assert
    assert.throws(
        () => selectPurityPolicy({ config, files: [] }),
        /purity: query "readReceipt" is declared in "lib\/receipts\.mts", which is not in the git scope/u,
    );
});

test("selectPurityPolicy resolves the effect frontier to concrete files", () => {
    // Arrange
    const config: PurityConfig = {
        effects: {
            scope: ["lib/**"],
            allow: { "lib/proc.mts": ["subprocess", "timer"] },
        },
    };
    const files = ["lib/a.mts", "lib/proc.mts", "src/x.mts"];

    // Act
    const policy = selectPurityPolicy({ config, files });

    // Assert
    assert.deepEqual(policy.effects, {
        scope: ["lib/a.mts", "lib/proc.mts"],
        allow: { "lib/proc.mts": ["subprocess", "timer"] },
    });
    assert.deepEqual(policy.pure, []);
    assert.deepEqual(policy.cqs, {});
});

test("selectPurityPolicy keeps test files out of the effect frontier", () => {
    // Arrange
    const config: PurityConfig = {
        effects: {
            scope: ["lib/**"],
            allow: { "lib/proc.mts": ["subprocess"] },
        },
    };
    const files = ["lib/a.mts", "lib/a.test.mts", "lib/proc.mts"];

    // Act
    const policy = selectPurityPolicy({ config, files });

    // Assert
    assert.deepEqual(policy.effects?.scope, ["lib/a.mts", "lib/proc.mts"]);
});

test("selectPurityPolicy keeps test files out of pure modules", () => {
    // Arrange
    const config: PurityConfig = { pureModules: ["runtime/core/**"] };
    const files = ["runtime/core/glob.mts", "runtime/core/glob.test.mts"];

    // Act
    const policy = selectPurityPolicy({ config, files });

    // Assert
    assert.deepEqual(policy.pure, ["runtime/core/glob.mts"]);
});

test("selectPurityPolicy rejects a pureModules selector matching only a test file", () => {
    // Arrange
    const config: PurityConfig = {
        pureModules: ["runtime/core/glob.test.mts"],
    };
    const files = ["runtime/core/glob.mts", "runtime/core/glob.test.mts"];

    // Act & Assert
    assert.throws(
        () => selectPurityPolicy({ config, files }),
        /purity: pureModules selector "runtime\/core\/glob\.test\.mts" matches only test files \(e\.g\. "runtime\/core\/glob\.test\.mts"\) — test files are never selected; remove the selector/u,
    );
});

test("selectPurityPolicy rejects a frontier selector matching no supported file", () => {
    // Arrange
    const config: PurityConfig = {
        effects: { scope: ["lib/missing/**"], allow: { "lib/a.mts": ["fs"] } },
    };

    // Act & Assert
    assert.throws(
        () => selectPurityPolicy({ config, files: ["lib/a.mts"] }),
        /purity: effects\.scope selector "lib\/missing\/\*\*" matches no supported file in the git scope/u,
    );
});

test("selectPurityPolicy rejects an adapter outside the declared frontier", () => {
    // Arrange
    const config: PurityConfig = {
        effects: { scope: ["lib/**"], allow: { "src/a.mts": ["fs"] } },
    };

    // Act & Assert
    assert.throws(
        () => selectPurityPolicy({ config, files: ["lib/a.mts", "src/a.mts"] }),
        /purity: effects\.allow\["src\/a\.mts"\] is outside purity\.effects\.scope — widen the scope or move the entry/u,
    );
});

test("selectPurityPolicy rejects an adapter that is not in the git scope", () => {
    // Arrange
    const config: PurityConfig = {
        effects: { scope: ["lib/**"], allow: { "lib/gone.mts": ["fs"] } },
    };

    // Act & Assert
    assert.throws(
        () => selectPurityPolicy({ config, files: ["lib/a.mts"] }),
        /purity: effects\.allow\["lib\/gone\.mts"\] names a file that is not in the git scope/u,
    );
});

test("selectPurityPolicy rejects a frontier that covers only declared adapters", () => {
    // Arrange — the scope names the adapter alone, so nothing is guarded.
    const config: PurityConfig = {
        effects: { scope: ["lib/proc.mts"], allow: { "lib/proc.mts": ["fs"] } },
    };

    // Act & Assert
    assert.throws(
        () =>
            selectPurityPolicy({
                config,
                files: ["lib/a.mts", "lib/proc.mts"],
            }),
        /purity: effects\.scope matches only declared adapters — widen it to cover the code you own/u,
    );
});

test("selectPurityPolicy accepts a frontier with one non-adapter file", () => {
    // Arrange — the same adapter plus a pure file in the scope.
    const config: PurityConfig = {
        effects: {
            scope: ["lib/a.mts", "lib/proc.mts"],
            allow: { "lib/proc.mts": ["fs"] },
        },
    };

    // Act
    const policy = selectPurityPolicy({
        config,
        files: ["lib/a.mts", "lib/proc.mts"],
    });

    // Assert
    assert.deepEqual(policy.effects?.scope, ["lib/a.mts", "lib/proc.mts"]);
});

test("selectLayers resolves each rank to its files in git order", () => {
    // Arrange
    const config: PurityConfig = {
        layers: [
            { rank: 1, selectors: ["app/**"] },
            { rank: 0, selectors: ["lib/**"] },
        ],
    };
    const files = ["lib/a.mts", "lib/b.ts", "app/run.mts", "README.md"];

    // Act
    const layers = selectLayers({ config, files });

    // Assert
    assert.deepEqual(layers, [
        { rank: 0, files: ["lib/a.mts", "lib/b.ts"] },
        { rank: 1, files: ["app/run.mts"] },
    ]);
});

test("selectLayers keeps test files out of every rank", () => {
    // Arrange
    const config: PurityConfig = {
        layers: [
            { rank: 0, selectors: ["lib/**"] },
            { rank: 1, selectors: ["app/**"] },
        ],
    };
    const files = ["lib/a.mts", "lib/a.test.mts", "app/run.mts"];

    // Act
    const layers = selectLayers({ config, files });

    // Assert
    assert.deepEqual(layers, [
        { rank: 0, files: ["lib/a.mts"] },
        { rank: 1, files: ["app/run.mts"] },
    ]);
});

test("selectLayers rejects a file declared in two ranks", () => {
    // Arrange
    const config: PurityConfig = {
        layers: [
            { rank: 0, selectors: ["lib/**"] },
            { rank: 1, selectors: ["lib/a.mts"] },
        ],
    };

    // Act & Assert
    assert.throws(
        () => selectLayers({ config, files: ["lib/a.mts"] }),
        /purity: layers: "lib\/a\.mts" is declared in rank 0 and rank 1/u,
    );
});

test("selectLayers rejects a selector matching no supported file", () => {
    // Arrange
    const config: PurityConfig = {
        layers: [{ rank: 0, selectors: ["gone/**"] }],
    };

    // Act & Assert
    assert.throws(
        () => selectLayers({ config, files: ["lib/a.mts"] }),
        /purity: layers\[0\]\.selectors selector "gone\/\*\*" matches no supported file in the git scope/u,
    );
});

test("selectLayers returns undefined when no layers are declared", () => {
    // Arrange
    const config: PurityConfig = {};

    // Act
    const layers = selectLayers({ config, files: ["lib/a.mts"] });

    // Assert
    assert.equal(layers, undefined);
});

test("selectPurityPolicy resolves each boundary to its exact denied files", () => {
    // Arrange
    const config: PurityConfig = {
        boundaries: [
            { from: ["lib/**"], deny: ["runtime/**"] },
            { from: ["lib/core.mts"], deny: ["cli/**"] },
        ],
    };
    const files = [
        "lib/core.mts",
        "lib/other.mts",
        "runtime/steps/a.mts",
        "cli/run.mts",
    ];

    // Act
    const policy = selectPurityPolicy({ config, files });

    // Assert
    assert.deepEqual(policy.boundaries, {
        "lib/core.mts": ["cli/run.mts", "runtime/steps/a.mts"],
        "lib/other.mts": ["runtime/steps/a.mts"],
    });
});

test("selectPurityPolicy keeps test files out of boundary rules", () => {
    // Arrange
    const config: PurityConfig = {
        boundaries: [{ from: ["lib/**"], deny: ["cli/**"] }],
    };
    const files = ["lib/a.mts", "lib/a.test.mts", "cli/run.mts"];

    // Act
    const policy = selectPurityPolicy({ config, files });

    // Assert
    assert.deepEqual(policy.boundaries, {
        "lib/a.mts": ["cli/run.mts"],
    });
});

test("selectPurityPolicy rejects a boundary selector matching no supported file", () => {
    // Arrange
    const config: PurityConfig = {
        boundaries: [{ from: ["lib/**"], deny: ["cli/missing/**"] }],
    };

    // Act & Assert
    assert.throws(
        () => selectPurityPolicy({ config, files: ["lib/a.mts"] }),
        /purity: boundaries\[0\]\.deny selector "cli\/missing\/\*\*" matches no supported file in the git scope/u,
    );
});

test("selectPurityPolicy resolves an allow rule to the complement of the allowed files", () => {
    // Arrange
    const config: PurityConfig = {
        boundaries: [{ from: ["lib/core/**"], allow: ["lib/core/**"] }],
    };
    const files = ["lib/core/keep.mts", "lib/infra/store.mts", "cli/run.mts"];

    // Act
    const policy = selectPurityPolicy({ config, files });

    // Assert
    assert.deepEqual(policy.boundaries, {
        "lib/core/keep.mts": ["cli/run.mts", "lib/infra/store.mts"],
    });
});

test("selectPurityPolicy does not deny a file inside the allow set", () => {
    // Arrange
    const config: PurityConfig = {
        boundaries: [{ from: ["lib/core/**"], allow: ["lib/core/**"] }],
    };
    const files = [
        "lib/core/use.mts",
        "lib/core/helper.mts",
        "lib/infra/store.mts",
    ];

    // Act
    const policy = selectPurityPolicy({ config, files });

    // Assert
    assert.deepEqual(policy.boundaries, {
        "lib/core/helper.mts": ["lib/infra/store.mts"],
        "lib/core/use.mts": ["lib/infra/store.mts"],
    });
});

test("selectPurityPolicy denies a file outside the allow set", () => {
    // Arrange
    const config: PurityConfig = {
        boundaries: [{ from: ["lib/infra/**"], allow: ["lib/core/**"] }],
    };
    const files = [
        "lib/core/keep.mts",
        "lib/infra/other.mts",
        "lib/infra/store.mts",
    ];

    // Act
    const policy = selectPurityPolicy({ config, files });

    // Assert
    assert.deepEqual(policy.boundaries, {
        "lib/infra/other.mts": ["lib/infra/other.mts", "lib/infra/store.mts"],
        "lib/infra/store.mts": ["lib/infra/other.mts", "lib/infra/store.mts"],
    });
});

test("selectPurityPolicy keeps test files out of allow rules", () => {
    // Arrange
    const config: PurityConfig = {
        boundaries: [{ from: ["lib/core/**"], allow: ["lib/core/**"] }],
    };
    const files = ["lib/core/use.test.mts", "lib/infra/store.mts"];

    // Act
    const policy = selectPurityPolicy({ config, files });

    // Assert
    assert.deepEqual(policy.boundaries, {});
});

test("selectPurityPolicy rejects an allow selector matching no supported file", () => {
    // Arrange
    const config: PurityConfig = {
        boundaries: [{ from: ["lib/**"], allow: ["lib/core/missing/**"] }],
    };

    // Act & Assert
    assert.throws(
        () => selectPurityPolicy({ config, files: ["lib/a.mts"] }),
        /purity: boundaries\[0\]\.allow selector "lib\/core\/missing\/\*\*" matches no supported file in the git scope/u,
    );
});

test("selectPurityPolicy rejects a boundary rule declaring neither list", () => {
    // Arrange
    const config: PurityConfig = { boundaries: [{ from: ["lib/**"] }] };

    // Act & Assert
    assert.throws(
        () =>
            selectPurityPolicy({
                config,
                files: ["lib/a.mts", "cli/run.mts"],
            }),
        /purity: boundaries\[0\] must declare exactly one of "deny" or "allow"/u,
    );
});

test("selectPurityPolicy rejects a boundary rule declaring both lists", () => {
    // Arrange
    const config: PurityConfig = {
        boundaries: [{ from: ["lib/**"], deny: ["cli/**"], allow: ["cli/**"] }],
    };

    // Act & Assert
    assert.throws(
        () =>
            selectPurityPolicy({
                config,
                files: ["lib/a.mts", "cli/run.mts"],
            }),
        /purity: boundaries\[0\] must declare exactly one of "deny" or "allow"/u,
    );
});

test("a branch cannot widen a boundary allow set into an exemption", () => {
    // Arrange
    const base: DefinedConfig = {
        version: "",
        purity: {
            boundaries: [{ from: ["src/**"], allow: ["src/core/**"] }],
        },
    };
    const working: DefinedConfig = {
        ...base,
        purity: {
            boundaries: [
                {
                    from: ["src/**"],
                    allow: ["src/core/**", "src/db/**"],
                },
            ],
        },
    };
    const files = ["src/core/a.ts", "src/db/b.ts", "src/db/c.ts"];

    // Act
    const policy = selectPurityPolicy({
        config: ratchetConfig({ base, working }).purity!,
        files,
    });

    // Assert
    assert.deepEqual(policy.boundaries?.["src/db/b.ts"], [
        "src/db/b.ts",
        "src/db/c.ts",
    ]);
});

test("purityPolicyJson carries boundaries when declared", () => {
    // Arrange
    const policy = selectPurityPolicy({
        config: { boundaries: [{ from: ["lib/**"], deny: ["cli/**"] }] },
        files: ["lib/a.mts", "cli/run.mts"],
    });

    // Act
    const json = purityPolicyJson({ policy });

    // Assert
    assert.match(json, /"boundaries":\{"lib\/a\.mts":\["cli\/run\.mts"\]\}/u);
});

test("purityPolicyJson carries the effect frontier when one is declared", () => {
    // Arrange
    const policy = selectPurityPolicy({
        config: {
            effects: { scope: ["lib/**"], allow: { "lib/a.mts": ["fs"] } },
        },
        files: ["lib/a.mts", "lib/pure.mts"],
    });

    // Act
    const json = purityPolicyJson({ policy });

    // Assert
    assert.match(
        json,
        /"effects":\{"scope":\["lib\/a\.mts","lib\/pure\.mts"\],"allow":\{"lib\/a\.mts":\["fs"\]\}\}/u,
    );
});

test("purityPolicyJson omits the effect frontier when none is declared", () => {
    // Arrange
    const policy = selectPurityPolicy({
        config: { pureModules: ["lib/a.mts"] },
        files: ["lib/a.mts"],
    });

    // Act
    const json = purityPolicyJson({ policy });

    // Assert
    assert.doesNotMatch(json, /effects/u);
});

test("purityPolicyJson is stable JSON for the baked rule", () => {
    // Arrange
    const policy = {
        pure: ["lib/a.ts"],
        cqs: { "lib/b.mts": { commands: ["save"], queries: [] } },
    };

    // Act
    const json = purityPolicyJson({ policy });

    // Assert
    assert.equal(
        json,
        '{"pure":["lib/a.ts"],"cqs":{"lib/b.mts":{"commands":["save"],"queries":[]}}}',
    );
});

test("compareStrings orders by code unit and reports equality", () => {
    // Act
    const results = [
        compareStrings("a", "b"),
        compareStrings("b", "a"),
        compareStrings("a", "a"),
    ];

    // Assert
    assert.deepEqual(results, [-1, 1, 0]);
});
