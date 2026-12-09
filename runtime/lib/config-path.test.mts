// Tests for runtime/lib/config-path.mts: runtime config dir resolution.
// Run: node --test runtime/lib/config-path.test.mts

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";

import {
    gateConfigPath,
    standardsDir,
    standardsPath,
    toolVersionsPath,
} from "./config-path.mts";

test("gateConfigPath resolves under the runtime's own config directory", () => {
    // Act
    const path = gateConfigPath({ name: "yamllint.yml" });

    // Assert
    assert.match(path, /\/config\/yamllint\.yml$/u);
    assert.equal(existsSync(path), true);
});

test("standardsDir resolves to the sibling standards directory", () => {
    // Act
    const dir = standardsDir();

    // Assert
    assert.match(dir, /\/standards$/u);
    assert.equal(existsSync(dir), true);
});

test("standardsPath resolves a file under the sibling standards directory", () => {
    // Act
    const path = standardsPath({ name: "eslint.config.mjs" });

    // Assert
    assert.match(path, /\/standards\/eslint\.config\.mjs$/u);
    assert.equal(existsSync(path), true);
});

test("toolVersionsPath resolves the pinned tool versions file", () => {
    // Act
    const path = toolVersionsPath();

    // Assert
    assert.match(path, /\/tool-versions\.env$/u);
    assert.equal(existsSync(path), true);
});
