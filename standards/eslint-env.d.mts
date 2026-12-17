// Type declarations for the seeded ESLint environment facade.
//
// The facade runs inside the image's ESLint config and is plain JS; this file
// gives the gate's own TypeScript test suite a faithful shape without turning
// the module into TypeScript.

/** One named environment variable to read. */
export interface EnvironmentVar {
    /** Variable name. */
    name: string;
}

/**
 * Read one named environment variable.
 *
 * @param input The variable to read.
 * @returns The value, or undefined when the name is absent.
 */
export function read(input: EnvironmentVar): string | undefined;
