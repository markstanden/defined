// lib/ratchet-run.mts — open the base revision's config for a gate run.
//
// The CLI resolves the base revision once per run, registers its config on the
// config module (so every step's unchanged `loadConfig` returns the strictest
// merge), and disposes the session at the end. Resolution and extraction live
// in lib/base-tree.mts; this module is the run-scoped lifecycle around them.
//
// A missing base revision is an error, never a skip: a shallow checkout or an
// unset `DEFINED_BASE_REF` would otherwise silently disable the anti-weakening
// guard. First adoption (the base tracks no `.defined.json`) is the one
// legitimate absence, and it reports a notice so the baseline is visible.

import { trackedFiles } from "../../lib/git.mts";
import { run } from "../../lib/proc.mts";
import {
    BASE_REF_ENV,
    materialiseBaseTree,
    resolveBaseRef,
} from "./base-tree.mts";
import type { BaseTreeRunner } from "../core/base-tree-git.mts";
import { loadWorkingConfig, type DefinedConfig } from "./config.mts";
import { parseConfigText } from "../core/config-parse.mts";
import { ignoredRatchetConfig } from "../core/ratchet.mts";
import {
    applyBaseCommit,
    applyBaseConfig,
    applyBaseFiles,
    applyBaseTreeDir,
    resetBaseCommit,
    resetBaseConfig,
    resetBaseFiles,
    resetBaseTreeDir,
} from "../core/base-session.mts";
import type { DriftNotice } from "../core/ownership-drift.mts";

/** One open ratchet: the applied base config and its post-run cleanup. */
export interface RatchetSession {
    /** Notices for the run's result (first adoption names the baseline). */
    notices: DriftNotice[];
    /** Reset the effective config and remove the extracted base tree. */
    dispose(): Promise<void>;
}

/** The first-adoption notice: the working config is the baseline this run. */
function adoptionNotice(): DriftNotice {
    return {
        kind: "config",
        file: ".defined.json",
        message:
            "first adoption: no .defined.json at the base revision, so the working config is the baseline",
    };
}

/** Render capabilities for a notice, naming `none` for an empty list. */
function capabilityList(effects: readonly string[]): string {
    return effects.length === 0 ? "none" : effects.join(", ");
}

/** Notices for working settings the base-commit ratchet ignored. */
function ignoredConfigNotices({
    base,
    working,
    baseFiles,
    workingFiles,
}: {
    base: DefinedConfig;
    working: DefinedConfig;
    baseFiles: readonly string[];
    workingFiles: readonly string[];
}): DriftNotice[] {
    const ignored = ignoredRatchetConfig({
        base,
        working,
        baseFiles,
        workingFiles,
    });
    const notices: DriftNotice[] = [];
    const genericSections =
        ignored.allowEntries.length > 0
            ? ignored.sections.filter((section) => section !== "purity")
            : ignored.sections;
    if (genericSections.length > 0) {
        notices.push({
            kind: "config",
            file: ".defined.json",
            message: `working .defined.json entries ignored by the base-commit ratchet until pushed (${genericSections.join(", ")}) — commit and push them, or set ${BASE_REF_ENV}=HEAD to ratchet against HEAD`,
        });
    }
    for (const entry of ignored.allowEntries) {
        notices.push({
            kind: "config",
            file: ".defined.json",
            message: `working .defined.json purity.effects.allow for base-tracked path "${entry.path}" is ignored by the base-commit ratchet: the path keeps base capabilities (${capabilityList(entry.effective)}), not the working (${capabilityList(entry.working)}); a base-tracked path inside the base scope keeps base capabilities, while a new adapter file path or a path outside the base scope takes the new capability on the branch`,
        });
    }
    for (const check of ignored.removedNodeChecks) {
        notices.push({
            kind: "config",
            file: ".defined.json",
            message: `working .defined.json removed node check "${check}", ignored by the base-commit ratchet until pushed — commit and push the removal, or set ${BASE_REF_ENV}=HEAD to ratchet against HEAD`,
        });
    }
    return notices;
}

/** Parse the base copy, naming the revision when it is malformed. */
function parseBaseConfig(content: string): DefinedConfig {
    try {
        return parseConfigText({ content });
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // The schema's messages already name `.defined.json`; this error names
        // the revision instead, so the prefix moves rather than repeating.
        const detail = message.replace(/^\.defined\.json: /u, "");
        throw new Error(`base .defined.json: ${detail}`, { cause: error });
    }
}

/**
 * Resolve the base revision, materialise it and apply its config to the run.
 *
 * @param input The checkout and the ref source.
 * @param input.repoRoot The checkout to gate.
 * @param input.env The environment naming `DEFINED_BASE_REF` (the CLI passes
 *   the process environment; it stays the caller's effect, not this module's).
 * @param input.runner The git/tar runner; defaults to the real one.
 * @param input.trackedFilesFn The working inventory reader; defaults to git.
 * @returns The open session; the caller must `dispose` it.
 * @throws When no base revision resolves, or the base config is malformed.
 */
export async function openRatchet({
    repoRoot,
    env,
    runner = run,
    trackedFilesFn = trackedFiles,
}: {
    repoRoot: string;
    env: NodeJS.ProcessEnv;
    runner?: BaseTreeRunner;
    trackedFilesFn?: typeof trackedFiles;
}): Promise<RatchetSession> {
    const ref = await resolveBaseRef({ repoRoot, env, runner });
    if (ref === null) {
        throw new Error(
            "no base revision: set DEFINED_BASE_REF, or fetch origin/HEAD, so the gate can compare the base config",
        );
    }
    const tree = await materialiseBaseTree({ repoRoot, commit: ref, runner });
    try {
        const base =
            tree.configText === null
                ? undefined
                : parseBaseConfig(tree.configText);
        let notices: DriftNotice[];
        if (base === undefined) {
            notices = [adoptionNotice()];
        } else {
            let working: DefinedConfig | undefined;
            try {
                working = await loadWorkingConfig({ repoRoot });
            } catch {
                working = undefined;
            }
            notices =
                working === undefined
                    ? []
                    : ignoredConfigNotices({
                          base,
                          working,
                          baseFiles: tree.files,
                          workingFiles: await trackedFilesFn({ repoRoot }),
                      });
        }
        applyBaseCommit(tree.commit);
        applyBaseConfig(base);
        applyBaseFiles(tree.files);
        applyBaseTreeDir(tree.dir);
        return {
            notices,
            dispose: async () => {
                resetBaseCommit();
                resetBaseConfig();
                resetBaseFiles();
                resetBaseTreeDir();
                await tree.dispose();
            },
        };
    } catch (error) {
        await tree.dispose();
        throw error;
    }
}
