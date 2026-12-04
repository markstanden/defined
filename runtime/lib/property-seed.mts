import fc from "fast-check";

/**
 * The committed CI seed — the one place a pin changes. Bump it deliberately,
 * through a PR, to re-arm CI with a fresh world.
 */
export const PROPERTY_PIN = 20261204;

/**
 * Resolve this run's seed: an explicit `PROPERTY_SEED` override wins (a
 * reproduction run), then the CI pin, then a fresh random seed so local runs
 * keep exploring.
 *
 * @param root0 The injected decision inputs.
 * @param root0.env The process environment; injected so the decision is testable.
 * @param root0.random A `[0, 1)` draw; injected for the same reason.
 * @returns A non-negative integer seed for the run.
 * @throws When `PROPERTY_SEED` is set but is not a non-negative integer.
 */
export function resolveSeed({
    env,
    random,
}: {
    readonly env: Readonly<Record<string, string | undefined>>;
    random: () => number;
}): number {
    if (env.PROPERTY_SEED !== undefined) {
        if (!/^\d+$/u.test(env.PROPERTY_SEED)) {
            throw new Error("PROPERTY_SEED must be a non-negative integer");
        }
        return Number(env.PROPERTY_SEED);
    }
    if (env.CI !== undefined || env.TF_BUILD !== undefined) {
        return PROPERTY_PIN;
    }
    return Math.floor(random() * 0x7fffffff);
}

/**
 * This run's seed. Every property asserts with it; a failure is reproducible
 * by rerunning with `PROPERTY_SEED=<seed>`.
 */
export const PROPERTY_SEED = resolveSeed({
    env: process.env,
    random: Math.random,
});

console.error(`property seed: ${PROPERTY_SEED}`);

// Backstop: a property that forgets its explicit seed still inherits the
// channel instead of flaking CI on a fresh seed.
fc.configureGlobal({ seed: PROPERTY_SEED });
