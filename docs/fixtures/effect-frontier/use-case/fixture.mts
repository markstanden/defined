import assert from "node:assert/strict";
import { test } from "node:test";

import type { Clock } from "../../../../runtime/lib/adapters/clock.mts";
import { isExpired } from "../pure-core/fixture.mts";

/** Whether a plan is active at the instant the injected clock reports. */
export function isPlanActive({
    expiresAt,
    clock,
}: {
    expiresAt: Date;
    clock: Pick<Clock, "now">;
}): boolean {
    return !isExpired({ expiresAt, now: clock.now() });
}

test("a plan is inactive when the fake clock is past expiry", () => {
    // Arrange
    const clock = { now: () => new Date("2026-12-18T00:00:00Z") };
    const expiresAt = new Date("2026-12-17T00:00:00Z");

    // Act
    const active = isPlanActive({ expiresAt, clock });

    // Assert
    assert.equal(active, false);
});
