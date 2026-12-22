// runtime/core/reflect-render.mts — the reflection report document and guide.
//
// Pure: facts, the last run record, host facts and gate identity in; the
// Markdown report goes to stdout and the short filling guide to stderr. Every
// scripted field is filled from evidence; every judgement field stays a
// backticked placeholder (and a null in the JSON metadata block) the agent
// replaces, so the guide can carry the instructions without shipping them in
// the lake document. The prose stays for accountability; the metadata block is
// the canonical machine view.

import type { ResultVerb } from "./argv.mts";
import type { CircumventionCandidate } from "./circumvention-scan.mts";
import type {
    BoundaryFacts,
    CommitFact,
    DirtyState,
    PublishState,
} from "./reflect-facts.mts";
import type {
    CacheEntry,
    FormattersEntry,
    IdentityEntry,
    RunRecord,
    TimingEntry,
} from "./timing-grammar.mts";
import { FORMATTER_TIMING_PREFIX } from "./timings.mts";

/** The machine facts the Gate measurements host line reports. */
export interface HostFacts {
    /** Host machine name forwarded by the launcher, or `unknown`. */
    hostname: string;
    /** First CPU model the OS reports. */
    cpuModel: string;
    /** Logical CPU cores the OS reports. */
    logicalCores: number;
}

/** The gate identity the report names: launcher revision, image pin, runtime. */
export interface GateIdentityFacts {
    /** Launcher revision SHA, or null when unknown. */
    launcherRev: string | null;
    /** The `.defined.json` image pin, or null for the default image. */
    pin: string | null;
    /** True when the source-development shim ran the local checkout runtime. */
    localRuntime: boolean;
}

/** The gate-measurement evidence: a recorded run, or none. */
export type Measurements =
    | { kind: "no-record" }
    | {
          kind: "record";
          /** The verb whose record was found. */
          verb: ResultVerb;
          /** The parsed record. */
          record: RunRecord;
          /** True when the recorded identity SHA differs from HEAD. */
          stale: boolean;
      };

/** Everything the reflection document is rendered from. */
export interface ReflectReportInput {
    /** Effort name, e.g. `timings-identity`. */
    effort: string;
    /** Checkout directory name used as the boundary's repo slot. */
    repo: string;
    /** Git boundary facts. */
    facts: BoundaryFacts;
    /** Gate measurements from the last timed run record. */
    measurements: Measurements;
    /** Host machine facts. */
    host: HostFacts;
    /** Gate identity facts. */
    gate: GateIdentityFacts;
    /** Mechanical circumvention candidates from the effort diff. */
    circumventions: readonly CircumventionCandidate[];
}

const FILE_LIST_CAP = 5;
const CACHE_STEPS = ["node", "purity", "eslint"] as const;
const PASS_LABELS = new Set(["fix pass", "no-fix pass"]);

/** `1 file` / `2 files`: the counted noun with its singular branch. */
function countNoun({ count, noun }: { count: number; noun: string }): string {
    const plural = count === 1 ? noun : `${noun}s`;
    return `${count} ${plural}`;
}

/** Paths joined with a cap: five listed, then `+N more`. */
function summariseFiles({ files }: { files: readonly string[] }): string {
    const listed = files.slice(0, FILE_LIST_CAP);
    const extra = files.length - listed.length;
    const joined = listed.join(", ");
    return extra > 0 ? `${joined}, +${extra} more` : joined;
}

/** The counted files clause of one commit line. */
function commitFilesText({ files }: { files: readonly string[] }): string {
    if (files.length === 0) {
        return "0 files";
    }
    return `${countNoun({ count: files.length, noun: "file" })}: ${summariseFiles({ files })}`;
}

