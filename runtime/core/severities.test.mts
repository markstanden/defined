// Tests for core/severities.mts: raises-only severity-floor maths.
// Run: node --test runtime/core/severities.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { isAtLeastFloor, raiseFloor, type Severity } from "./severities.mts";

test("values at or above the floor pass", () => {
    // Act
    const atFloor = isAtLeastFloor({ value: "warning", floor: "warning" });

    // Assert
    assert.equal(atFloor, true);
    assert.equal(isAtLeastFloor({ value: "error", floor: "warning" }), true);
});

test("values below the floor fail", () => {
    // Act
    const belowFloor = isAtLeastFloor({ value: "info", floor: "warning" });

    // Assert
    assert.equal(belowFloor, false);
    assert.equal(isAtLeastFloor({ value: "style", floor: "error" }), false);
});

test("raiseFloor keeps the stricter of two floors", () => {
    // Act
    const raised = raiseFloor({ current: "warning", requested: "error" });

    // Assert
    assert.equal(raised, "error");
    assert.equal(raiseFloor({ current: "error", requested: "info" }), "error");
    assert.equal(
        raiseFloor({ current: "warning", requested: "warning" }),
        "warning",
    );
});

test("unknown-severity message names the valid severities", () => {
    // Act & Assert
    assert.throws(
        () =>
            raiseFloor({
                current: "error",
                requested: "nope" as unknown as Severity,
            }),
        /expected one of: info, style, warning, error/u,
    );
});

test("unknown severities throw instead of ranking as zero", () => {
    // Act & Assert
    assert.throws(
        () =>
            isAtLeastFloor({
                value: "catastrophic" as unknown as Severity,
                floor: "error",
            }),
        /unknown severity/u,
    );

    // Assert
    assert.throws(
        () =>
            raiseFloor({
                current: "error",
                requested: "nope" as unknown as Severity,
            }),
        /unknown severity/u,
    );
});
