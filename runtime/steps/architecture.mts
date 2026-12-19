// steps/architecture.mts — the default-on import-cycle and ranked-layer check.
//
// Read-only and image-owned: no dependency on node-deps, no cache, and no
// `.defined.json` key to opt in. The content scope (`scope.include`) or a
// `scan --files` selection narrows the judged files; test files are exempt.
// Cycles report one finding per cycle at the import that closes it. Ranked
// layers are the opt-in half: `purity.layers` names each rank's files, and an
// import from a lower rank into a higher one is a finding. A `Why use
// import-cycle here:` or `Why use layer-direction here:` note silences the
// finding but the notice still counts it.
//
// A `purity.pureModules` file must stay dependency-pure, so a runtime chain of
// relative imports that reaches a `purity.effects.allow` adapter is the same
// finding one helper deeper: it reports the whole chain under
// `defined/pure-module`. Only pure modules are judged; an orchestrator inside
// the frontier may call an adapter.
//
// Fix mode skips the step: there is nothing to repair, so comply's verification
// pass is the only judge.

import { join, posix } from "node:path";

import { boundaryTargets } from "../config/purity-rules.mjs";
import { loadConfig } from "../lib/config.mts";
import { nodeFs, type FileSystem } from "../lib/adapters/fs.mts";
import {
    findImportCycles,
    findLayerViolations,
    findPureModuleViolations,
    type ImportCycle,
    type ImportResolution,
    type LayerRanking,
    type LayerViolation,
    type PureModuleViolation,
    type SourceModule,
} from "../core/import-graph.mts";
import { hasJsTsExtension, isTestFile } from "../core/js-files.mts";
import { selectLayers, selectPureModules } from "../core/purity.mts";
import {
    errored,
    failed,
    passed,
    skipped,
    type StepResult,
} from "../core/step-result.mts";

/** The rule id a cycle is reported under. */
export const IMPORT_CYCLE_RULE = "defined/import-cycle";

/** The rule id an up-rank import is reported under. */
export const LAYER_DIRECTION_RULE = "defined/layer-direction";

/** The rule id a pure module's chain to an effect adapter is reported under. */
export const PURE_MODULE_RULE = "defined/pure-module";

/** Host resolution inputs handed to the pure import-graph helpers. */
const IMPORT_RESOLUTION: ImportResolution = {
    boundaryTargets,
    extname: (path) => posix.extname(path),
};

/** The resolved `.defined.json` policy the step's three checks share. */
interface ArchitecturePolicy {
    /** Each rank's resolved files, or undefined when no layers are declared. */
    layers: LayerRanking[] | undefined;
    /** The files `purity.pureModules` selects, over the whole inventory. */
    pureModules: string[];
    /** The files `purity.effects.allow` declares as adapters. */
    adapters: string[];
}

