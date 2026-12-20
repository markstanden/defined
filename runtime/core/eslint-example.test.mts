// Tests for core/eslint-example.mts: pure exclusion-line edits.
// Run: node --test runtime/core/eslint-example.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { ESLINT_EXAMPLE_NAME } from "./eslint-config.mts";
import { addExclusion, pruneExclusion } from "./eslint-example.mts";

test("addExclusion appends the entry after content without a trailing newline", () => {
    // Act & Assert
    assert.deepEqual(addExclusion({ current: "existing" }), {
        changed: true,
        text: `existing\n${ESLINT_EXAMPLE_NAME}\n`,
    });
});

test("addExclusion writes the entry line for empty content", () => {
    // Act & Assert
    assert.deepEqual(addExclusion({ current: "" }), {
        changed: true,
        text: `${ESLINT_EXAMPLE_NAME}\n`,
    });
});

test("addExclusion appends the entry after newline-terminated content", () => {
    // Act & Assert
    assert.deepEqual(addExclusion({ current: "keep.ts\n" }), {
        changed: true,
        text: `keep.ts\n${ESLINT_EXAMPLE_NAME}\n`,
    });
});

test("addExclusion leaves content with an existing entry unchanged", () => {
    // Act & Assert
    assert.deepEqual(addExclusion({ current: `${ESLINT_EXAMPLE_NAME}\n` }), {
        changed: false,
        text: `${ESLINT_EXAMPLE_NAME}\n`,
    });
});

test("pruneExclusion removes only the sidecar line", () => {
    // Act & Assert
    assert.deepEqual(
        pruneExclusion({ current: `keep.ts\n${ESLINT_EXAMPLE_NAME}\n` }),
        {
            changed: true,
            text: "keep.ts\n",
        },
    );
});

test("pruneExclusion leaves content without the entry unchanged", () => {
    // Act & Assert
    assert.deepEqual(pruneExclusion({ current: "keep.ts\n" }), {
        changed: false,
        text: "keep.ts\n",
    });
});
