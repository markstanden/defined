import fc from "fast-check";

import { resolveSeed } from "../core/property-seed-resolve.mts";
import { error } from "./adapters/console.mts";
import { all } from "./adapters/env.mts";
import { random } from "./adapters/random.mts";

/**
 * Ambient loader for the property-test seed. The pure resolution lives in
 * `core/property-seed-resolve.mts`; this shell composes the environment
 * snapshot, random draw and console/stderr reporting, and configures
 * fast-check's global backstop.
 */

/**
 * This run's seed. Every property asserts with it; a failure is reproducible
 * by rerunning with `PROPERTY_SEED=<seed>`.
 */
export const PROPERTY_SEED = resolveSeed({
    env: all(),
    random,
});

error({ line: `property seed: ${PROPERTY_SEED}` });

// Backstop: a property that forgets its explicit seed still inherits the
// channel instead of flaking CI on a fresh seed.
fc.configureGlobal({ seed: PROPERTY_SEED });
