// eslint-env.mjs — the seeded house ESLint config's environment facade.
//
// Plain ESM with no imports: the house config loads it inside the image, and a
// consumer that seeds `eslintConfig` runs the installed copy beside the config,
// so this file isolates the only ambient environment reads in the config. That
// shipped location is why it stays the sanctioned plain-ESM adapter seam
// instead of importing the TypeScript runtime env adapter: see
// `docs/decisions/plain-esm-eslint-env-seam.md`. Keep every shipped plain-ESM
// environment read behind this facade; do not add a second allow entry.

/**
 * Read one named environment variable.
 *
 * @param input The variable to read.
 * @param input.name Variable name.
 * @returns The value, or undefined when the name is absent.
 */
export function read({ name }) {
    return process.env[name];
}
