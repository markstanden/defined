// lib/explain.mts — read-only, offline guidance for `defined explain` (#74).
//
// Resolves a step id (the keys of the run plan), a rule id (the `rule` field
// a diagnostic carries), or a house guide to the doc that governs it, served
// straight from the *pinned* image (standards/ is baked and, in source
// checkouts, bind-mounted over the baked copy). No network, no repo mutation, no
// excerpting: the whole doc verbatim keeps this zero-drift.
//
// It also reports who owns the effective configuration — house or consumer —
// from .defined.json plus a filesystem probe, never inferred from command text.
// Unknown topics throw a concise error; the caller turns that into exit 2, so a
// successful explain is always a parseable JSON object on stdout.
//
// Docs are named relative to standards/ (resolved with standardsDir(), so the
// answer matches whichever revision is running); owner `detail` names a
// repo- or image-relative evidence path.

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { loadConfig } from "./config.mts";
import { standardsDir } from "./config-path.mts";
import { CONSUMER_ESLINT_CONFIGS } from "../core/eslint-config.mts";
import type { Owner, OwnerContext } from "./explain-topics.mts";
import { resolveTopic, unknownTopic } from "./explain-topics.mts";

export interface Explanation {
    /** The topic as (normally trimmed) the caller asked it. */
    topic: string;
    /** A run-plan step id, a rule id, or a house guide. */
    kind: "step" | "rule" | "guide";
    /** House or consumer governance of this topic. */
    owner: Owner;
    /** The governing standards doc path; null when none covers the topic. */
    doc: string | null;
    /** The doc's contents verbatim; null when the doc is absent. */
    guidance: string | null;
    /**
     * One-line at-a-glance pointer: the sole guidance for a topic with no
     * standards doc, shown alongside the doc otherwise.
     */
    notice?: string;
}

export interface ExplainDeps {
    /** Reads a standards doc as text; injectable so tests need no filesystem. */
    readFileFn?: (path: string, encoding: "utf8") => Promise<string>;
    /** Resolves the standards dir inside the running image or checkout. */
    standardsDirFn?: typeof standardsDir;
    /** Loads the consumer's .defined.json; injectable for tests. */
    loadConfigFn?: typeof loadConfig;
    /** Probes for a consumer-owned eslint config file at the repo root. */
    existsFn?: (path: string) => boolean;
}

async function buildOwnerContext({
    repoRoot,
    loadConfigFn,
    existsFn,
}: {
    repoRoot: string;
    loadConfigFn: typeof loadConfig;
    existsFn: (path: string) => boolean;
}): Promise<OwnerContext> {
    const config = await loadConfigFn({ repoRoot });
    const consumerEslintConfigName = CONSUMER_ESLINT_CONFIGS.find((name) =>
        existsFn(join(repoRoot, name)),
    );
    return { config, consumerEslintConfigName };
}

/**
 * Resolve `topic` against the pinned image and the consumer's config. Throws a
 * concise error for an unknown topic (the caller exits 2); every recognised
 * step or rule yields an Explanation, doc-bearing or notice-bearing.
 */
export async function explainTopic({
    topic,
    repoRoot,
    deps = {},
}: {
    topic: string;
    repoRoot: string;
    deps?: ExplainDeps;
}): Promise<Explanation> {
    const resolved = resolveTopic(topic);
    if (resolved === null) {
        throw unknownTopic(topic);
    }
    const {
        readFileFn = readFile,
        standardsDirFn = standardsDir,
        loadConfigFn = loadConfig,
        existsFn = existsSync,
    } = deps;
    const { entry } = resolved;
    const owner = entry.owner(
        await buildOwnerContext({ repoRoot, loadConfigFn, existsFn }),
    );
    let doc: string | null = null;
    let guidance: string | null = null;
    if (entry.docRel !== null) {
        doc = `standards/${entry.docRel}`;
        guidance = await readFileFn(
            join(standardsDirFn(), entry.docRel),
            "utf8",
        );
    }
    const explanation: Explanation = {
        topic: resolved.topic,
        kind: entry.kind,
        owner,
        doc,
        guidance,
    };
    if (entry.notice !== undefined) {
        explanation.notice = entry.notice;
    }
    return explanation;
}
