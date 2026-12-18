// adapters/env.mts — the Environment port and its process:os adapter.
//
// Thin wiring only: reads and snapshots the process environment and returns
// the OS temporary directory.

import {
    cpus as osCpus,
    homedir as osHomedir,
    tmpdir as osTmpdir,
} from "node:os";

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
    /** The first CPU model the OS reports, or `unknown` when none. */
    cpuModel(): string;
    /** The number of logical CPU cores the OS reports. */
    logicalCores(): number;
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

/**
 * Read the first CPU model the OS reports.
 *
 * @param input The CPU source; production uses node:os's cpus.
 * @param input.cpus Returns the platform's CPU list; injectable for tests.
 * @returns The CPU model string, or `unknown` when the source reports no CPUs.
 */
export function cpuModel({
    cpus = osCpus,
}: { cpus?: typeof osCpus } = {}): string {
    return cpus()[0]?.model ?? "unknown";
}

/**
 * Count the logical CPU cores the OS reports.
 *
 * @returns The logical core count.
 */
export function logicalCores(): number {
    return osCpus().length;
}

/** The process:os-backed Environment adapter. */
export const nodeEnv = {
    read,
    all,
    tmpdir,
    homedir,
    cpuModel,
    logicalCores,
} satisfies Environment;