/** Wrap text in a Markdown code span that survives embedded backticks. */
function inlineCode({ text }: { text: string }): string {
    let longest = 0;
    for (const match of text.matchAll(/`+/gu)) {
        longest = Math.max(longest, match[0].length);
    }
    const fence = "`".repeat(longest + 1);
    const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
    return `${fence}${pad}${text}${pad}${fence}`;
}

/** One commit entry: sha, subject and counted files. */
function commitLine({ commit }: { commit: CommitFact }): string {
    return inlineCode({
        text: `${commit.sha} ${commit.subject} (${commitFilesText({ files: commit.files })})`,
    });
}

/** The Commits metadata line. */
function commitsLine({ commits }: { commits: readonly CommitFact[] }): string {
    if (commits.length === 0) {
        return "- **Commits:** `0` — none";
    }
    return `- **Commits:** \`${commits.length}\` — ${commits.map((commit) => commitLine({ commit })).join("; ")}`;
}

/** The branch slot of the boundary: the branch name or detached HEAD. */
function branchText({ branch }: { branch: string | null }): string {
    return branch ?? "HEAD (detached)";
}

/** The publish state: local only, unpushed count, or pushed. */
function statusText({ publish }: { publish: PublishState }): string {
    if (publish.upstream === null) {
        return "local only";
    }
    if (publish.ahead > 0) {
        return `local only (${publish.ahead} unpushed)`;
    }
    return "pushed";
}

/** The tree chip: clean, or dirty with the changed file names. */
function treeChip({ tree }: { tree: DirtyState }): string {
    if (!tree.dirty) {
        return "clean";
    }
    return `dirty (${countNoun({ count: tree.count, noun: "file" })}: ${summariseFiles({ files: tree.files })})`;
}

/** The Effort boundary line with its out-of-scope placeholder. */
function boundaryLine({
    repo,
    facts,
}: {
    repo: string;
    facts: BoundaryFacts;
}): string {
    const scope = `${countNoun({ count: facts.commits.length, noun: "commit" })}, ${countNoun({ count: facts.scopeFiles.length, noun: "file" })} in scope`;
    return `- **Effort boundary:** \`${repo} · branch ${branchText({ branch: facts.branch })} · base ${facts.base} · head ${facts.head}\`; \`${scope}\`; \`<explicitly out of scope>\``;
}

/** The Status and Tree metadata line. */
function statusTreeLine({ facts }: { facts: BoundaryFacts }): string {
    return `- **Status:** \`${statusText({ publish: facts.publish })}\` · **Tree:** \`${treeChip({ tree: facts.tree })}\``;
}

/** The launcher revision rendered to seven characters, or `unknown`. */
function launcherRevShort({ rev }: { rev: string | null }): string {
    return rev === null ? "unknown" : rev.slice(0, 7);
}

/** The gate pin as the launcher and image name it: `defined <rev>`. */
function gatePinText({ gate }: { gate: GateIdentityFacts }): string {
    return `defined ${launcherRevShort({ rev: gate.launcherRev })}`;
}

/** The Gate pin / image metadata line's value. */
function gateImageText({ gate }: { gate: GateIdentityFacts }): string {
    const target = gate.localRuntime
        ? "local source runtime (runtime/comply.sh)"
        : `ghcr.io/markstanden/defined:${gate.pin ?? "latest"}`;
    return `${gatePinText({ gate })} / ${target}`;
}

/** The host recorded in the run's identity line, or undefined when absent. */
function recordedHost({ record }: { record: RunRecord }): string | undefined {
    const identity = record.entries.find((entry) => entry.kind === "identity");
    return identity?.host;
}

/** The rendered host line shared by both measurement states. */
function hostLine({ host }: { host: HostFacts }): string {
    return `- **Host:** \`${host.hostname}\` · \`${host.cpuModel}\` · \`${host.logicalCores}\` logical cores`;
}

/**
 * The recorded identity SHA, or `unknown` when the record carries none.
 *
 * @param input The parsed run record.
 * @param input.record The record to read.
 * @returns The identity SHA, or `unknown`.
 */
export function recordedSha({ record }: { record: RunRecord }): string {
    const identity = record.entries.find((entry) => entry.kind === "identity");
    return identity?.sha ?? "unknown";
}

/** Timing entries of a record, in emission order. */
function timingEntries({ record }: { record: RunRecord }): TimingEntry[] {
    return record.entries.filter(
        (entry): entry is TimingEntry => entry.kind === "timing",
    );
}

/** One labelled timing as `<n>ms`, or `not measured` when absent. */
function timingValue({
    record,
    label,
}: {
    record: RunRecord;
    label: string;
}): string {
    const entry = timingEntries({ record }).find(
        (candidate) => candidate.label === label,
    );
    return entry === undefined ? "not measured" : `${entry.ms}ms`;
}

/** The recorded identity entry of a run record, when it has one. */
function recordedIdentity({
    record,
}: {
    record: RunRecord;
}): IdentityEntry | undefined {
    return record.entries.find(
        (entry): entry is IdentityEntry => entry.kind === "identity",
    );
}

/** The recorded dirty marker, or `not recorded` for an older/failed record. */
function dirtyText({ dirty }: { dirty: boolean | undefined }): string {
    if (dirty === undefined) {
        return "dirty: not recorded";
    }
    return dirty ? "dirty: yes" : "dirty: no";
}

/** The tested-SHA parenthetical: staleness, dirty marker, current tree. */
function testedShaDetail({
    stale,
    facts,
    dirty,
}: {
    stale: boolean;
    facts: BoundaryFacts;
    dirty: boolean | undefined;
}): string {
    const treeNow = facts.tree.dirty
        ? `dirty (${countNoun({ count: facts.tree.count, noun: "file" })})`
        : "clean";
    const marker = dirtyText({ dirty });
    if (stale) {
        return `stale — current HEAD is \`${facts.head}\`; ${marker}; tree now: ${treeNow}`;
    }
    return `${marker}; tree now: ${treeNow}`;
}

/** The Verdict cell: the recorded JSON line, or `not measured`. */
function verdictCell({ record }: { record: RunRecord }): string {
    return record.verdict === null ? "not measured" : `\`${record.verdict}\``;
}

/** The Timings line: total, fix pass and no-fix pass. */
function timingsLine({
    record,
    verb,
}: {
    record: RunRecord;
    verb: ResultVerb;
}): string {
    const total = timingValue({ record, label: `${verb} total` });
    const fixPass = timingValue({ record, label: "fix pass" });
    const noFixPass = timingValue({ record, label: "no-fix pass" });
    return `- **Timings:** total \`${total}\`; fix pass \`${fixPass}\`; no-fix pass \`${noFixPass}\``;
}

/** Whether a timing entry is a no-fix step (not a pass, fix step, total or formatter). */
function isNoFixStep({
    entry,
    verb,
}: {
    entry: TimingEntry;
    verb: ResultVerb;
}): boolean {
    const excluded =
        entry.label === `${verb} total` ||
        PASS_LABELS.has(entry.label) ||
        entry.label.startsWith("fix/") ||
        entry.label.startsWith(FORMATTER_TIMING_PREFIX);
    return !excluded;
}

/** One no-fix step with the internal `no-fix/` prefix stripped. */
function noFixStepText({ label, ms }: { label: string; ms: number }): string {
    const stripped = label.startsWith("no-fix/")
        ? label.slice("no-fix/".length)
        : label;
    return `\`${stripped} ${ms}ms\``;
}

/** The No-fix steps line from the record's timing entries. */
function noFixStepsLine({
    record,
    verb,
}: {
    record: RunRecord;
    verb: ResultVerb;
}): string {
    const steps = timingEntries({ record })
        .filter((entry) => isNoFixStep({ entry, verb }))
        .map((entry) => noFixStepText({ label: entry.label, ms: entry.ms }));
    return `- **No-fix steps:** ${steps.length === 0 ? "not measured" : steps.join(", ")}`;
}

/** The recorded formatters entry of a run record, when it has one. */
function recordedFormatters({
    record,
}: {
    record: RunRecord;
}): FormattersEntry | undefined {
    return record.entries.find(
        (entry): entry is FormattersEntry => entry.kind === "formatters",
    );
}

/** The Formatters line: resolved ids, or `not recorded` for an older record. */
function formattersLine({ record }: { record: RunRecord }): string {
    const entry = recordedFormatters({ record });
    if (entry === undefined) {
        return "- **Formatters:** not recorded";
    }
    return `- **Formatters:** node=${entry.node}; dotnet=${entry.dotnet}`;
}

/** Formatter timing entries in record order. */
function formatterTimingEntries({
    record,
}: {
    record: RunRecord;
}): TimingEntry[] {
    return timingEntries({ record }).filter((entry) =>
        entry.label.startsWith(FORMATTER_TIMING_PREFIX),
    );
}

/** One formatter timing with the internal `formatter/` prefix stripped. */
function formatterTimingText({
    label,
    ms,
}: {
    label: string;
    ms: number;
}): string {
    return `\`${label.slice(FORMATTER_TIMING_PREFIX.length)} ${ms}ms\``;
}

/** The Formatter timings line from the record's formatter timing entries. */
function formatterTimingsLine({ record }: { record: RunRecord }): string {
    const entries = formatterTimingEntries({ record });
    if (entries.length === 0) {
        return "- **Formatter timings:** not measured";
    }
    return `- **Formatter timings:** ${entries.map(formatterTimingText).join(", ")}`;
}

/** One cache counter as `step hit=<n> miss=<m>`, or `step not measured`. */
function cacheText({
    entries,
    step,
}: {
    entries: readonly CacheEntry[];
    step: string;
}): string {
    const entry = entries.find((candidate) => candidate.step === step);
    return entry === undefined
        ? `${step} not measured`
        : `${step} hit=${entry.hits} miss=${entry.misses}`;
}

/** The Cache counters line in the fixed node, purity, eslint order. */
function cacheCountersLine({ record }: { record: RunRecord }): string {
    const entries = record.entries.filter(
        (entry): entry is CacheEntry => entry.kind === "cache",
    );
    const parts = CACHE_STEPS.map(
        (step) => `\`${cacheText({ entries, step })}\``,
    );
    return `- **Cache counters:** ${parts.join("; ")}`;
}

/** The Gate measurements section lines for either record state. */
function measurementLines({
    measurements,
    facts,
    host,
    gate,
}: {
    measurements: Measurements;
    facts: BoundaryFacts;
    host: HostFacts;
    gate: GateIdentityFacts;
}): string[] {
    const pinLine = `- **Gate pin:** \`${gatePinText({ gate })}\``;
    if (measurements.kind === "no-record") {
        return [
            "- **Command:** not measured: no timed run record in the cache volume",
            "- **Tested SHA:** not measured",
            hostLine({ host }),
            pinLine,
            "- **Verdict:** not measured",
            "- **Timings:** not measured",
            "- **No-fix steps:** not measured",
            "- **Formatters:** not measured",
            "- **Formatter timings:** not measured",
            "- **Cache counters:** not measured",
        ];
    }
    const { verb, record, stale } = measurements;
    const sha = recordedSha({ record });
    const dirty = recordedIdentity({ record })?.dirty;
    const recorded = recordedHost({ record });
    const hostForRecord =
        recorded === undefined ? host : { ...host, hostname: recorded };
    return [
        `- **Command:** \`defined ${verb} --timings\``,
        `- **Tested SHA:** \`${sha}\` (${testedShaDetail({ stale, facts, dirty })})`,
        hostLine({ host: hostForRecord }),
        pinLine,
        `- **Verdict:** ${verdictCell({ record })}`,
        timingsLine({ record, verb }),
        noFixStepsLine({ record, verb }),
        formattersLine({ record }),
        formatterTimingsLine({ record }),
        cacheCountersLine({ record }),
    ];
}

/** The final-state Gate line: verdict on the recorded SHA, or not measured. */
function finalGateLine({
    measurements,
}: {
    measurements: Measurements;
}): string {
    if (measurements.kind === "no-record") {
        return "- **Gate:** not measured";
    }
    const { record } = measurements;
    if (record.verdict === null) {
        return "- **Gate:** not measured";
    }
    return `- **Gate:** \`${record.verdict}\` on \`${recordedSha({ record })}\``;
}

/** The final-state Tree line. */
function finalTreeLine({ facts }: { facts: BoundaryFacts }): string {
    return `- **Tree:** ${treeChip({ tree: facts.tree })} on \`${branchText({ branch: facts.branch })}\` at \`${facts.head}\`; ${statusText({ publish: facts.publish })}`;
}

/** The Facts section lines. */
function factsLines(input: ReflectReportInput): string[] {
    const { repo, facts, gate } = input;
    return [
        "## Facts",
        "",
        "### Effort metadata",
        "",
        boundaryLine({ repo, facts }),
        commitsLine({ commits: facts.commits }),
        statusTreeLine({ facts }),
        "- **Operator decisions:** `<YYYY-MM-DD, decision ids and short rationale; or None>`",
        `- **Gate pin / image:** \`${gateImageText({ gate })}\``,
        "",
        "### Change and evidence",
        "",
        "- **What changed and why:** `<mechanism, files, operator decisions; numerical values with units>`",
        '- **Tests and verification:** `<commands in backticks and exact results: pass/fail counts, property laws, mutation killed/total, changed-line coverage; state "not measured" where absent>`',
        "- **Staging / corpus evidence (if used):** `<command, baseline, before/after counts, exit status, elapsed; no estimates>`",
        "",
    ];
}

/** The Review and fixes section lines. */
function reviewLines(): string[] {
    return [
        "## Review and fixes",
        "",
        "### Round one",
        "",
        "- **Code review:** `<verdict; in-scope findings and fix commit shas, or pre-existing/out-of-scope findings>`",
        "- **Test review:** `<verdict; changed-test funnel result; coverage evidence line/branch/function and uncovered changed lines>`",
        "",
        "### Round two",
        "",
        "- **Priming list:** `<rules, holes and circumvention classes applied in round two>`",
        "- **Verdict:** `<findings and fix commit shas, or clean>`",
        "",
    ];
}

/** The Rules-read section lines. */
function rulesReadLines(): string[] {
    return [
        "## Rules read before the first test",
        "",
        "| Source            | Document / command      | What rule it supplied  |",
        "| ----------------- | ----------------------- | ---------------------- |",
        "| `<source class>`  | `<document or command>` | `<rule it supplied>`   |",
        "",
        "- **Gaps:** `<not evidenced / read late / none — name the document and what would have changed>`",
        "",
    ];
}

/** The location cell of a circumvention candidate: file, plus a line when known. */
function candidateLocation({
    candidate,
}: {
    candidate: CircumventionCandidate;
}): string {
    return candidate.line === 0
        ? candidate.file
        : `${candidate.file}:${candidate.line}`;
}

/** One candidate bullet for the Circumventions section. */
function candidateLine({
    candidate,
}: {
    candidate: CircumventionCandidate;
}): string {
    return `- ${inlineCode({ text: candidate.kind })} ${inlineCode({ text: candidateLocation({ candidate }) })} — ${inlineCode({ text: candidate.detail })}`;
}

/** The scripted scan summary sentence above the candidates. */
function circumventionScanLine({
    facts,
    count,
}: {
    facts: BoundaryFacts;
    count: number;
}): string {
    const found =
        count === 0
            ? "no mechanical candidates found"
            : `${countNoun({ count, noun: "mechanical candidate" })} to triage (the verdict is yours)`;
    return `Scanned added lines in \`${facts.base}...${facts.head}\`: ${found}. The diff cannot show retry-until-green or a check not run; confirm those in the thread.`;
}

/** The Circumventions section lines: scan summary, candidates, verdict placeholder. */
function circumventionsLines({
    facts,
    circumventions,
}: {
    facts: BoundaryFacts;
    circumventions: readonly CircumventionCandidate[];
}): string[] {
    const lines = [
        "## Circumventions",
        "",
        circumventionScanLine({ facts, count: circumventions.length }),
        "",
    ];
    if (circumventions.length > 0) {
        for (const candidate of circumventions) {
            lines.push(candidateLine({ candidate }));
        }
        lines.push("");
    }
    lines.push(
        "`<None found, with the checks performed — or each rule id, what was done, why it was tempting, and the honest alternative>`",
        "",
    );
    return lines;
}

/** The defined feedback section lines. */
function definedLines(): string[] {
    return [
        "## defined: useful or noise",
        "",
        "**Verdict:** `<useful | mixed | noise> — <one-line reason>`",
        "",
        "### What helped",
        "",
        "- `<rule id or command>` — `<what it caught/removed; exact evidence (command, file:line, diagnostic)>`",
        "",
        "### What cost",
        "",
        "- `<rule id or command>` — `<what happened; exact diagnostic/searchable wording in backticks; cycles or time lost; occurrence count>`",
        "",
        "### Feedback incidents",
        "",
        "`<None — reason, or the incident table from the stderr guide>`",
        "",
    ];
}

/** The Open questions section lines. */
function openQuestionsLines(): string[] {
    return [
        "## Open questions",
        "",
        "- `[NEEDS DECISION]` `<question>` — owner `<owner>`; blocks `<what it blocks>`; options `<options>`",
        "",
    ];
}

/** The Final state section lines. */
function finalStateLines(input: ReflectReportInput): string[] {
    const { facts, measurements } = input;
    return [
        "## Final state",
        "",
        finalGateLine({ measurements }),
        finalTreeLine({ facts }),
        "- **Extra checks:** `<mutation, Sonar, staging/corpus scan results; or not run + reason>`",
        "- **Lake / docs:** `<files added or changed>; <sync closing line>` — or `lake unsynced: <reason>`",
        "- **Limits:** `<what could not be measured or fixed; open questions carried forward>`",
    ];
}

/** One timing label's milliseconds, or null when the record has no entry. */
function timingNumber({
    record,
    label,
}: {
    record: RunRecord;
    label: string;
}): number | null {
    const entry = timingEntries({ record }).find(
        (candidate) => candidate.label === label,
    );
    return entry === undefined ? null : entry.ms;
}

/** The no-fix steps as a stripped-label millisecond map. */
function noFixStepsMetadata({
    record,
    verb,
}: {
    record: RunRecord;
    verb: ResultVerb;
}): Record<string, number> {
    const steps: Record<string, number> = {};
    for (const entry of timingEntries({ record })) {
        if (!isNoFixStep({ entry, verb })) {
            continue;
        }
        const label = entry.label.startsWith("no-fix/")
            ? entry.label.slice("no-fix/".length)
            : entry.label;
        steps[label] = entry.ms;
    }
    return steps;
}

/** Resolved formatter metadata for a record, null fields when unrecorded. */
function formattersMetadata({ record }: { record: RunRecord }): {
    node: string | null;
    dotnet: string | null;
} {
    const entry = recordedFormatters({ record });
    if (entry === undefined) {
        return { node: null, dotnet: null };
    }
    return { node: entry.node, dotnet: entry.dotnet };
}

/** Formatter timings as a stripped-label millisecond map. */
function formatterTimingsMetadata({
    record,
}: {
    record: RunRecord;
}): Record<string, number> {
    const timings: Record<string, number> = {};
    for (const entry of formatterTimingEntries({ record })) {
        timings[entry.label.slice(FORMATTER_TIMING_PREFIX.length)] = entry.ms;
    }
    return timings;
}

/** Cache counters in the fixed node, purity, eslint order, null when absent. */
function cacheMetadata({
    record,
}: {
    record: RunRecord;
}): Record<string, { hits: number; misses: number } | null> {
    const entries = record.entries.filter(
        (entry): entry is CacheEntry => entry.kind === "cache",
    );
    const cache: Record<string, { hits: number; misses: number } | null> = {};
    for (const step of CACHE_STEPS) {
        const entry = entries.find((candidate) => candidate.step === step);
        cache[step] =
            entry === undefined
                ? null
                : { hits: entry.hits, misses: entry.misses };
    }
    return cache;
}

/** Circumvention candidates counted by kind, in deterministic diff order. */
function circumventionCounts({
    circumventions,
}: {
    circumventions: readonly CircumventionCandidate[];
}): { total: number; by_kind: Record<string, number> } {
    const counts: Record<string, number> = {};
    for (const candidate of circumventions) {
        counts[candidate.kind] = (counts[candidate.kind] ?? 0) + 1;
    }
    return { total: circumventions.length, by_kind: counts };
}

/** The structured run half of the reflection metadata block, or null. */
function runMetadata({
    measurements,
}: {
    measurements: Measurements;
}): Record<string, unknown> | null {
    if (measurements.kind !== "record") {
        return null;
    }
    const { verb, record, stale } = measurements;
    return {
        verb,
        command: `defined ${verb} --timings`,
        tested_sha: recordedSha({ record }),
        tested_dirty: recordedIdentity({ record })?.dirty ?? null,
        stale,
        verdict: record.verdict,
        timings_ms: {
            total: timingNumber({ record, label: `${verb} total` }),
            fix_pass: timingNumber({ record, label: "fix pass" }),
            no_fix_pass: timingNumber({ record, label: "no-fix pass" }),
        },
        no_fix_steps_ms: noFixStepsMetadata({ record, verb }),
        formatters: formattersMetadata({ record }),
        formatter_timings_ms: formatterTimingsMetadata({ record }),
        cache: cacheMetadata({ record }),
    };
}

/** The structured scripted half of the reflection metadata block. */
function metadataFor(input: ReflectReportInput): Record<string, unknown> {
    const { effort, repo, facts, measurements, host, gate, circumventions } =
        input;
    const recorded =
        measurements.kind === "record"
            ? recordedHost({ record: measurements.record })
            : undefined;
    return {
        schema: 1,
        effort,
        repo,
        branch: facts.branch,
        base: facts.base,
        head: facts.head,
        publish: {
            state: statusText({ publish: facts.publish }),
            upstream: facts.publish.upstream,
            ahead: facts.publish.ahead,
        },
        tree: {
            dirty: facts.tree.dirty,
            count: facts.tree.count,
            files: [...facts.tree.files],
        },
        commits: facts.commits.length,
        files_in_scope: facts.scopeFiles.length,
        gate: {
            pin: gate.pin,
            launcher_rev:
                gate.launcherRev === null
                    ? null
                    : launcherRevShort({ rev: gate.launcherRev }),
            local_runtime: gate.localRuntime,
        },
        host: {
            hostname: recorded ?? host.hostname,
            cpu_model: host.cpuModel,
            logical_cores: host.logicalCores,
        },
        run: runMetadata({ measurements }),
        circumvention_candidates: circumventionCounts({ circumventions }),
        judgement: {
            outcome: null,
            reviews: { code: null, test: null, round_two: null },
            gate_usefulness: null,
            incidents: null,
            open_decisions: null,
            rules_read_gaps: null,
        },
    };
}

/** The longest run of backticks in a string, for choosing a safe code fence. */
function longestBacktickRun({ text }: { text: string }): number {
    let longest = 0;
    for (const match of text.matchAll(/`+/gu)) {
        longest = Math.max(longest, match[0].length);
    }
    return longest;
}

/** The Reflection metadata section lines: a fenced JSON block near the top. */
function metadataLines(input: ReflectReportInput): string[] {
    const json = JSON.stringify(metadataFor(input), null, 2);
    const fence = "`".repeat(
        Math.max(3, longestBacktickRun({ text: json }) + 1),
    );
    return [
        "## Reflection metadata",
        "",
        `${fence}json`,
        ...json.split("\n"),
        fence,
        "",
    ];
}

/**
 * Render the reflection report document: scripted facts filled in, judgement
 * fields left as backticked placeholders and nulls in the metadata block.
 *
 * @param input The effort name, boundary facts, measurements, host and gate.
 * @returns The complete Markdown document, newline-terminated.
 */
export function renderReflection(input: ReflectReportInput): string {
    const { effort } = input;
    const lines = [
        "---",
        "Area: defined",
        `Keywords: defined, reflection, ${effort}`,
        "Summary: <one-line outcome>",
        "---",
        "",
        `# Reflection: ${effort} — <one-line outcome>`,
        "",
        ...metadataLines(input),
        ...factsLines(input),
        "## Gate measurements",
        "",
        ...measurementLines(input),
        "",
        ...reviewLines(),
        ...rulesReadLines(),
        ...circumventionsLines({
            facts: input.facts,
            circumventions: input.circumventions,
        }),
        ...definedLines(),
        ...openQuestionsLines(),
        ...finalStateLines(input),
    ];
    return `${lines.join("\n")}\n`;
}

/** The stderr filling guide for the report's placeholders and metadata. */
export const REFLECT_GUIDE = [
    "# defined reflect — fill the JSON judgement fields and every backticked <placeholder>; leave scripted fields alone",
    '- Reflection metadata: the fenced JSON block is the canonical machine view; scripted keys are filled, replace every null under `judgement`: outcome (one-line string matching Summary/H1), reviews ({"code":"pass|findings","test":"pass|gaps|none","round_two":"clean|findings"}), gate_usefulness (`useful|mixed|noise`), incidents (array of {"key","rule","category","incidents","benefit","effort"} from the prose table, or `[]`), open_decisions (array of {"question","owner"}, or `[]`), rules_read_gaps (`none|not-evidenced|late`). Leave scripted keys untouched; metadata and prose must agree.',
    "- Summary/H1: one-line outcome of the effort (same as metadata outcome). Do not add a `Date` front-matter field (git derives it).",
    "- Effort boundary `<explicitly out of scope>`: what stayed out and why (or `none`).",
    "- Operator decisions: `YYYY-MM-DD, decision ids and short rationale; or None`.",
    "- What changed and why: mechanism, files, operator decisions, numbers with units.",
    "- Tests and verification: commands in backticks and exact results (pass/fail counts, property laws, mutation killed/total, changed-line coverage); `not measured` where absent.",
    "- Staging / corpus evidence: command, baseline, before/after counts, exit status, elapsed; `not measured` when unused.",
    "- Round one: code review verdict/findings/fix shas (pre-existing and out-of-scope separately); test review changed-test funnel and coverage line/branch/function.",
    "- Round two: priming list of rules, holes and circumvention classes; verdict.",
    "- Rules read: one row per item consulted before the first test-file edit. Source is exactly `doclake`, `global bundle`, `repo guidance` or `gate`. State `No test file written or edited` when true. Gaps: not evidenced, read late, or none.",
    "- Circumventions: the scripted scan lists mechanical candidates from the added lines; triage each one, then replace the placeholder with `None found, with the checks performed` or each rule id, what was done, why it was tempting, and the honest alternative. retry-until-green and a check not run are never visible to a diff, so confirm those in the thread.",
    "- defined verdict: `useful`/`mixed`/`noise` plus reason; what helped and what cost with rule ids, commands and exact evidence.",
    "- Feedback incidents: `None — reason` or replace the line with this table:",
    "  | Key | Rule | Category | Observation and exact evidence | Proposed change / wording | Expected saving | Incidents | Benefit | Effort |",
    "  | --- | --- | --- | --- | --- | --- | ---: | :---: | ---: |",
    "  Key: stable kebab-case (reuse keys from 2026-12-17_defined-gate-feedback-report.md where they match). Rule: exact emitted id or `none`. Category: `coverage`, `test-hygiene`, `purity`, `architecture`, `ratchet/migration`, `workflow`, `performance/cache`, `cli`, `docs/remedy` or `other`. Incidents: observed/total (e.g. `2/7 comply runs`). Benefit: A large/repeated cost removed or strong defect improvement, B saves a cycle or manual lookup, C wording polish or rare case, D low return. Effort: S under 2 h, M 2–5 h, L over 5 h.",
    "- Open questions: `[NEEDS DECISION]` question, owner, blocks, options; or `None`.",
    "- Final state: extra checks (mutation, Sonar, staging), lake files and sync closing line (or `lake unsynced: <reason>`), and limits on what could not be measured or fixed.",
    "- Run record and provenance: a record is visible only to the surface sharing its cache volume — run `defined reflect` with the launcher that ran the timed command so it reads the same cache volume; the source shim uses a separate cache volume. A missing record renders measurements as `not measured`; a stale record names both SHAs; the identity line records the tested SHA, host and `dirty=yes|no` at run time.",
].join("\n");

/**
 * Return the stderr filling guide for the reflection placeholders.
 *
 * @returns The guide text.
 */
export function renderReflectGuide(): string {
    return REFLECT_GUIDE;
}
