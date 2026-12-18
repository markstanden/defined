// Tests for core/tree-snapshot.mts: the stat-identity comparison.
// Run: node --test runtime/core/tree-snapshot.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { treeChanged } from "./tree-snapshot.mts";

test("treeChanged notices a size-only difference", () => {
    // Arrange — the after tree has one extra file and no changed entries.
    const before = new Map([["a.ts", "one"]]);
    const after = new Map([
        ["a.ts", "one"],
        ["b.ts", "two"],
    ]);

    // Act
    const changed = treeChanged(before, after);

    // Assert
    assert.equal(changed, true);
});

test("treeChanged notices an identity change", () => {
    // Act
    const changed = treeChanged(
        new Map([["a.ts", "one"]]),
        new Map([["a.ts", "two"]]),
    );

    // Assert
    assert.equal(changed, true);
});

test("treeChanged reports an unchanged tree", () => {
    // Act
    const unchanged = treeChanged(
        new Map([["a.ts", "one"]]),
        new Map([["a.ts", "one"]]),
    );

    // Assert
    assert.equal(unchanged, false);
});
