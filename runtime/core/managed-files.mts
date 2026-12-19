// core/managed-files.mts — pure status decisions for gate-owned shared files.
//
// The shell reads the source and target through the fs adapter and performs
// writes; an empty existing reading is the shell's `readContentsOrEmpty`
// missing-file value (a zero-byte file reads the same), so it classifies as
// installed (comply) or absent (verify).

/** What installing one managed file did. */
export type InstallStatus = "installed" | "unchanged" | "updated";

/** What checking one managed file found. */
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

/** One installed file outcome. */
export interface InstalledFile {
    /** Target path relative to the repo root (what the consumer sees). */
    name: string;
    /** What the installer did: installed, unchanged, or updated. */
    status: InstallStatus;
}

/** One checked file outcome. */
export interface CheckedFile {
    /** Target path relative to the repo root (what the consumer sees). */
    name: string;
    /** Read-only verdict: present, absent, or drift (differences from gate). */
    status: CheckStatus;
}

/**
 * Classify an install outcome from the existing and desired file text. An
 * empty existing reading is treated as absent (a missing or zero-byte file);
 * an identical non-empty file is unchanged; anything else is overwritten and
 * reported updated.
 *
 * @param input The existing target text and the desired source text.
 * @param input.existing Current target contents, or "" when absent or empty.
 * @param input.desired Source contents to install.
 * @returns The install status for the pair.
 */
export function classifyInstall({
    existing,
    desired,
}: {
    existing: string;
    desired: string;
}): InstallStatus {
    if (existing === "") {
        return "installed";
    }
    return existing === desired ? "unchanged" : "updated";
}

/**
 * Classify a verify outcome from the existing and desired file text. An empty
 * existing reading is treated as absent (a missing or zero-byte file); an
 * identical non-empty file is present; anything else is drift. Never writes.
 *
 * @param input The existing target text and the desired source text.
 * @param input.existing Current target contents, or "" when absent or empty.
 * @param input.desired Gate-owned contents to compare against.
 * @returns The check status for the pair.
 */
export function classifyCheck({
    existing,
    desired,
}: {
    existing: string;
    desired: string;
}): CheckStatus {
    if (existing === "") {
        return "absent";
    }
    return existing === desired ? "present" : "drift";
}
