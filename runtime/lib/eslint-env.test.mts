// Tests for standards/eslint-env.mjs: the seeded house ESLint env facade.
// Run: node --test runtime/lib/eslint-env.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { read } from "../../standards/eslint-env.mjs";

const NAME = "DEFINED_ESLINT_ENV_TEST";

function restoreEnv(previous: string | undefined): void {
    if (previous === undefined) {
        delete process.env[NAME];
    } else {
        process.env[NAME] = previous;
    }
}

// Why use ambient-environment here: the facade's contract reads the live process environment; the test sets and restores a unique variable.
test("read returns the named environment value", () => {
    // Arrange
    const previous = process.env[NAME];
    process.env[NAME] = "abc";
    try {
        // Act
        const value = read({ name: NAME });

        // Assert
        assert.equal(value, "abc");
    } finally {
        restoreEnv(previous);
    }
});

// Why use ambient-environment here: the facade reads the live process environment; the test sets an empty unique variable and restores its prior value.
test("read returns an empty string value rather than undefined", () => {
    // Arrange
    const previous = process.env[NAME];
    process.env[NAME] = "";
    try {
        // Act
        const value = read({ name: NAME });

        // Assert
        assert.equal(value, "");
    } finally {
        restoreEnv(previous);
    }
});

// Why use ambient-environment here: the facade reads the live process environment; the test removes a unique variable and restores its prior value.
test("read returns undefined for an absent name", () => {
    // Arrange
    const previous = process.env[NAME];
    delete process.env[NAME];
    try {
        // Act
        const value = read({ name: NAME });

        // Assert
        assert.equal(value, undefined);
    } finally {
        restoreEnv(previous);
    }
});
