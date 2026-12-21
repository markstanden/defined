// Tests for core/audit-declarations.mts: purity policy declarations and roles.
// Run: node --test runtime/core/audit-declarations.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import type { DefinedConfig } from "../lib/config.mts";
import { auditDeclarations } from "./audit-declarations.mts";

const CONFIG_FILE = ".defined.json";

function configWith(purity: DefinedConfig["purity"]): DefinedConfig {
    return { version: "", purity } as DefinedConfig;
}

test("auditDeclarations_pureSelectors_assignThePureRole", () => {
    // Arrange
    const config = configWith({ pureModules: ["runtime/core/**"] });
    const files = [
        "runtime/core/a.mts",
        "runtime/core/a.test.mts",
        "README.md",
    ];

    // Act
    const audit = auditDeclarations({ config, files, allFiles: files });

    // Assert
    assert.deepEqual(audit.findings, []);
    assert.deepEqual(audit.roles, [
        { path: "runtime/core/a.mts", roles: ["pure"] },
    ]);
    assert.deepEqual(audit.declarations, {
        pureModules: ["runtime/core/a.mts"],
        commands: [],
        queries: [],
        adapters: [],
        frontier: [],
    });
});

test("auditDeclarations_missingPurityObject_reportsPurityUndeclared", () => {
    // Arrange
    const config = { version: "" } as DefinedConfig;

    // Act
    const audit = auditDeclarations({
        config,
        files: ["lib/a.mts"],
        allFiles: ["lib/a.mts"],
    });

    // Assert
    assert.deepEqual(audit.findings, [
        {
            check: "audit",
            kind: "finding",
            rule: "audit/purity-undeclared",
            message: "no purity policy declared in .defined.json",
            file: CONFIG_FILE,
        },
    ]);
    assert.deepEqual(audit.roles, []);
    assert.deepEqual(audit.declarations, {
        pureModules: [],
        commands: [],
        queries: [],
        adapters: [],
        frontier: [],
    });
});

test("auditDeclarations_staleSelector_returnsDeclarationErrorInsteadOfThrowing", () => {
    // Arrange
    const config = configWith({ pureModules: ["missing/**"] });

    // Act
    const audit = auditDeclarations({
        config,
        files: ["lib/a.mts"],
        allFiles: ["lib/a.mts"],
    });

    // Assert
    assert.deepEqual(audit.findings, [
        {
            check: "audit",
            kind: "finding",
            rule: "audit/declaration-error",
            message:
                'purity: pureModules selector "missing/**" matches no supported file in the git scope',
            file: CONFIG_FILE,
        },
    ]);
    assert.deepEqual(audit.roles, []);
});

test("auditDeclarations_targetOutsideGatedFiles_returnsDeclarationError", () => {
    // Arrange
    const config = configWith({
        commands: [{ file: "lib/receipts.mts", name: "saveReceipt" }],
    });

    // Act
    const audit = auditDeclarations({
        config,
        files: ["lib/other.mts"],
        allFiles: ["lib/receipts.mts", "lib/other.mts"],
    });

    // Assert
    assert.deepEqual(audit.findings, [
        {
            check: "audit",
            kind: "finding",
            rule: "audit/declaration-error",
            message:
                'purity: command "saveReceipt" is declared in "lib/receipts.mts", which is outside the content scope declared by scope.include — widen the scope or move the declaration',
            file: CONFIG_FILE,
        },
    ]);
});

test("auditDeclarations_adapterOutsideFrontier_returnsDeclarationError", () => {
    // Arrange
    const config = configWith({
        effects: {
            scope: ["lib/**"],
            allow: { "src/a.mts": ["fs"] },
        },
    });
    const files = ["lib/a.mts", "src/a.mts"];

    // Act
    const audit = auditDeclarations({ config, files, allFiles: files });

    // Assert
    assert.deepEqual(audit.findings, [
        {
            check: "audit",
            kind: "finding",
            rule: "audit/declaration-error",
            message:
                'purity: effects.allow["src/a.mts"] is outside purity.effects.scope — widen the scope or move the entry',
            file: CONFIG_FILE,
        },
    ]);
});

test("auditDeclarations_frontierCoveringOnlyAdapters_returnsDeclarationError", () => {
    // Arrange
    const config = configWith({
        effects: {
            scope: ["lib/proc.mts"],
            allow: { "lib/proc.mts": ["fs"] },
        },
    });
    const files = ["lib/a.mts", "lib/proc.mts"];

    // Act
    const audit = auditDeclarations({ config, files, allFiles: files });

    // Assert
    assert.deepEqual(audit.findings, [
        {
            check: "audit",
            kind: "finding",
            rule: "audit/declaration-error",
            message:
                "purity: effects.scope matches only declared adapters — widen it to cover the code you own (for example your coverage.node.source selectors)",
            file: CONFIG_FILE,
        },
    ]);
});

test("auditDeclarations_fileInTwoPurityRoles_listsEachRole", () => {
    // Arrange
    const config = configWith({
        pureModules: ["lib/**"],
        effects: {
            scope: ["lib/**"],
            allow: { "lib/proc.mts": ["fs"] },
        },
    });
    const files = ["lib/a.mts", "lib/proc.mts"];

    // Act
    const audit = auditDeclarations({ config, files, allFiles: files });

    // Assert
    assert.deepEqual(audit.findings, []);
    assert.deepEqual(audit.roles, [
        { path: "lib/a.mts", roles: ["pure", "frontier"] },
        { path: "lib/proc.mts", roles: ["pure", "adapter", "frontier"] },
    ]);
});

