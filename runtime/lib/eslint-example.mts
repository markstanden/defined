// runtime/lib/eslint-example.mts — the house-example sidecar's lifecycle.
//
// The sidecar (`eslint.config.defined.mjs`) is a discoverability artefact the
// ESLint step writes beside a repo-owned config and removes when there is none.
// Bootstrap is the second owner: a repair may have *deleted* the repo's config
// since the sidecar was written, leaving a stale file the house scope must not
// keep (#62). Rather than reach into `.git/info/exclude` from two places, the
// path handling and the prune live here.
//
// Pure exclusion-line edits live in core/eslint-example.mts; this shell reads
// and writes through the fs adapter.

import { dirname, join } from "node:path";

import { ESLINT_EXAMPLE_NAME } from "../core/eslint-config.mts";
import { addExclusion, pruneExclusion } from "../core/eslint-example.mts";
import { nodeFs } from "./adapters/fs.mts";

/**
 * Add the sidecar to `.git/info/exclude`; false when git or the entry is
 * absent, true when a new line was written.
 */
export async function excludeExample({
    repoRoot,
}: {
    repoRoot: string;
}): Promise<boolean> {
    const excludePath = join(repoRoot, ".git", "info", "exclude");
    if (!nodeFs.existsSync({ path: dirname(excludePath) })) {
        return false;
    }
    const current = nodeFs.existsSync({ path: excludePath })
        ? await nodeFs.readText({ path: excludePath })
        : "";
    const change = addExclusion({ current });
    if (!change.changed) {
        return false;
    }
    await nodeFs.writeText({ path: excludePath, text: change.text });
    return true;
}

/** Drop the sidecar's exclusion line from `.git/info/exclude`, if present. */
export async function pruneExampleExclusion({
    repoRoot,
}: {
    repoRoot: string;
}): Promise<void> {
    const excludePath = join(repoRoot, ".git", "info", "exclude");
    if (!nodeFs.existsSync({ path: excludePath })) {
        return;
    }
    const current = await nodeFs.readText({ path: excludePath });
    const change = pruneExclusion({ current });
    if (change.changed) {
        await nodeFs.writeText({ path: excludePath, text: change.text });
    }
}

/**
 * Remove a now-redundant sidecar (and its exclusion) from a working root: the
 * repo has no config of its own for the example to sit beside. Idempotent — a
 * missing file is a no-op.
 */
export async function removeExample({
    workingRoot,
}: {
    workingRoot: string;
}): Promise<void> {
    const path = join(workingRoot, ESLINT_EXAMPLE_NAME);
    if (nodeFs.existsSync({ path })) {
        await nodeFs.removeFile({ path });
    }
    await pruneExampleExclusion({ repoRoot: workingRoot });
}

/** Write the house default to the sidecar path and notice the consumer. */
export async function writeExample({
    workingRoot,
    desired,
    notify,
}: {
    workingRoot: string;
    /** The house config's current bytes (the example's content). */
    desired: string;
    notify: (line: string) => void;
}): Promise<void> {
    const path = join(workingRoot, ESLINT_EXAMPLE_NAME);
    const current = nodeFs.existsSync({ path })
        ? await nodeFs.readText({ path })
        : "";
    if (current !== desired) {
        await nodeFs.writeText({ path, text: desired });
    }
    const excluded = await excludeExample({ repoRoot: workingRoot });
    notify(
        `defined: repo eslint config kept; wrote ${ESLINT_EXAMPLE_NAME} (house example)` +
            (excluded ? " and added it to .git/info/exclude" : ""),
    );
}
