// lib/ctx.mts — run-context assembly for the gate.
//
// argv parsing is pure and lives in core/argv.mts; this module is the adapter
// that touches the filesystem: it derives the repo root and resolves a
// `scan --files` list against it. Never imports steps.

import { existsSync, lstatSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

import { deriveRepoRoot } from "../../lib/paths.mts";
import type { Verb } from "../core/argv.mts";
import type { Presentation } from "../core/report.mts";

export type StepMode = "fix" | "no-fix";

/** One resolved `scan --files` argument: a file or a directory to expand. */
export interface ScanPath {
    /** Repo-relative POSIX path; `"."` names the repository root. */
    path: string;
    /** True when the argument names a directory rather than a file. */
    directory: boolean;
}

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
 * Resolve one `--files` path to a repo-relative path. A path that does not
 * exist on disk, or resolves outside the repository, is a typo guard, not a
 * scan.
 */
function repoFile({
    repoRoot,
    startDir,
    file,
}: {
    repoRoot: string;
    startDir: string;
    file: string;
}): ScanPath {
    const absolute = resolve(startDir, file);
    if (!existsSync(absolute)) {
        throw new Error(`--files: no such file: ${file}`);
    }
    const relativePath = relative(repoRoot, absolute).split(sep).join("/");
    if (relativePath.startsWith("..") || isAbsolute(relativePath)) {
        throw new Error(`--files: no such file in the repository: ${file}`);
    }
    return {
        path: relativePath === "" ? "." : relativePath,
        directory: lstatSync(absolute).isDirectory(),
    };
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
                      repoFile({ repoRoot, startDir, file }),
                  ),
              }),
    };
}
