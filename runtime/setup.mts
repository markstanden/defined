#!/usr/bin/env node
// setup.mts — gate bootstrap (decisions #13–14).
//
// runSetup is the write path, invoked as the first phase of `comply`; it
// installs the artefacts `.defined.json` `seed` opts into from standards/ into
// the repo, seeds the AGENTS.md managed block when `agentsBlock` is named, and
// creates a pinned .defined.json when the repo has none. Idempotent: re-runs
// rewrite the block only and leave unchanged files alone. Every installed file
// is gate-owned: an absent file is installed and a differing file is brought
// back to the gate copy, so a gate update propagates. Nothing is installed
// unless `seed` names it. checkSetup is the read-only path used by `verify`;
// it reports the same opted-in artefacts without writing a byte.
//
// Pure module: no top-level main — comply.mts owns the entry point, so this
// file is never double-executed when imported.

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
    checkMarkedBlock,
    readMarkedBlock,
    writeMarkedBlock,
    type MarkedBlockStatus,
} from "./lib/agents-block.mts";
import {
    checkManagedFiles,
    installManagedFiles,
    type CheckedFile,
    type ManagedFile,
} from "./lib/managed-files.mts";
import { gateConfigPath, standardsDir } from "./lib/config-path.mts";
import { loadConfig, type DefinedConfig } from "./lib/config.mts";
import { SEED_TOKENS, type SeedToken } from "./lib/config-parse.mts";
import { hasConsumerEslintConfig } from "./lib/eslint-config.mts";
import { removeExample } from "./lib/eslint-example.mts";
import { configDrift, type DriftNotice } from "./lib/ownership-drift.mts";
import { trackedFiles } from "../lib/git.mts";
import { MANAGED_WORKFLOW_FILE } from "./lib/workflow-files.mts";
import { deriveRepoRoot } from "../lib/paths.mts";

/**
 * The `seed` tokens that install files, and where each lands. A token may own
 * several files: `eslintConfig` installs the config and every in-house rule
 * module it imports relatively, so all of them must travel together.
 */
