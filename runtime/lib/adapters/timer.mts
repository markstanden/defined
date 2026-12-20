// adapters/timer.mts — the Timer port and its node timer adapter.
//
// Thin wiring only: starts a repeating interval and returns the native timer
// handle so the caller owns its reference state and lifetime.

/** The timer capability the gate depends on. */
export interface Timer {
    /** Start a repeating interval in milliseconds. */
    interval(input: { callback: () => void; ms: number }): NodeJS.Timeout;
}

/**
 * Start a repeating interval.
 *
 * @param input The callback and period.
 * @param input.callback Invoked once per period.
 * @param input.ms Period in milliseconds.
 * @returns The interval handle.
 */
export function interval({
    callback,
    ms,
}: {
    callback: () => void;
    ms: number;
}): NodeJS.Timeout {
    return setInterval(callback, ms);
}

/** The node-backed Timer adapter. */
export const nodeTimer = { interval } satisfies Timer;
