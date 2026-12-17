// adapters/clock.mts — the wall-clock port and its node adapter.
//
// Thin wiring only: `now()` is the one wall-clock read, and `todayIso()`
// formats it as the UTC calendar date the migration deadlines use.

/** The wall-clock capability the gate depends on. */
export interface Clock {
    /** The current instant. */
    now(): Date;
    /** The current UTC calendar date as `YYYY-MM-DD`. */
    todayIso(): string;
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

/** The node-backed Clock adapter. */
export const nodeClock = { now, todayIso } satisfies Clock;
