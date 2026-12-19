// runtime/lib/managed-files.mts — decision #13: shared files into a repo.
//
// Installs a named set of opted-in files from a source directory (the
// standards/ dir) into the target repo. Every installed file is gate-owned and
// must match the image: an absent file is installed, an identical file is a
// no-op, and a *differing* file is overwritten by `comply` (a gate update
// propagates) and reported as drift by `verify` (read-only — it cannot repair).
//
// Absent files are installed, creating parent directories as needed. Only the
// listed files are copied, so standards/ stays the single source of truth and
// unrelated files never leak into a consumer repo.

import { dirname, join } from "node:path";

import { nodeFs } from "./adapters/fs.mts";
import { readContentsOrEmpty } from "./agents-block.mts";
import {
    classifyCheck,
    classifyInstall,
    type CheckedFile,
    type InstalledFile,
    type ManagedFile,
} from "../core/managed-files.mts";

export type {
    CheckStatus,
    CheckedFile,
    InstallStatus,
    InstalledFile,
    ManagedFile,
} from "../core/managed-files.mts";

/**
 * Install the named files from sourceDir into repoRoot. Absent files are
 * written (creating any missing parent directories), identical files are left
 * alone, and a differing file is overwritten and reported `updated` — the
 * caller only passes files the repo opted into. No status stops the pass —
 * every file is inspected — and the caller renders the outcome through the
 * report contract.
 */
export async function installManagedFiles({
    sourceDir,
    files,
    repoRoot,
}: {
    sourceDir: string;
    files: ManagedFile[];
    repoRoot: string;
}): Promise<InstalledFile[]> {
    return Promise.all(
        files.map(async ({ source, target }): Promise<InstalledFile> => {
            const desired = await nodeFs.readText({
                path: join(sourceDir, source),
            });
            const destination = join(repoRoot, target);
            const existing = await readContentsOrEmpty({
                filePath: destination,
            });
            const status = classifyInstall({ existing, desired });
            if (status === "unchanged") {
                return { name: target, status };
            }
            if (status === "installed") {
                await nodeFs.mkdir({
                    path: dirname(destination),
                    recursive: true,
                });
            }
            await nodeFs.writeText({ path: destination, text: desired });
            return { name: target, status };
        }),
    );
}

/**
 * Read-only counterpart of installManagedFiles: report each file as present
 * (identical), absent or drifted without writing a byte. Used by `verify` to
 * detect bootstrap drift before the check pass.
 */
export async function checkManagedFiles({
    sourceDir,
    files,
    repoRoot,
}: {
    sourceDir: string;
    files: ManagedFile[];
    repoRoot: string;
}): Promise<CheckedFile[]> {
    return Promise.all(
        files.map(async ({ source, target }): Promise<CheckedFile> => {
            const desired = await nodeFs.readText({
                path: join(sourceDir, source),
            });
            const existing = await readContentsOrEmpty({
                filePath: join(repoRoot, target),
            });
            return {
                name: target,
                status: classifyCheck({ existing, desired }),
            };
        }),
    );
}
