// runtime/core/run-record.mts — pure selection among timed run-record candidates.
//
// `lib/run-record.mts` owns the filesystem reads and stats; this module decides
// which recorded verb is newest so selection order and tie-breaking can be
// tested without a filesystem.

import type { ResultVerb } from "./argv.mts";

/** The newest stored run record among the candidate verbs. */
export interface LatestRunRecord {
    /** The verb whose record is newest. */
    verb: ResultVerb;
    /** The recorded text. */
    text: string;
}

/** One stat'd and read run-record candidate. */
export interface TimedRunRecord extends LatestRunRecord {
    /** The record file's modification time in milliseconds. */
    modifiedMs: number;
}

/**
 * Pick the record with the latest modification time, keeping the earliest
 * candidate in lookup order on a tie.
 *
 * @param input The candidates in lookup order.
 * @param input.records The stat'd and read records.
 * @returns The newest record's verb and text, or null when none exist.
 */
export function latestRunRecord({
    records,
}: {
    records: readonly TimedRunRecord[];
}): LatestRunRecord | null {
    let latest: TimedRunRecord | undefined;
    for (const record of records) {
        if (latest === undefined || record.modifiedMs > latest.modifiedMs) {
            latest = record;
        }
    }
    return latest === undefined
        ? null
        : { verb: latest.verb, text: latest.text };
}
