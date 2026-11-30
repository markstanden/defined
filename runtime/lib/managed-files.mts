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

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { readContentsOrEmpty } from "./agents-block.mts";

export type InstallStatus = "installed" | "unchanged" | "updated";
export type CheckStatus = "present" | "absent" | "drift";

/**
 * A shared file: `source` relative to the standards dir, installed at
 * `target` relative to the repo root. The two differ where standards/ does not
 * mirror the repo layout — the gate workflow lives under standards/workflows/
 * but installs to .github/workflows/.
 */
export interface ManagedFile {
    /** Where the baked copy lives under standards/ (or a subpath prefix). */
    source: string;
    /** Where the copy installs in the consumer repo, relative to its root. */
    target: string;
}

export interface InstalledFile {
    /** Target path relative to the repo root (what the consumer sees). */
    name: string;
    /** What the installer did: installed, unchanged, or drifted (report). */
    status: InstallStatus;
}

export interface CheckedFile {
    /** Target path relative to the repo root (what the consumer sees). */
    name: string;
    /** Read-only verdict: present, missing, or drift (differences from gate). */
    status: CheckStatus;
}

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
            const desired = await readFile(join(sourceDir, source), "utf8");
            const destination = join(repoRoot, target);
            const existing = await readContentsOrEmpty({
                filePath: destination,
            });
            if (existing === "") {
                await mkdir(dirname(destination), { recursive: true });
                await writeFile(destination, desired);
                return { name: target, status: "installed" };
            }
            if (existing === desired) {
                return { name: target, status: "unchanged" };
            }
            await writeFile(destination, desired);
            return { name: target, status: "updated" };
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
            const desired = await readFile(join(sourceDir, source), "utf8");
            const existing = await readContentsOrEmpty({
                filePath: join(repoRoot, target),
            });
            if (existing === "") {
                return { name: target, status: "absent" };
            }
            if (existing === desired) {
                return { name: target, status: "present" };
            }
            return { name: target, status: "drift" };
        }),
    );
}
