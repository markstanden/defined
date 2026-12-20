// runtime/lib/ctx.mts — run-context assembly for the gate.
//
// argv parsing is pure and lives in core/argv.mts; scan-path resolution is
// pure in core/ctx.mts; this module supplies the path and filesystem adapter
// operations, derives the repo root and assembles the context. Never imports
// steps.

import { isAbsolute, relative, resolve, sep } from "node:path";

import { deriveRepoRoot } from "../../lib/paths.mts";
import { nodeFs } from "./adapters/fs.mts";
import type { Verb } from "../core/argv.mts";
import {
    resolveScanPath,
    type ScanPath,
    type ScanPathOperations,
} from "../core/ctx.mts";
import type { Presentation } from "../core/report.mts";

export type { ScanPath } from "../core/ctx.mts";

export type StepMode = "fix" | "no-fix";

/** The adapter-backed operations for scan-path resolution. */
const scanPathOperations: ScanPathOperations = {
    resolve,
    relative,
    isAbsolute,
    sep,
    exists: (path: string) => nodeFs.existsSync({ path }),
    isDirectory: (path: string) => nodeFs.lstatSync({ path }).isDirectory(),
};

export interface RunContext {
    /** The parsed verb — comply, verify, scan or explain. */
    verb: Verb;
    /** The repo this invocation operates on (never the gate's own code). */
    repoRoot: string;
    /** Presentation mode honoured by the report phase. */
    presentation: Presentation;
    /** True when `--timings` was requested (stderr phase/step durations). */
    timings: boolean;
    /** `scan --files` only: resolved repo-relative paths the pass is narrowed to. */
    files?: readonly ScanPath[];
}

/**
 * Assemble a full run context, deriving the repo root from startDir and
 * resolving any `--files` paths against it.
 */
export async function createRunContext({
    verb,
    startDir,
    presentation,
    timings,
    files,
}: {
    verb: Verb;
    startDir: string;
    presentation: Presentation;
    timings: boolean;
    files?: readonly string[];
}): Promise<RunContext> {
    const repoRoot = await deriveRepoRoot({ startDir });
    return {
        verb,
        repoRoot,
        presentation,
        timings,
        ...(files === undefined
            ? {}
            : {
                  files: files.map((file) =>
                      resolveScanPath({
                          repoRoot,
                          startDir,
                          file,
                          ops: scanPathOperations,
                      }),
                  ),
              }),
    };
}
