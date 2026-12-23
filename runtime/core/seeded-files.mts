// core/seeded-files.mts — pure seed-token → gate-owned managed-file map.
//
// The files `setup.mts` installs from standards/ and the paths a formatter must
// leave alone: every seeded target is gate-owned, kept at the image's copy, so
// a consumer formatter must never rewrite it (a changed copy is bootstrap
// drift, never a finding to repair).

import { SEED_TOKENS, type SeedToken } from "./config-parse.mts";
import { SEEDED_ESLINT_FILES } from "./eslint-config.mts";
import type { ManagedFile } from "./managed-files.mts";
import { MANAGED_WORKFLOW_FILE } from "./workflow-files.mts";

/** The whole-file target of the managed `agentsBlock` seed token. */
const AGENTS_BLOCK_TARGET = "AGENTS.md";

/**
 * The `seed` tokens that install files, and where each lands. A token may own
 * several files: `eslintConfig` installs the config and every in-house rule
 * module it imports relatively, so all of them must travel together.
 */
export const SEED_FILES: Record<Exclude<SeedToken, "agentsBlock">, ManagedFile[]> = {
    editorconfig: [{ source: ".editorconfig", target: ".editorconfig" }],
    gitattributes: [{ source: ".gitattributes", target: ".gitattributes" }],
    eslintConfig: SEEDED_ESLINT_FILES.map((target) => ({
        source: target,
        target,
    })),
    dotnetProps: [
        {
            source: "Directory.Build.props",
            target: "Directory.Build.props",
        },
    ],
    tsconfig: [{ source: "tsconfig.json", target: "tsconfig.json" }],
    workflow: [
        {
            source: "workflows/defined--verify.yml",
            target: MANAGED_WORKFLOW_FILE,
        },
    ],
};

/** Token order, so reports and formatter scopes stay deterministic. */
const FILE_TOKENS = [
    "editorconfig",
    "gitattributes",
    "eslintConfig",
    "dotnetProps",
    "tsconfig",
    "workflow",
] as const satisfies readonly Exclude<SeedToken, "agentsBlock">[];

/**
 * The opted-in files in token order. `standards/` is the single source of
 * truth (decision #19): each file lives there and is installed from it — no
 * copied config/root/ that can drift. Token order keeps reports deterministic,
 * never the config's order.
 */
export function optedInSeedFiles({ seed }: { seed?: readonly SeedToken[] }): ManagedFile[] {
    const wanted = new Set(seed ?? []);
    return FILE_TOKENS.flatMap((token) => (wanted.has(token) ? SEED_FILES[token] : []));
}

/** The repo-root paths of every opted-in gate-owned artefact, in token order. */
export function gateOwnedTargets({ seed }: { seed?: readonly SeedToken[] }): string[] {
    const wanted = new Set(seed ?? []);
    return SEED_TOKENS.flatMap((token) => {
        if (!wanted.has(token)) {
            return [];
        }
        if (token === "agentsBlock") {
            return [AGENTS_BLOCK_TARGET];
        }
        return SEED_FILES[token].map((file) => file.target);
    });
}