test("auditDeclarations_layerFileInTwoRanks_returnsDeclarationError", () => {
    // Arrange
    const config = configWith({
        layers: [
            { rank: 0, selectors: ["lib/**"] },
            { rank: 1, selectors: ["lib/**"] },
        ],
    });

    // Act
    const audit = auditDeclarations({
        config,
        files: ["lib/a.mts"],
        allFiles: ["lib/a.mts"],
    });

    // Assert
    assert.deepEqual(audit.findings, [
        {
            check: "audit",
            kind: "finding",
            rule: "audit/declaration-error",
            message:
                'purity: layers: "lib/a.mts" is declared in rank 0 and rank 1',
            file: CONFIG_FILE,
        },
    ]);
});

test("auditDeclarations_cqsTargets_returnsTheFullAuditShape", () => {
    // Arrange
    const config = configWith({
        commands: [{ file: "lib/receipts.mts", name: "saveReceipt" }],
        queries: [{ file: "lib/receipts.mts", name: "readReceipt" }],
    });
    const files = ["lib/receipts.mts"];

    // Act
    const audit = auditDeclarations({ config, files, allFiles: files });

    // Assert
    assert.deepEqual(audit, {
        findings: [],
        roles: [{ path: "lib/receipts.mts", roles: ["cqs"] }],
        declarations: {
            pureModules: [],
            commands: [{ file: "lib/receipts.mts", name: "saveReceipt" }],
            queries: [{ file: "lib/receipts.mts", name: "readReceipt" }],
            adapters: [],
            frontier: [],
        },
    });
});

test("auditDeclarations_undeclaredFile_returnsTheFullAuditShape", () => {
    // Arrange
    const config = configWith({
        effects: {
            scope: ["lib/**"],
            allow: { "lib/proc.mts": ["fs"] },
        },
    });
    const files = ["lib/a.mts", "lib/proc.mts", "src/orphan.mts"];

    // Act
    const audit = auditDeclarations({ config, files, allFiles: files });

    // Assert
    assert.deepEqual(audit, {
        findings: [
            {
                check: "audit",
                kind: "finding",
                rule: "audit/undeclared-file",
                message:
                    "undeclared file: src/orphan.mts is not selected by any purity declaration",
                file: "src/orphan.mts",
            },
        ],
        roles: [
            { path: "lib/a.mts", roles: ["frontier"] },
            { path: "lib/proc.mts", roles: ["adapter", "frontier"] },
            { path: "src/orphan.mts", roles: ["undeclared"] },
        ],
        declarations: {
            pureModules: [],
            commands: [],
            queries: [],
            adapters: ["lib/proc.mts"],
            frontier: ["lib/a.mts", "lib/proc.mts"],
        },
    });
});

test("auditDeclarations_declarationsAcrossFiles_areDeterministicallySorted", () => {
    // Arrange — config order is deliberately non-sorted for files and adapters.
    const config = configWith({
        commands: [
            { file: "lib/z.mts", name: "saveZ" },
            { file: "lib/a.mts", name: "saveA" },
            { file: "lib/z.mts", name: "voidZ" },
        ],
        queries: [
            { file: "lib/z.mts", name: "readZ" },
            { file: "lib/a.mts", name: "readA" },
        ],
        effects: {
            scope: ["lib/**"],
            allow: {
                "lib/z.mts": ["fs"],
                "lib/a.mts": ["clock"],
            },
        },
    });
    const files = ["lib/a.mts", "lib/n.mts", "lib/z.mts"];

    // Act
    const audit = auditDeclarations({ config, files, allFiles: files });

    // Assert
    assert.deepEqual(audit.declarations, {
        pureModules: [],
        commands: [
            { file: "lib/a.mts", name: "saveA" },
            { file: "lib/z.mts", name: "saveZ" },
            { file: "lib/z.mts", name: "voidZ" },
        ],
        queries: [
            { file: "lib/a.mts", name: "readA" },
            { file: "lib/z.mts", name: "readZ" },
        ],
        adapters: ["lib/a.mts", "lib/z.mts"],
        frontier: ["lib/a.mts", "lib/n.mts", "lib/z.mts"],
    });
});

test("auditDeclarations_cqsFileInOtherRoles_listsCqsWithThem", () => {
    // Arrange
    const config = configWith({
        pureModules: ["lib/**"],
        commands: [{ file: "lib/a.mts", name: "save" }],
        effects: {
            scope: ["lib/**"],
            allow: { "lib/proc.mts": ["fs"] },
        },
    });
    const files = ["lib/a.mts", "lib/proc.mts"];

    // Act
    const audit = auditDeclarations({ config, files, allFiles: files });

    // Assert
    assert.deepEqual(audit.roles, [
        { path: "lib/a.mts", roles: ["pure", "frontier", "cqs"] },
        { path: "lib/proc.mts", roles: ["pure", "adapter", "frontier"] },
    ]);
});

test("auditDeclarations_nonInventoryOrderedFiles_preserveInputOrder", () => {
    // Arrange
    const config = configWith({
        effects: { scope: ["lib/a.mts"], allow: {} },
    });
    const files = ["src/z.mts", "lib/a.mts", "src/b.mts"];

    // Act
    const audit = auditDeclarations({ config, files, allFiles: files });

    // Assert
    assert.deepEqual(
        audit.roles.map((entry) => entry.path),
        ["src/z.mts", "lib/a.mts", "src/b.mts"],
    );
    assert.deepEqual(
        audit.findings.map((finding) => finding.file),
        ["src/z.mts", "src/b.mts"],
    );
});

test("auditDeclarations_noJsTsFiles_returnsNoFindingsOrRoles", () => {
    // Arrange
    const config = configWith({});

    // Act
    const audit = auditDeclarations({
        config,
        files: ["README.md"],
        allFiles: ["README.md"],
    });

    // Assert
    assert.deepEqual(audit.findings, []);
    assert.deepEqual(audit.roles, []);
});
