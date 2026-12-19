// adapters/clock.mts — the clock port and its node adapter.
//
// Thin wiring only: `now()` is the wall-clock read, `monotonicNow()` is the
// elapsed-time read, and `todayIso()` formats the instant as the UTC calendar
// date the migration deadlines use.

/** The clock capability the gate depends on. */
export interface Clock {
    /** The current instant. */
    now(): Date;
    /** The current UTC calendar date as `YYYY-MM-DD`. */
    todayIso(): string;
    /** Monotonic milliseconds since process start; never a wall clock. */
    monotonicNow(): number;
}

/**
 * Read the wall clock once.
 *
 * @returns The current instant.
 */
export function now(): Date {
    return new Date();
}

/**
 * Format the current instant as its UTC calendar date.
 *
 * @returns The UTC date as `YYYY-MM-DD`.
 */
export function todayIso(): string {
    return now().toISOString().slice(0, 10);
}

/**
 * Read monotonic milliseconds since process start.
 *
 * @returns Monotonic elapsed milliseconds; never a wall clock.
 */
export function monotonicNow(): number {
    return performance.now();
}

/** The node-backed Clock adapter. */
export const nodeClock = { now, todayIso, monotonicNow } satisfies Clock;
