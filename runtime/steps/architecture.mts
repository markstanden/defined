// steps/architecture.mts — the default-on import-cycle check.
//
// Read-only and image-owned: no dependency on node-deps, no consumer config,
// no cache, and no `.defined.json` key. The content scope (`scope.include`) or
// a `scan --files` selection narrows the judged files; test files are exempt.
// One finding per cycle, at the import that closes it; a `Why use
// import-cycle here:` note silences the finding but the notice still counts it.
//
// Fix mode skips the step: there is nothing to repair, so comply's verification
// pass is the only judge.

import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
    findImportCycles,
    type ImportCycle,
    type SourceModule,
} from "../lib/import-graph.mts";
import { hasJsTsExtension, isTestFile } from "../lib/js-files.mts";
import {
    errored,
    failed,
    passed,
    skipped,
    type StepResult,
} from "../lib/step-result.mts";

/** The rule id a cycle is reported under. */
export const IMPORT_CYCLE_RULE = "defined/import-cycle";

/** One step run's context. */
export interface ArchitectureRunContext {
    /** Import cycles are read-only: the no-fix verification pass only. */
    mode: "fix" | "no-fix";
    /** Repo root the checkout was mounted at. */
    repoRoot: string;
}

/** One line from a caught value, never a raw stack. */
function errorMessage(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}

/** Read the judged modules, or the execution error that stops the step. */
function readModules({
    repoRoot,
    files,
}: {
    repoRoot: string;
    files: string[];
}): { modules: SourceModule[] } | { failure: StepResult } {
    const modules: SourceModule[] = [];
    for (const file of files) {
        try {
            modules.push({
                file,
                text: readFileSync(join(repoRoot, file), "utf8"),
            });
        } catch (err) {
            return {
                failure: errored({
                    message: `architecture: cannot read "${file}": ${errorMessage(err)}`,
                }),
            };
        }
    }
    return { modules };
}

/** One finding: the closing import and the cycle it closes. */
function cycleDiagnostic(cycle: ImportCycle): {
    kind: "finding";
    file: string;
    line: number;
    column: number;
    rule: string;
    message: string;
} {
    return {
        kind: "finding",
        file: cycle.file,
        line: cycle.line,
        column: 0,
        rule: IMPORT_CYCLE_RULE,
        message: `import cycle: ${cycle.path.join(" → ")} — move the shared piece down, or record "Why use import-cycle here:" above the import`,
    };
}

/**
 * Run the import-cycle check over the judged files.
 *
 * @param input The run context, the judged files and the whole inventory.
 * @param input.ctx Mode and repo root.
 * @param input.trackedFiles The judged content scope: `scope.include` narrowed,
 *   or a `scan --files` selection.
 * @param input.inventoryFiles Every tracked supported path, for resolution.
 *   Defaults to the judged files.
 * @returns Skip, pass or fail with one finding per cycle.
 */
export function runArchitectureStep({
    ctx,
    trackedFiles,
    inventoryFiles = trackedFiles,
}: {
    ctx: ArchitectureRunContext;
    trackedFiles: string[];
    inventoryFiles?: string[];
}): Promise<StepResult> {
    return Promise.resolve(
        architectureResult({ ctx, trackedFiles, inventoryFiles }),
    );
}

/** The synchronous body of one architecture run. */
function architectureResult({
    ctx,
    trackedFiles,
    inventoryFiles,
}: {
    ctx: ArchitectureRunContext;
    trackedFiles: string[];
    inventoryFiles: string[];
}): StepResult {
    if (ctx.mode === "fix") {
        return skipped({
            notice: "architecture: read-only; checked in the verification pass",
        });
    }
    const files = trackedFiles.filter(
        (file) => hasJsTsExtension({ file }) && !isTestFile({ file }),
    );
    if (files.length === 0) {
        return skipped({
            notice: "architecture: no JS/TS file in the selection",
        });
    }
    const inventory = inventoryFiles.filter((file) =>
        hasJsTsExtension({ file }),
    );
    const read = readModules({ repoRoot: ctx.repoRoot, files });
    if ("failure" in read) {
        return read.failure;
    }
    const cycles = findImportCycles({
        files: read.modules,
        inventory,
    });
    const reported = cycles.filter((cycle) => !cycle.noted);
    const noted = cycles.length - reported.length;
    const notedSuffix = noted === 0 ? "" : `, ${noted} noted`;
    if (reported.length === 0) {
        return passed({
            notice: `architecture: ${files.length} file(s) clean${
                noted === 0 ? "" : ` (${noted} noted cycle(s))`
            }`,
        });
    }
    return failed({
        notice: `architecture: ${reported.length} import cycle(s)${notedSuffix}`,
        errors: reported.map(cycleDiagnostic),
    });
}
