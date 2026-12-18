// runtime/lib/run-record.mts — the last timed run persisted on the cache volume.
//
// A result verb run with `--timings` leaves its `defined:` channel lines and
// its stdout verdict as `run-<verb>.log` in the gate's own cache directory, so
// `defined reflect` can report the measurements of the run that actually
// happened rather than asking a caller to fish them out of a terminal scroll.
// The record is a convenience: callers swallow a write failure so a run never
// fails over its bookkeeping.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { ResultVerb } from "./argv.mts";
import { runRecordFileName } from "./timing-grammar.mts";

/**
 * Write the verb's run record into `dir`, creating the directory when absent.
 * A previous record for the verb is replaced; the caller is responsible for
 * swallowing a failure so the gate run itself is unaffected.
 *
 * @param input The record destination, verb and text.
 * @param input.dir The cache directory (not the repo).
 * @param input.verb The result verb that produced the record.
 * @param input.text The record text: channel lines then the verdict line.
 */
export async function saveRunRecord({
    dir,
    verb,
    text,
}: {
    dir: string;
    verb: ResultVerb;
    text: string;
}): Promise<void> {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, runRecordFileName({ verb })), text, "utf8");
}

/**
 * Read the verb's run record from `dir`. A missing record is `null`; any
 * other read failure rejects, so an unreadable record is never mistaken for
 * an absent one.
 *
 * @param input The record location and verb.
 * @param input.dir The cache directory (not the repo).
 * @param input.verb The result verb whose record is wanted.
 * @returns The recorded text, or null when no record exists.
 */
export async function readRunRecord({
    dir,
    verb,
}: {
    dir: string;
    verb: ResultVerb;
}): Promise<string | null> {
    try {
        return await readFile(join(dir, runRecordFileName({ verb })), "utf8");
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
            return null;
        }
        throw err;
    }
}
