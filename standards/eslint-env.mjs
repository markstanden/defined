// eslint-env.mjs — the seeded house ESLint config's environment facade.
//
// Plain ESM with no imports: the house config loads it inside the image, and a
// consumer that seeds `eslintConfig` runs the installed copy beside the config,
// so this file isolates the only ambient environment reads in the config.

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
