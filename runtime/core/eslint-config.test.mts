// Tests for core/eslint-config.mts: consumer ESLint config discovery.
// Run: node --test runtime/core/eslint-config.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import {
    CONSUMER_ESLINT_CONFIGS,
    ESLINT_EXAMPLE_NAME,
    conflictingEslintConfigs,
    hasConsumerEslintConfig,
} from "./eslint-config.mts";

test("CONSUMER_ESLINT_CONFIGS is the flat-config name set", () => {
    // Act & Assert
    assert.deepEqual(
        [...CONSUMER_ESLINT_CONFIGS],
        [
            "eslint.config.js",
            "eslint.config.mjs",
            "eslint.config.cjs",
            "eslint.config.ts",
            "eslint.config.mts",
            "eslint.config.cts",
        ],
    );
});

test("hasConsumerEslintConfig finds a root config of any flat-config name", () => {
    // Act
    const mjs = hasConsumerEslintConfig({ files: ["eslint.config.mjs"] });

    // Assert — one root config of each flat-config name.
    assert.equal(mjs, true);
    assert.equal(
        hasConsumerEslintConfig({
            files: ["eslint.config.ts", "src/a.ts"],
        }),
        true,
    );
});

test("hasConsumerEslintConfig ignores nested configs and the example sidecar", () => {
    // Act
    const nested = hasConsumerEslintConfig({
        files: ["packages/x/eslint.config.mjs"],
    });

    // Assert — a nested config and the example sidecar are both ignored.
    assert.equal(nested, false);
    assert.equal(
        hasConsumerEslintConfig({ files: [ESLINT_EXAMPLE_NAME] }),
        false,
    );
});

test("hasConsumerEslintConfig is false with no config", () => {
    // Act
    const unrelatedFiles = hasConsumerEslintConfig({
        files: ["package.json", "src/a.ts"],
    });

    // Assert — no config at all, and an empty file list.
    assert.equal(unrelatedFiles, false);
    assert.equal(hasConsumerEslintConfig({ files: [] }), false);
});

test("conflictingEslintConfigs lists a root config that shadows the owned one", () => {
    // Act
    const conflicts = conflictingEslintConfigs({
        files: [
            "eslint.config.js",
            "eslint.config.mjs",
            "packages/x/eslint.config.cjs",
            "src/a.ts",
        ],
        owned: "eslint.config.mjs",
    });

    // Assert — a nested config is not a conflict; the owned name is excluded.
    assert.deepEqual(conflicts, ["eslint.config.js"]);
});

test("conflictingEslintConfigs is empty when only the owned config exists", () => {
    // Act & Assert
    assert.deepEqual(
        conflictingEslintConfigs({
            files: ["eslint.config.mjs", "src/a.ts"],
            owned: "eslint.config.mjs",
        }),
        [],
    );
});
