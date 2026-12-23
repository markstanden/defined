// Tests for core/seeded-files.mts: the seed token → gate-owned file map.
// Run: node --test runtime/core/seeded-files.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { gateOwnedTargets } from "./seeded-files.mts";

test("gateOwnedTargets returns every opted-in target in token order", () => {
    // Act
    const targets = gateOwnedTargets({
        seed: ["workflow", "eslintConfig", "editorconfig", "agentsBlock", "tsconfig"],
    });

    // Assert
    assert.deepEqual(targets, [
        ".editorconfig",
        "eslint.config.mjs",
        "eslint-env.mjs",
        "cognitive-complexity.mjs",
        "no-boolean-flag.mjs",
        "duplicate-shapes.mjs",
        "regex-density.mjs",
        "ast-walk.mjs",
        "tsconfig.json",
        "AGENTS.md",
        ".github/workflows/defined--verify.yml",
    ]);
});

test("gateOwnedTargets returns no targets when seed is absent", () => {
    // Act
    const targets = gateOwnedTargets({});

    // Assert
    assert.deepEqual(targets, []);
});

test("gateOwnedTargets includes AGENTS.md when agentsBlock is seeded", () => {
    // Act
    const targets = gateOwnedTargets({ seed: ["agentsBlock"] });

    // Assert
    assert.deepEqual(targets, ["AGENTS.md"]);
});
