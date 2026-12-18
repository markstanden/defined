// Tests for core/fixture-files.mts: the deterministic maps the integration
// fixtures are built from. The end-to-end behaviour lives in
// runtime/fixture.test.mts; these tests keep the map itself reviewable without
// a container.
// Run: node --test runtime/core/fixture-files.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import {
    brokenFixtureFiles,
    cleanFixtureFiles,
    FIXTURE_TSCONFIG,
} from "./fixture-files.mts";

test("brokenFixtureFiles_carriesAnOffenceForEveryJudgedEcosystem", () => {
    // Act
    const files = brokenFixtureFiles();

    // Assert — the exact inventory: one anchor per ecosystem the gate judges,
    // plus the ignored-file control. Adding an ecosystem is a deliberate edit.
    assert.deepEqual(Object.keys(files).sort(), [
        ".defined.json",
        ".github/workflows/fixture--build.yml",
        ".gitignore",
        ".prettierignore",
        "broken.yml",
        "dotfiles/nvim/lazy-lock.json",
        "lib/contracts.mts",
        "lib/healthcheck.mts",
        "lib/typed.mts",
        "main.tf",
        "package.json",
        "script.sh",
        "src/Contracts/Contracts.csproj",
        "src/Contracts/Probe.cs",
        "tsconfig.json",
    ]);
});

test("brokenFixtureFiles_keepsTheFixtureOwnedTsconfigParseable", () => {
    // Act
    const parsed = JSON.parse(FIXTURE_TSCONFIG) as {
        compilerOptions: { types: unknown[] };
    };

    // Assert
    assert.deepEqual(parsed.compilerOptions.types, []);
});

test("cleanFixtureFiles_isAMinimalUnadoptedRepository", () => {
    // Act
    const files = cleanFixtureFiles();

    // Assert — nothing to adopt and nothing to repair.
    assert.deepEqual(Object.keys(files).sort(), ["README.md", "lib/echo.mts"]);
    assert.match(files["lib/echo.mts"] ?? "", /export function echo/u);
});