const SEED_FILES: Record<Exclude<SeedToken, "agentsBlock">, ManagedFile[]> = {
    editorconfig: [{ source: ".editorconfig", target: ".editorconfig" }],
    gitattributes: [{ source: ".gitattributes", target: ".gitattributes" }],
    eslintConfig: [
        { source: "eslint.config.mjs", target: "eslint.config.mjs" },
        {
            source: "cognitive-complexity.mjs",
            target: "cognitive-complexity.mjs",
        },
        { source: "no-boolean-flag.mjs", target: "no-boolean-flag.mjs" },
        { source: "duplicate-shapes.mjs", target: "duplicate-shapes.mjs" },
        { source: "regex-density.mjs", target: "regex-density.mjs" },
        { source: "ast-walk.mjs", target: "ast-walk.mjs" },
    ],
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

/**
 * The opted-in files in token order. standards/ is the single source of truth
 * (decision #19): each file lives there and is installed from it — no copied
 * config/root/ that can drift. Token order keeps reports deterministic, never
 * the config's order.
 */
function optedInFiles(config: DefinedConfig): ManagedFile[] {
    const wanted = new Set(config.seed ?? []);
    return SEED_TOKENS.flatMap((token) =>
        token in SEED_FILES && wanted.has(token)
            ? SEED_FILES[token as Exclude<SeedToken, "agentsBlock">]
            : [],
    );
}

/** True when `.defined.json` seed names the token. */
function optedIn(config: DefinedConfig, token: SeedToken): boolean {
    return config.seed?.includes(token) ?? false;
}

/**
 * The gate-owned files the `eslintConfig` seed token installs that are absent
 * or differ from the gate copy — the working tree no longer carries the seeded
 * config and rule modules the consumer's ESLint would run.
 */
export function driftedEslintSeedFiles({
    files,
}: {
    files: readonly CheckedFile[];
}): string[] {
    const owned = new Set(SEED_FILES.eslintConfig.map((file) => file.target));
    return files
        .filter((file) => owned.has(file.name) && file.status !== "present")
        .map((file) => file.name);
}

const CONFIG_FILE = ".defined.json";

// tool-versions.env lives next to setup.mts — /opt/defined/runtime baked in
// the image, runtime/ on a host checkout. Same bytes either way, so the
// pinhash always matches what comply.sh and the publish workflow tag.
const TOOL_VERSIONS_PATH = join(
    dirname(fileURLToPath(import.meta.url)),
    "tool-versions.env",
);

/**
 * The immutable image tag for the image that actually ran: the 12-char hash
 * of tool-versions.env (pinhash), the same tag comply.sh builds locally and
 * the publish workflow pushes to ghcr.
 */
async function imagePin(): Promise<string> {
    const content = await readFile(TOOL_VERSIONS_PATH, "utf8");
    return createHash("sha256").update(content).digest("hex").slice(0, 12);
}

/**
 * Seed a pinned .defined.json when the repo has none — the omitted-version
 * default self-improves to an immutable pin on first `comply`. An existing
 * file (explicit pin, coverage config) is never touched.
 */
async function ensureConfigFile(repoRoot: string): Promise<void> {
    const configPath = join(repoRoot, CONFIG_FILE);
    if (existsSync(configPath)) {
        return;
    }
    await writeFile(
        configPath,
        `${JSON.stringify({ version: await imagePin() })}\n`,
    );
}

/**
 * Bootstrap a target repo (startDir's git root): install the artefacts
 * `.defined.json` `seed` names, upsert the AGENTS.md managed block when
 * `agentsBlock` is named, and seed a pinned .defined.json when absent. Prints
 * nothing itself; a file **restored** over a differing copy is named on
 * `notifyFn` (stderr by default) so an overwrite is never silent — an install
 * or an unchanged file stays quiet. `comply` renders output via the report
 * contract.
 */
export async function runSetup({
    startDir,
    notifyFn = (line) => process.stderr.write(`${line}\n`),
}: {
    startDir: string;
    /** Sink for the restored-file advisory (stderr by default). */
    notifyFn?: (line: string) => void;
}): Promise<void> {
    const repoRoot = await deriveRepoRoot({ startDir });
    const config = await loadConfig({ repoRoot });
    const tracked = await trackedFiles({ repoRoot });
    const installed = await installManagedFiles({
        sourceDir: standardsDir(),
        files: optedInFiles(config),
        repoRoot,
    });
    const restored = installed
        .filter((file) => file.status === "updated")
        .map((file) => file.name);
    if (restored.length > 0) {
        notifyFn(
            `defined: restored gate-owned ${restored.join(", ")} to the gate copy (review with git diff)`,
        );
    }
    // A repair may have deleted the repo's ESLint config since the ESLint step
    // wrote the house-example sidecar, leaving a stale file the git scope must
    // not keep (#62). Bootstrap is the second owner: prune it (and its
    // .git/info/exclude line) when the repo no longer has a config of its own.
    if (!hasConsumerEslintConfig({ files: tracked })) {
        await removeExample({ workingRoot: repoRoot });
    }
    await ensureConfigFile(repoRoot);

    if (optedIn(config, "agentsBlock")) {
        const block = await readMarkedBlock({
            templatePath: gateConfigPath({ name: "agents-block.md" }),
        });
        await writeMarkedBlock({
            filePath: join(repoRoot, "AGENTS.md"),
            block,
        });
    }
}

export interface SetupCheck {
    /** Every opted-in file's check outcome. */
    files: CheckedFile[];
    /** Drift state of the AGENTS.md block when `agentsBlock` is opted in. */
    agents?: MarkedBlockStatus;
    /** Advisory ownership drift: weakened config overrides. */
    drift: DriftNotice[];
}

/**
 * Read-only bootstrap state for `verify`: report every artefact `.defined.json`
 * `seed` names without writing a byte. An un-opted artefact is never read,
 * written or reported, so an empty bootstrap always passes. `comply` installs
 * and repairs these; `verify` must detect absence/drift/corruption and fail
 * loudly so local green always implies a fully bootstrapped checkout.
 */
export async function checkSetup({
    startDir,
}: {
    startDir: string;
}): Promise<SetupCheck> {
    const repoRoot = await deriveRepoRoot({ startDir });
    const config = await loadConfig({ repoRoot });
    const checked = await checkManagedFiles({
        sourceDir: standardsDir(),
        files: optedInFiles(config),
        repoRoot,
    });
    let agents: MarkedBlockStatus | undefined;
    if (optedIn(config, "agentsBlock")) {
        const block = await readMarkedBlock({
            templatePath: gateConfigPath({ name: "agents-block.md" }),
        });
        agents = await checkMarkedBlock({
            filePath: join(repoRoot, "AGENTS.md"),
            block,
        });
    }
    const drift = configDrift(config);
    return { files: checked, agents, drift };
}
