// runtime/lib/run-record.mts — the last timed run persisted on the cache volume.
//
// A result verb run with `--timings` leaves its `defined:` channel lines and
// its stdout verdict as `run-<verb>.log` in the gate's own cache directory, so
// `defined reflect` can report the measurements of the run that actually
// happened rather than asking a caller to fish them out of a terminal scroll.
// The record is a convenience: callers swallow a write failure so a run never
// fails over its bookkeeping. Pure newest-record selection lives in
// `core/run-record.mts`; this module owns the filesystem reads and writes.

import { join } from "node:path";

import type { ResultVerb } from "../core/argv.mts";
import { isErrno } from "../core/errno.mts";
import {
    latestRunRecord,
    type LatestRunRecord,
    type TimedRunRecord,
} from "../core/run-record.mts";
import { runRecordFileName } from "../core/timing-grammar.mts";
import { nodeFs } from "./adapters/fs.mts";

export type { LatestRunRecord } from "../core/run-record.mts";

/**
 * Write the verb's run record into `dir`, creating the directory when absent.
 * A previous record for the verb is replaced atomically via a sibling temp
 * file so a concurrent reader never sees a half-written record; the caller is
 * responsible for swallowing a failure so the gate run itself is unaffected.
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
    await nodeFs.mkdir({ path: dir });
    const target = join(dir, runRecordFileName({ verb }));
    const temporary = `${target}.tmp`;
    await nodeFs.writeText({ path: temporary, text });
    try {
        await nodeFs.rename({ from: temporary, to: target });
    } catch (error) {
        await nodeFs.removeFile({ path: temporary });
        throw error;
    }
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
        return await nodeFs.readText({
            path: join(dir, runRecordFileName({ verb })),
        });
    } catch (err) {
        if (isErrno(err, "ENOENT")) {
            return null;
        }
        throw err;
    }
}

/**
 * Read the most recently modified run record among `verbs`. Missing records
 * are skipped; an unreadable one rejects so it is never mistaken for older.
 *
 * @param input The record directory and candidate verbs.
 * @param input.dir The cache directory (not the repo).
 * @param input.verbs The result verbs to consider.
 * @returns The newest record, or null when none exists.
 */
export async function readLatestRunRecord({
    dir,
    verbs,
}: {
    dir: string;
    verbs: readonly ResultVerb[];
}): Promise<LatestRunRecord | null> {
    const records: TimedRunRecord[] = [];
    for (const verb of verbs) {
        const path = join(dir, runRecordFileName({ verb }));
        let info;
        try {
            info = await nodeFs.stat({ path });
        } catch (err) {
            if (isErrno(err, "ENOENT")) {
                continue;
            }
            throw err;
        }
        records.push({
            verb,
            text: await nodeFs.readText({ path }),
            modifiedMs: info.mtimeMs,
        });
    }
    return latestRunRecord({ records });
}
