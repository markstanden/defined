// adapters/env.mts — the Environment port and its process:os adapter.
//
// Thin wiring only: reads and snapshots the process environment and returns
// the OS temporary directory.

import { homedir as osHomedir, tmpdir as osTmpdir } from "node:os";

/** The environment capability the gate depends on. */
export interface Environment {
    /** Read one named environment variable. */
    read(input: { name: string }): string | undefined;
    /** Snapshot the process environment as a copy. */
    all(): NodeJS.ProcessEnv;
    /** The OS temporary directory path. */
    tmpdir(): string;
    /** The current user's home directory. */
    homedir(): string;
}

/**
 * Read one named environment variable.
 *
 * @param input The variable to read.
 * @param input.name Variable name.
 * @returns The value, or undefined when the name is absent.
 */
export function read({ name }: { name: string }): string | undefined {
    return process.env[name];
}

/**
 * Snapshot the process environment as a new object.
 *
 * @returns A copy of the current environment variables.
 */
export function all(): NodeJS.ProcessEnv {
    return { ...process.env };
}

/**
 * Read the OS temporary directory path.
 *
 * @returns The temporary directory path.
 */
export function tmpdir(): string {
    return osTmpdir();
}

/**
 * Read the current user's home directory.
 *
 * @returns The home directory path.
 */
export function homedir(): string {
    return osHomedir();
}

/** The process:os-backed Environment adapter. */
export const nodeEnv = { read, all, tmpdir, homedir } satisfies Environment;
