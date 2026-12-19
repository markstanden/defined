// adapters/random.mts — the Random port and its Math.random adapter.
//
// Thin wiring only: property-test seeding is the one random draw the support
// helper needs.

/** The random capability the property-test seed helper depends on. */
export interface Random {
    /** Draw one value in `[0, 1)`. */
    random(): number;
}

/**
 * Draw one value in `[0, 1)`.
 *
 * @returns A random number.
 */
export function random(): number {
    return Math.random();
}

/** The Math.random-backed Random adapter. */
export const nodeRandom = { random } satisfies Random;