/** One step run's context. */
export interface ArchitectureRunContext {
    /** Import checks are read-only: the no-fix verification pass only. */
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
    fs,
}: {
    repoRoot: string;
    files: string[];
    fs: Pick<FileSystem, "readTextSync">;
}): { modules: SourceModule[] } | { failure: StepResult } {
    const modules: SourceModule[] = [];
    for (const file of files) {
        try {
            modules.push({
                file,
                text: fs.readTextSync({ path: join(repoRoot, file) }),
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

/** One finding: an import that points from a lower rank into a higher one. */
function layerDiagnostic(violation: LayerViolation): {
    kind: "finding";
    file: string;
    line: number;
    column: number;
    rule: string;
    message: string;
} {
    return {
        kind: "finding",
        file: violation.file,
        line: violation.line,
        column: 0,
        rule: LAYER_DIRECTION_RULE,
        message: `layer direction: "${violation.file}" (rank ${violation.fromRank}) imports "${violation.to}" (rank ${violation.toRank}) — move the dependency down, or record "Why use layer-direction here:" above the import`,
    };
}

/**
 * Resolve the declared architecture policy, or the execution error that stops
 * the step. Selectors resolve over the whole inventory, as the cycle step's
 * targets do: a narrowed selection decides what is judged, never what a policy
 * may name. The purity step still validates the content scope.
 */
async function resolvePolicy({
    repoRoot,
    inventoryFiles,
    fs,
}: {
    repoRoot: string;
    inventoryFiles: string[];
    fs: Pick<FileSystem, "readText">;
}): Promise<{ policy: ArchitecturePolicy } | { failure: StepResult }> {
    try {
        const config = await loadConfig({
            repoRoot,
            fs,
            workingFiles: inventoryFiles,
        });
        const purity = config.purity;
        if (purity === undefined) {
            return {
                policy: { layers: undefined, pureModules: [], adapters: [] },
            };
        }
        return {
            policy: {
                layers: selectLayers({
                    config: purity,
                    files: inventoryFiles,
                }),
                pureModules: selectPureModules({
                    config: purity,
                    files: inventoryFiles,
                }),
                adapters: Object.keys(purity.effects?.allow ?? {}),
            },
        };
    } catch (err) {
        return {
            failure: errored({ message: `architecture: ${errorMessage(err)}` }),
        };
    }
}

/**
 * Run the import-cycle and ranked-layer checks over the judged files.
 *
 * @param input The run context, the judged files and the whole inventory.
 * @param input.ctx Mode and repo root.
 * @param input.trackedFiles The judged content scope: `scope.include` narrowed,
 *   or a `scan --files` selection.
 * @param input.inventoryFiles Every tracked supported path, for resolution and
 *   for resolving `purity.layers`. Defaults to the judged files.
 * @param input.fs Filesystem port slice for module and config reads.
 * @returns Skip, pass or fail with one finding per cycle and per up-rank import.
 */
export async function runArchitectureStep({
    ctx,
    trackedFiles,
    inventoryFiles = trackedFiles,
    fs = nodeFs,
}: {
    ctx: ArchitectureRunContext;
    trackedFiles: string[];
    inventoryFiles?: string[];
    fs?: Pick<FileSystem, "readText" | "readTextSync">;
}): Promise<StepResult> {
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
    const read = readModules({ repoRoot: ctx.repoRoot, files, fs });
    if ("failure" in read) {
        return read.failure;
    }
    const resolved = await resolvePolicy({
        repoRoot: ctx.repoRoot,
        inventoryFiles,
        fs,
    });
    if ("failure" in resolved) {
        return resolved.failure;
    }
    return architectureResult({
        files: read.modules,
        inventoryFiles,
        policy: resolved.policy,
    });
}

/** The pass notice: clean files, noted cycles and the declared policy. */
function passNotice({
    fileCount,
    layers,
    pureModuleCount,
    notedCycles,
    notedViolations,
}: {
    fileCount: number;
    layers: LayerRanking[] | undefined;
    pureModuleCount: number;
    notedCycles: number;
    notedViolations: number;
}): string {
    const parts = [`${fileCount} file(s) clean`];
    if (notedCycles > 0) {
        parts.push(`${notedCycles} noted cycle(s)`);
    }
    if (layers !== undefined) {
        const ranked = `${layers.length} ranked layer(s) clean`;
        parts.push(
            notedViolations === 0
                ? ranked
                : `${ranked} (${notedViolations} noted layer violation(s))`,
        );
    }
    if (pureModuleCount > 0) {
        parts.push(`${pureModuleCount} pure module(s) clean`);
    }
    return `architecture: ${parts.join(", ")}`;
}

/** The failure notice: reported and noted findings by family. */
function failureNotice({
    reportedCycles,
    notedCycles,
    reportedViolations,
    notedViolations,
    chains,
}: {
    reportedCycles: number;
    notedCycles: number;
    reportedViolations: number;
    notedViolations: number;
    chains: number;
}): string {
    const parts: string[] = [];
    if (reportedCycles > 0) {
        parts.push(`${reportedCycles} import cycle(s)`);
    }
    if (notedCycles > 0) {
        parts.push(`${notedCycles} noted cycle(s)`);
    }
    if (reportedViolations > 0) {
        parts.push(`${reportedViolations} layer violation(s)`);
    }
    if (notedViolations > 0) {
        parts.push(`${notedViolations} noted layer violation(s)`);
    }
    if (chains > 0) {
        parts.push(`${chains} pure-module chain(s)`);
    }
    return `architecture: ${parts.join(", ")}`;
}

/** One finding: a pure module's runtime chain to a declared effect adapter. */
function pureModuleDiagnostic(violation: PureModuleViolation): {
    kind: "finding";
    file: string;
    line: number;
    column: number;
    rule: string;
    message: string;
} {
    return {
        kind: "finding",
        file: violation.file,
        line: violation.line,
        column: 0,
        rule: PURE_MODULE_RULE,
        message: `pure module: "${violation.file}" reaches the effect adapter "${violation.adapter}": ${violation.path.join(" → ")} — pass the effect in, or move the calculation out of purity.pureModules`,
    };
}

/** The verdict for one run over already-read modules and the resolved policy. */
function architectureResult({
    files,
    inventoryFiles,
    policy,
}: {
    files: SourceModule[];
    inventoryFiles: string[];
    policy: ArchitecturePolicy;
}): StepResult {
    const inventory = inventoryFiles.filter((file) =>
        hasJsTsExtension({ file }),
    );
    const cycles = findImportCycles({
        files,
        inventory,
        resolution: IMPORT_RESOLUTION,
    });
    const violations =
        policy.layers === undefined
            ? []
            : findLayerViolations({
                  files,
                  inventory,
                  layers: policy.layers,
                  resolution: IMPORT_RESOLUTION,
              });
    const chains =
        policy.pureModules.length === 0 || policy.adapters.length === 0
            ? []
            : findPureModuleViolations({
                  files,
                  inventory,
                  pureModules: policy.pureModules,
                  adapters: policy.adapters,
                  resolution: IMPORT_RESOLUTION,
              });
    const pure = new Set(policy.pureModules);
    const pureModuleCount = files.filter((module) =>
        pure.has(module.file),
    ).length;
    const reportedCycles = cycles.filter((cycle) => !cycle.noted);
    const reportedViolations = violations.filter(
        (violation) => !violation.noted,
    );
    const notedCycles = cycles.length - reportedCycles.length;
    const notedViolations = violations.length - reportedViolations.length;
    if (
        reportedCycles.length === 0 &&
        reportedViolations.length === 0 &&
        chains.length === 0
    ) {
        return passed({
            notice: passNotice({
                fileCount: files.length,
                layers: policy.layers,
                pureModuleCount,
                notedCycles,
                notedViolations,
            }),
        });
    }
    return failed({
        notice: failureNotice({
            reportedCycles: reportedCycles.length,
            notedCycles,
            reportedViolations: reportedViolations.length,
            notedViolations,
            chains: chains.length,
        }),
        errors: [
            ...reportedCycles.map(cycleDiagnostic),
            ...reportedViolations.map(layerDiagnostic),
            ...chains.map(pureModuleDiagnostic),
        ],
    });
}
