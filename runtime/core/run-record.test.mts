// Tests for runtime/core/run-record.mts: pure selection among timed run records.
// Run: node --test runtime/core/run-record.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { latestRunRecord } from "./run-record.mts";

test("latestRunRecord reports null for an empty candidate list", () => {
    // Act
    const latest = latestRunRecord({ records: [] });

    // Assert
    assert.equal(latest, null);
});

test("latestRunRecord returns only the verb and text for a single candidate", () => {
    // Arrange
    const record = {
        verb: "comply" as const,
        text: "comply\n",
        modifiedMs: 10,
    };

    // Act
    const latest = latestRunRecord({ records: [record] });

    // Assert
    assert.deepEqual(latest, { verb: "comply", text: "comply\n" });
});

test("latestRunRecord picks the candidate with the latest modification time", () => {
    // Arrange
    const records = [
        { verb: "comply" as const, text: "comply\n", modifiedMs: 100 },
        { verb: "verify" as const, text: "verify\n", modifiedMs: 200 },
    ];

    // Act
    const latest = latestRunRecord({ records });

    // Assert
    assert.deepEqual(latest, { verb: "verify", text: "verify\n" });
});

test("latestRunRecord keeps the current candidate when the next is older", () => {
    // Arrange
    const records = [
        { verb: "comply" as const, text: "comply\n", modifiedMs: 200 },
        { verb: "verify" as const, text: "verify\n", modifiedMs: 100 },
    ];

    // Act
    const latest = latestRunRecord({ records });

    // Assert
    assert.deepEqual(latest, { verb: "comply", text: "comply\n" });
});

test("latestRunRecord keeps the earlier candidate when modification times tie", () => {
    // Arrange
    const records = [
        { verb: "comply" as const, text: "comply\n", modifiedMs: 100 },
        { verb: "verify" as const, text: "verify\n", modifiedMs: 100 },
    ];

    // Act
    const latest = latestRunRecord({ records });

    // Assert
    assert.deepEqual(latest, { verb: "comply", text: "comply\n" });
});
