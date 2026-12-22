// Tests for core/eslint-example.mts: pure exclusion-line edits.
// Run: node --test runtime/core/eslint-example.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { ESLINT_EXAMPLE_NAME } from "./eslint-config.mts";
import { addExclusion, pruneExclusion } from "./eslint-example.mts";

// Why not use property here: fixed sidecar-edit cases, not a generated domain
const ADD_CASES = [
    {
        label: "appends after content without a trailing newline",
        current: "existing",
        text: `existing\n${ESLINT_EXAMPLE_NAME}\n`,
        changed: true,
    },
    {
        label: "writes the entry line for empty content",
        current: "",
        text: `${ESLINT_EXAMPLE_NAME}\n`,
        changed: true,
    },
    {
        label: "appends after newline-terminated content",
        current: "keep.ts\n",
        text: `keep.ts\n${ESLINT_EXAMPLE_NAME}\n`,
        changed: true,
    },
    {
        label: "leaves entry-only content unchanged",
        current: `${ESLINT_EXAMPLE_NAME}\n`,
        text: `${ESLINT_EXAMPLE_NAME}\n`,
        changed: false,
    },
    {
        label: "leaves content unchanged when the entry has following lines",
        current: `keep.ts\n${ESLINT_EXAMPLE_NAME}\nother.ts\n`,
        text: `keep.ts\n${ESLINT_EXAMPLE_NAME}\nother.ts\n`,
        changed: false,
    },
];

// Why not use property here: fixed boundary cases around newline separators and exact-line matching, not a law
for (const row of ADD_CASES) {
    test(`addExclusion ${row.label}`, () => {
        // Act & Assert
        assert.deepEqual(addExclusion({ current: row.current }), {
            changed: row.changed,
            text: row.text,
        });
    });
}

// Why not use property here: fixed prune cases, not a generated domain
const PRUNE_CASES = [
    {
        label: "removes a sole sidecar line",
        current: `${ESLINT_EXAMPLE_NAME}\n`,
        text: "",
        changed: true,
    },
    {
        label: "removes a leading sidecar line leaving the next line",
        current: `${ESLINT_EXAMPLE_NAME}\nother.ts\n`,
        text: "other.ts\n",
        changed: true,
    },
    {
        label: "removes only the sidecar line from the middle",
        current: `keep.ts\n${ESLINT_EXAMPLE_NAME}\nother.ts\n`,
        text: "keep.ts\nother.ts\n",
        changed: true,
    },
    {
        label: "removes a trailing sidecar line",
        current: `keep.ts\n${ESLINT_EXAMPLE_NAME}\n`,
        text: "keep.ts\n",
        changed: true,
    },
    {
        label: "removes every duplicate sidecar line",
        current: `${ESLINT_EXAMPLE_NAME}\nkeep.ts\n${ESLINT_EXAMPLE_NAME}\n`,
        text: "keep.ts\n",
        changed: true,
    },
    {
        label: "leaves content unchanged when no sidecar line exists",
        current: "keep.ts\n",
        text: "keep.ts\n",
        changed: false,
    },
];

// Why not use property here: fixed boundary cases around exact-line filtering and preserved lines, not a law
for (const row of PRUNE_CASES) {
    test(`pruneExclusion ${row.label}`, () => {
        // Act & Assert
        assert.deepEqual(pruneExclusion({ current: row.current }), {
            changed: row.changed,
            text: row.text,
        });
    });
}
