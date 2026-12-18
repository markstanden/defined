// core/explain-render.mts — the `explain` output contract.
//
// Pure: an Explanation in, the single compact JSON line out. Kept apart from
// lib/explain.mts, which resolves the topic against the pinned image (fs), so
// the render half has no adapter reach at all.

import type { Explanation } from "../lib/explain.mts";

/** Render an explanation as the single compact JSON line explain prints. */
export function renderExplanation(explanation: Explanation): string {
    return JSON.stringify(explanation);
}
