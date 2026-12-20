// adapters/timer.mts — the Timer port and its node timer adapter.
//
// Thin wiring only: starts a repeating interval and returns a handle that owns
// its reference state and lifetime.

/** A running interval created by the Timer port. */
export interface TimerHandle {
    /** Prevent this interval from keeping the event loop alive. */
    unref(): void;
    /** Report whether this interval currently keeps the event loop alive. */
    hasRef(): boolean;
    /** Stop the interval. */
    stop(): void;
}

/** The timer capability the gate depends on. */
export interface Timer {
    /** Start a repeating interval in milliseconds. */
    interval(input: { callback: () => void; ms: number }): TimerHandle;
}

/**
 * Start a repeating interval.
 *
 * @param input The callback and period.
 * @param input.callback Invoked once per period.
 * @param input.ms Period in milliseconds.
 * @returns A handle to observe, unreference and stop the interval.
 */
export function interval({
    callback,
    ms,
}: {
    callback: () => void;
    ms: number;
}): TimerHandle {
    const timer = setInterval(callback, ms);
    return {
        unref: () => timer.unref(),
        hasRef: () => timer.hasRef(),
        stop: () => clearInterval(timer),
    };
}

/** The node-backed Timer adapter. */
export const nodeTimer = { interval } satisfies Timer;
