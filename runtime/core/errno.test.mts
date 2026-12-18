// Tests for runtime/core/errno.mts: the shared error-code predicate.
// Run: node --test runtime/core/errno.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { isErrno } from "./errno.mts";

test("isErrno matches the code a rejected call carries", () => {
    // Arrange
    const error = Object.assign(new Error("missing"), { code: "ENOENT" });

    // Act
    const matched = isErrno(error, "ENOENT");

    // Assert
    assert.equal(matched, true);
});

test("isErrno refuses a different code", () => {
    // Arrange
    const error = Object.assign(new Error("busy"), { code: "EEXIST" });

    // Act
    const matched = isErrno(error, "ENOENT");

    // Assert
    assert.equal(matched, false);
});

test("isErrno refuses a thrown value that carries no code", () => {
    // Arrange
    const values: readonly unknown[] = [null, undefined, "ENOENT", 1];

    // Act
    const matched = values.map((value) => isErrno(value, "ENOENT"));

    // Assert
    assert.deepEqual(matched, [false, false, false, false]);
});
