// lib/test-review/rules.mts — the test-hygiene rule engine.
//
// Rules read masked source (lib/test-review/mask.mts) and report findings in
// the gate's diagnostic vocabulary: rule id, repo-relative file, 1-based line
// and an actionable message. A finding names the rule, never a verdict about
// the reviewer's judgement.
//
// Public surface:
//   reviewTestSources(sources) — every finding for the named sources
//   DEFECT_RULES — defects: a test that silently does not run, assert or fail;
//     no escape, on any surface
//   SUPPRESSIBLE_RULES — rules with a why-note escape; they fail every surface
//   INTENT_LEAD_RULES — the Bucket C intent leads the gate never emits
//
// One gate: `verify`, `comply` and `scan` report the same rule set. A caller
// chooses scope (which files), never rules.
//
// The focused-declaration pair is the first rule family. `focused-test` reads a
// focused modifier on a test call (`it.only`, `test.only`, `specify.only`);
// `focused-suite` reads a focused suite declaration (`describe.only`,
// `suite.only`, `fdescribe`, `fsuite`). Both are defects: the rest of the suite
// or file silently does not run.
//
// `skipped-test` reads the declaration layer: a declaration marked to skip is
// a defect unless a reason or ticket parks it. A ticket reference (`#123`,
// `PROJ-123`, a URL) in the declaration's own line, the contiguous comment
// block above it, or the C# attribute block parks the skip; a reason the
// framework records in its annotation (C# `Skip = "…"`) always does.
//
// `theory-without-data` reads the declaration layer: a C# `[Theory]` or
// `[DataTestMethod]` with no `InlineData`/`MemberData`/`ClassData`/`DataRow`/
// `DynamicData` runs zero cases and reports green, and so does a same-file
// `[MemberData]` member that returns an empty table, or a JavaScript `it.each`
// table that is an empty array literal. A named, computed, type-asserted
// (`[] as const`) or tagged-template table is not read, and neither is a
// `[MemberData]` member in another file.
//
// Suppressible rules: the determinism family reads ambient
// state and real I/O in a declaration's masked body — clock, sleep, random,
// environment, locale, network, filesystem, process spawn, debug output. The
// structure pair reads phase labels out of the body's comments (`Arrange`,
// `Act`, `Assert`, combined with a joiner): `missing-structure` when act and
// assert are not both labelled, `multi-statement-act` when the act region
// holds more than one depth-0 statement (a mutable call under `// Act & Assert`
// splits into `// Act` for the call and `// Assert` for its assertions). Labels
// are read from the raw body
// with strings blanked, never from the masked body, which has no comments.
// The assertion-shape quartet reads the masked body's blocks with
// bracket-matched spans: an assertion inside an `if` guard or block
// (`conditional-assertion`), a loop or `.forEach` callback
// (`assertion-in-loop`), an asserting `else` (`else-branch-assertion`), and a
// boolean assertion joining two conditions with `&&` or `||`
// (`compound-assertion`). An else-if chain fires both conditional and
// else-branch rules, as the scanner does.
//
// A suppressible rule is silenced by a why-note in the contiguous comment
// block above its declaration (`lib/test-review/suppression.mts` owns the
// grammar): `Why use <rule-id> here: <reason>`. A note naming an unknown or
// wrong-case id, a defect, or giving a vacuous reason is itself a finding
// (`suppression-note`) and suppresses nothing; a note naming an intent lead is
// accepted and inert. Notes are read on every surface, so a defect has no
// escape anywhere.
//
// `literal-tautology` reads each declaration's masked body: a comparison of a
// literal with itself, or an expression with itself, cannot fail for any input.
// `commented-out-assertion` reads the raw body lines: an assertion left in a
// comment never runs, so nothing is checked at that point. The oracle's rules
// for other stacks (PHPUnit, Python) land with those declaration layers.
//
// `unrouted-property-seed` reads a property test's seed, which
// freezes the run when it is a literal. It reports a numeric `seed:` literal in
// an `fc.assert` options object — an identifier or call is not a literal — a
// C# `Replay = "<literal>"` with no `$` interpolation, which freezes and never
// rotates, and a C# replay whose gamma is even, which FsCheck rejects by
// crashing the test host; that branch is highest-value and reported once, ahead
// of the frozen-replay wording. The C# replay usually sits in an attribute above
// its declaration, so a why-note goes above that line; a fast-check seed takes
// the ordinary note above its declaration. A finding outside any declaration's
// body (an attribute or a constructor replay) reads the note block above its own
// line, which is why the replay sites are covered at all. Interpolation is not
// judged when the gamma is a runtime expression, but a literal tail is. A
// `Replay = Pin` (or `SomeType.Pin`) is followed to a same-file `const
// string`/`static readonly string` literal; an identifier the file does not
// define is left alone.
//
// `property-canary-missing` reads the declarations: a class that
// holds `[Property]` laws but no
// `<Family>_WhenTheImplementationIsMutated_IsFalsified` fact or theory has laws
// nothing proved able to fail. The check is class-scoped because one canary guards a
// law family; a law that needs none — a generator-domain property — carries a
// why-note, because the gate can see the class's canary list but not whether
// the canary proves the law.
//
// `misplaced-property` reads the same declarations: a law in a
// class not named `<Subject>PropertyTests` belongs beside the examples, in its
// own law class. `unregistered-property-arbitrary` reports a law
// that registers no `Arbitrary` at the method or its class, a law that builds
// its generator in the body (`Prop.ForAll`), and an assembly-level `Properties`
// registration; a registered arbitrary is the whole point, because FsCheck's
// invented inputs are not the documented domain. The classic inline shape
// reports once, as the unregistered arbitrary, so one root cause is one
// finding.
//
// `property-clause-name` reads a shared clause: a `private static bool` member
// a `[Property]` law calls must be named `Is*`, `Has*` or `ComposesToIdentity*`,
// so a clause says what it proves rather than where it goes. A bool helper no
// law calls is a canary mutant, not a clause, and stays silent.
//
// `property-canary-clause-coverage` pairs the clause with the canary: every
// clause a `[Property]` law calls must be called from the class's mutation
// matrix, because a matrix that exercises half the law proves only that half
// can fail. A readable same-file `[MemberData]` member's `MutationCase` rows are
// the text read; otherwise the canary's attributes and body are. A `MemberType`,
// `ClassData`/`DynamicData` source, a member in another file, rows built
// indirectly or a single-case canary is not read, and a why-note above the
// clause records a clause the matrix deliberately leaves alone.
//
// `property-canary-control-row` reads the same readable rows: the matrix must
// hold at least one row whose literal `Expected` verdict is `true`, because a
// matrix of mutants alone proves a law can fail but never that the real
// implementation passes. A computed verdict leaves the matrix unread, and a
// why-note above the canary records a matrix that deliberately carries none.
//
// `temp-cleanup-after` reads a test body's direct temp creation (`mkdtemp`,
// `mkdtempSync`) against the file's after hooks: a temp root whose only
// cleanup sits in a file-level `after()`/`afterAll()` leaks until the suite
// ends when the test fails. A same-body cleanup (`try/finally`, `rm`) is
// prompt and silent, as is a `t.after` registration in the test or an
// `afterEach`. A suite-shared root carries a why-note. A direct call to a
// same-file top-level helper whose body creates a temp directory without
// cleaning it is traced one hop; an imported or nested helper, one whose
// return type holds an object-literal brace, or one that cleans up itself, is
// unread.
//
// `temp-cleanup-missing` is the sibling debt: the same creation with no prompt
// cleanup anywhere — no removal in the test body, no `t.after` inside the
// test, no `afterEach` that removes the root. The after-only shape above stays
// `temp-cleanup-after`; a file-level after hook that cleans therefore keeps
// this rule silent. The same why-note and single-hop helper trace apply, plus
// one scope ceiling: an imported helper or a same-file helper beyond the
// one-hop trace is unread and needs a why-note above the test, and an
// `afterEach` anywhere in the file is read as prompt, so a hook nested in
// another `describe` still silences the file.

//
// The tautology patterns cover the Jest/Vitest `expect` shapes and the
// xUnit/NUnit `Assert` shapes (`Assert.Equal(3, 3)`, `Assert.True(true)`); the
// first pattern to claim a position wins, so a literal compared with itself
// reports once, as a literal. A comment-led line is read from the raw body, so
// a fixture string whose own line begins with a comment marker reads as a
// comment — the scanner shares that shape.
//
// `no-assertions` counts the assertion shapes of the declaration's framework in
// the masked body. For JavaScript: the assertion verb directly
// (`expect(`/`assert(`/`should(`), the verb with an uppercase suffix
// (`assertOk(`, an assertion helper by name), and the dotted statics
// (`assert.equal(`, `should.match(`). For .NET: `Assert.*`, `StringAssert.*`,
// `CollectionAssert.*`, FluentAssertions `Should()`/`.Should.Be…`, Moq
// `Verify(`, a helper named with the verb (`AssertInvariants(`), Playwright's
// `Expect(`, and Shouldly's generic forms (`ShouldThrow<…>`). FsCheck's
// throwing checks count too — `Check.QuickThrowOnFailure(`, or `Check.One(` /
// `Check.Method(` with a `*ThrowOnFailure` config — because only those throw
// when the law fails; `Config.Quick` just prints. A `[Property]` method
// returning `Property` is exempt: FsCheck.Xunit evaluates the law and throws on
// a falsified case. The oracle misses the last three and so reports five false
// positives across the C# corpus. A
// helper that merely delegates (`check(...)`) does not count, so a body of
// helpers reports. A skipped declaration is left to `skipped-test`: a parked
// skip may legitimately carry no assertion until its ticket lands, and
// reporting both would double the defect.
//
// `unawaited-async-assertion` reads a block body's statements: a `.rejects`
// assertion (or the C# `ThrowsAsync`/`ThrowAsync` shape, which the C# layer
// will reach) that is neither awaited nor returned never executes. An
// expression-arrow body returns implicitly, so it is exempt. The await is read
// from the same statement, so an earlier awaited call does not excuse it.
//
// Deliberate ceiling (ponytail): that read is lexical and statement-scoped. A
// `.rejects` promise stored and awaited on a later line reports, as does one
// inside a nested arrow body; the scanner shares both shapes. Upgrade to a
// parser if either ever turns up for real.
//
// `swallowed-exception` reads `catch` blocks: one that neither asserts nor
// rethrows cannot tell a wrong exception from the expected one. A flag set in
// the catch and referenced by a later assertion in the same test is the
// documented exception — a lexical read of flow, not a parser's. A promise
// `.catch(...)` callback is not a catch block and is ignored.
//
// The OpenCollection rules read request and environment files rather than test
// declarations (lib/test-review/opencollection.mts): `no-tests` is a request
// declaring neither a runtime assertion nor a tests script with code;
// `hardcoded-host` is a literal scheme and host in the request url;
// `plaintext-credential` is a literal credential inside `http.auth`, its value
// always withheld; `unlabelled-secret-var` is a credential-named environment
// variable holding a literal value and not marked `secret: true`. They are
// bounded to collection hygiene — never a repo-wide secrets sweep.
//
// Deliberate ceiling (ponytail): the marker regex reads contiguous call text,
// so `it` split from `.only` across lines reads as unfocused — the scanner's
// declaration head has the same shape. The marker also matches wherever the
// call text appears in masked code, not only at a declaration head.

import {
    isEmptyTheoryData,
    memberDataBody,
    precedingAttributes,
    scanTestDeclarations,
} from "./declarations.mts";
import { escapeRegex, identifierPattern } from "../../core/regex-escape.mts";
import type { TestDeclaration, TestFramework } from "./declarations.mts";
import { createLineIndex, type LineIndex } from "./line-index.mts";
import { maskTestSource } from "./mask.mts";
import {
    commentBlockAboveIndex,
    isVacuous,
    readNote,
    resolveRule,
} from "./suppression.mts";
import {
    isEnvironmentPath,
    readCollectionRequest,
    readEnvironmentVariables,
} from "./opencollection.mts";

/** The defect ids: a test that silently does not run, assert or fail. No escape. */
export const DEFECT_RULES = [
    "focused-test",
    "focused-suite",
    "theory-without-data",
    "skipped-test",
    "literal-tautology",
    "commented-out-assertion",
    "no-assertions",
    "unawaited-async-assertion",
    "swallowed-exception",
    "no-tests",
    "hardcoded-host",
    "plaintext-credential",
    "unlabelled-secret-var",
    "suppression-note",
] as const;

/** The rule ids a why-note can suppress; they fail every surface. */
export const SUPPRESSIBLE_RULES = [
    "missing-structure",
    "multi-statement-act",
    "compound-assertion",
    "conditional-assertion",
    "assertion-in-loop",
    "else-branch-assertion",
    "ambient-clock",
    "sleep",
    "randomness",
    "ambient-environment",
    "ambient-locale",
    "real-network",
    "real-filesystem",
    "process-spawn",
    "debug-output",
    "unrouted-property-seed",
    "property-canary-missing",
    "property-canary-shape",
    "property-canary-clause-coverage",
    "property-canary-control-row",
    "property-clause-name",
    "misplaced-property",
    "unregistered-property-arbitrary",
    "unnamed-property-generator",
    "filtered-property-generator",
    "property-one-law",
    "property-docblock",
    "property-sampling-missing",
    "property-trigger-unmet",
    "test-discovery-parity",
    "dotnet-test-discovery-parity",
    "temp-cleanup-after",
    "temp-cleanup-missing",
] as const;

/** The Bucket C intent lead ids the engine never emits; a note naming one is inert. */
export const INTENT_LEAD_RULES = [
    "identical-body-shape",
    "single-row-parameterised",
    "literal-expectation",
    "computed-expectation",
    "computed-title",
    "single-line-summary",
    "status-only-tests",
    "legacy-bru-present",
    "data-table-unpinned",
    "duplicate-body-across-roots",
] as const;

/** One defect rule id. */
export type DefectRule = (typeof DEFECT_RULES)[number];

/** One suppressible rule id. */
export type SuppressibleRule = (typeof SUPPRESSIBLE_RULES)[number];

/** One Bucket C intent lead id. */
export type IntentLeadRule = (typeof INTENT_LEAD_RULES)[number];

/** Any rule id the engine knows. */
export type TestHygieneRule = DefectRule | SuppressibleRule | IntentLeadRule;

/** One source file the rule engine reads. */
export interface TestReviewSource {
    /** Repo-relative path reported on every finding. */
    readonly path: string;
    /** Full UTF-8 contents. */
    readonly content: string;
}

/** One test-hygiene finding, shaped for a step diagnostic. */
export interface TestHygieneFinding {
    /** The rule that fired. */
    readonly rule: TestHygieneRule;
    /** Repo-relative path of the source. */
    readonly file: string;
    /** 1-based line of the declaration. */
    readonly line: number;
    /** What was found and why it is a defect. */
    readonly message: string;
}

/** One declaration with the suppressible rules its why-notes silence. */
interface ReviewedDeclaration {
    readonly declaration: TestDeclaration;
    readonly suppressed: ReadonlySet<string>;
}

/** Per-source line tables, built once per source object and reused by every rule. */
const SOURCE_LINE_INDEX = new WeakMap<TestReviewSource, LineIndex>();

/** The source's line index, created on first use and shared for the pass. */
function linesOf(source: TestReviewSource): LineIndex {
    const cached = SOURCE_LINE_INDEX.get(source);
    if (cached !== undefined) {
        return cached;
    }
    const created = createLineIndex({ content: source.content });
    SOURCE_LINE_INDEX.set(source, created);
    return created;
}

/** Rule class membership as exact-case sets, so a wrong-case id is not a rule. */
const DEFECT_IDS: ReadonlySet<string> = new Set(DEFECT_RULES);
const SUPPRESSIBLE_IDS: ReadonlySet<string> = new Set(SUPPRESSIBLE_RULES);
const INTENT_LEAD_IDS: ReadonlySet<string> = new Set(INTENT_LEAD_RULES);

/** One suppression-note fault at the note's line. */
function noteFault({
    file,
    line,
    message,
}: {
    file: string;
    line: number;
    message: string;
}): TestHygieneFinding {
    return { rule: "suppression-note", file, line, message };
}

/** What a suppression note's rule id earns it. */
type NoteKind = "defect" | "unknown" | "vacuous" | "suppress" | "inert";

/** The fault text for a note kind, absent when the note suppresses or is inert. */
const NOTE_FAULTS: Partial<Record<NoteKind, (rule: string) => string>> = {
    defect: (rule) =>
        `suppression note for "${rule}" tries to suppress a defect: defects have no escape`,
    unknown: (rule) =>
        `suppression note names unknown rule id "${rule}": the note suppresses nothing`,
    vacuous: (rule) =>
        `suppression note for "${rule}" gives no reason: state how the construct is controlled or why the rule does not apply`,
};

/** Classify one note: a defect, an unknown id, a vacuous reason, or a rule. */
function classifyNote({
    rule,
    reason,
}: {
    rule: string;
    reason: string;
}): NoteKind {
    if (DEFECT_IDS.has(rule)) {
        return "defect";
    }
    if (!SUPPRESSIBLE_IDS.has(rule) && !INTENT_LEAD_IDS.has(rule)) {
        return "unknown";
    }
    if (isVacuous(reason)) {
        return "vacuous";
    }
    return SUPPRESSIBLE_IDS.has(rule) ? "suppress" : "inert";
}

/**
 * The notes above one declaration, split into the rules they suppress and the
 * faults they carry. A note naming a defect, an unknown id or a vacuous reason
 * suppresses nothing and reports at its own line; a note naming a suppressible
 * rule suppresses that rule for this declaration; a note naming an intent lead
 * is accepted and inert.
 */
function readSuppressions({
    source,
    line,
}: {
    source: TestReviewSource;
    line: number;
}): { suppressed: ReadonlySet<string>; faults: TestHygieneFinding[] } {
    const suppressed = new Set<string>();
    const faults: TestHygieneFinding[] = [];
    for (const entry of commentBlockAboveIndex({
        lines: linesOf(source),
        line,
    })) {
        const note = readNote(entry.text);
        if (note === null) {
            continue;
        }
        const rule = resolveRule(note.rule);
        const kind = classifyNote({ rule, reason: note.reason });
        const fault = NOTE_FAULTS[kind]?.(note.rule);
        if (fault !== undefined) {
            faults.push(
                noteFault({
                    file: source.path,
                    line: entry.line,
                    message: fault,
                }),
            );
        }
        if (kind === "suppress") {
            suppressed.add(rule);
        }
    }
    return { suppressed, faults };
}

/**
 * The line the comment block above a declaration must touch for a why-note or
 * a parked-skip ticket. A wrapped attribute block is skipped whole, because
 * `commentBlockAbove` stops at its continuation line; a one-line attribute
 * block keeps the declaration line, so a note between the attribute and the
 * signature still reads.
 */
function commentAnchor(declaration: TestDeclaration): number {
    const wrapped = (declaration.attributes ?? "").includes("\n");
    return wrapped && declaration.attributeLine !== undefined
        ? declaration.attributeLine
        : declaration.line;
}

/** A focused test call: every other test in the suite is skipped. */
const FOCUSED_TEST = /\b(it|test|specify)\.only\b/g;

/** A focused suite declaration: every other suite in the file is skipped. */
const FOCUSED_SUITE =
    /(?:describe|suite)\.only\s*\(|\bf(?:describe|suite)\s*\(/g;

/** Every match of one rule in one masked source, in source order. */
function matchFindings({
    source,
    masked,
    rule,
    pattern,
    message,
}: {
    source: TestReviewSource;
    masked: string;
    rule: TestHygieneRule;
    pattern: RegExp;
    message: (evidence: string) => string;
}): TestHygieneFinding[] {
    return [...masked.matchAll(pattern)].map((match) => ({
        rule,
        file: source.path,
        line: linesOf(source).lineAt(match.index!),
        message: message(match[0].trim()),
    }));
}

/**
 * A ticket reference that parks a skip beside a declaration.
 *
 * ponytail: a word-token match, so an encoding name like `UTF-8` in a comment
 * also parks a skip — a false negative in a heuristic, accepted.
 */
const TICKET = /(?:#\d+\b|\b[A-Z][A-Z0-9]+-\d+\b|https?:\/\/\S+)/;

/**
 * Whether a skip is parked: its own line or the contiguous comment block
 * immediately above it carries a ticket reference.
 */
function parkedSkip({
    source,
    line,
}: {
    source: TestReviewSource;
    line: number;
}): boolean {
    const lines = linesOf(source);
    const own = lines.line(line);
    const block = commentBlockAboveIndex({ lines, line }).map(
        (entry) => entry.text,
    );
    return TICKET.test([own, ...block].join("\n"));
}

/** Findings for skipped declarations that carry no reason or ticket. */
function skippedFindings({
    source,
    declarations,
}: {
    source: TestReviewSource;
    declarations: readonly TestDeclaration[];
}): TestHygieneFinding[] {
    return declarations.flatMap((declaration): TestHygieneFinding[] => {
        if (
            !declaration.skipped ||
            (declaration.skipReason ?? "").trim() !== "" ||
            parkedSkip({
                source,
                line: commentAnchor(declaration),
            })
        ) {
            return [];
        }
        return [
            {
                rule: "skipped-test",
                file: source.path,
                line: declaration.line,
                message: `skipped test declaration "${declaration.skipMarker ?? "skipped"}": its assertions never run and no reason or ticket is recorded`,
            },
        ];
    });
}

/**
 * Ambient state and real I/O visible in a declaration's masked body. Each
 * pattern is the scanner's, ported verbatim so parity is measurable; the
 * consequence is the doctrine's wording, not a verdict. An optional `confirm`
 * is tested against the raw body from the match offset: masking blanks a
 * literal to whitespace, so the masked text alone cannot tell `new Date()`
 * from `new Date("2026-12-08")`.
 */
const DETERMINISM_RULES: ReadonlyArray<{
    readonly rule: SuppressibleRule;
    readonly pattern: RegExp;
    readonly subject: string;
    readonly consequence: string;
    readonly confirm?: RegExp;
}> = [
    {
        rule: "ambient-clock",
        pattern: /\bDateTime(?:Offset)?\.(?:Now|UtcNow|Today)\b/g,
        subject: "ambient clock read",
        consequence: "the result depends on when the test ran",
    },
    {
        rule: "ambient-clock",
        pattern: /\bInstant\.now\s*\(|\bLocalDate(?:Time)?\.now\s*\(/g,
        subject: "ambient clock read",
        consequence: "the result depends on when the test ran",
    },
    {
        rule: "ambient-clock",
        pattern: /\bDate\.now\s*\(|\bperformance\.now\s*\(/g,
        subject: "ambient clock read",
        consequence: "the result depends on when the test ran",
    },
    {
        rule: "ambient-clock",
        pattern: /\bnew Date\s*\(/g,
        confirm: /^new Date\s*\(\s*\)/u,
        subject: "ambient clock read",
        consequence: "the result depends on when the test ran",
    },
    {
        rule: "ambient-clock",
        pattern: /\b(?:time\.Now|time\.time|datetime\.(?:now|utcnow))\s*\(/g,
        subject: "ambient clock read",
        consequence: "the result depends on when the test ran",
    },
    {
        rule: "sleep",
        pattern: /\b(?:Thread\.Sleep|Task\.Delay|time\.Sleep|sleep)\s*\(/g,
        subject: "sleep or delay",
        consequence: "the test races the clock instead of controlling it",
    },
    {
        rule: "randomness",
        pattern: /\b(?:Math\.random|Random\(|rand\.|mt_rand\(|rand\()/g,
        subject: "random value",
        consequence: "the input is not reproducible",
    },
    {
        rule: "randomness",
        pattern: /\bGuid\.NewGuid\b|\bUUID\.randomUUID\s*\(/g,
        subject: "random identifier",
        consequence: "the input is not reproducible",
    },
    {
        rule: "ambient-environment",
        pattern:
            /\b(?:Environment\.(?:GetEnvironmentVariable|CurrentDirectory|MachineName)|process\.env|os\.environ|os\.Getenv|getenv\()/g,
        subject: "ambient environment read",
        consequence: "the result depends on the host",
    },
    {
        rule: "ambient-locale",
        pattern:
            /\b(?:CultureInfo\.(?:CurrentCulture|CurrentUICulture)|Locale\.getDefault)\b/g,
        subject: "ambient locale read",
        consequence: "the result depends on the machine's locale",
    },
    {
        rule: "real-network",
        pattern:
            /\b(?:HttpClient|axios|requests\.|http\.Get|net\.Dial)\b|\bfetch\s*\(/g,
        subject: "real network client",
        consequence: "the test needs a reachable peer",
    },
    {
        rule: "real-filesystem",
        pattern:
            /\b(?:File|Directory)\.\w+\s*\(|\bPath\.GetTemp(?:Path|FileName)\b|\bfs\.\w+\s*\(|\btempfile\.\w+\s*\(/g,
        subject: "real filesystem access",
        consequence: "the test needs a writable host",
    },
    {
        rule: "process-spawn",
        pattern:
            /\bProcess\.Start\b|\b(?:execFile|execSync|spawn|spawnSync|fork)\s*\(|\bsubprocess\.\w+/g,
        subject: "child process spawn",
        consequence: "the test needs the host's binaries",
    },
    {
        rule: "debug-output",
        pattern:
            /\bConsole\.(?:Write|WriteLine|Error)\b|\bDebug\.Write(?:Line)?\b|\bconsole\.(?:log|debug|warn)\b/g,
        subject: "debug output",
        consequence: "console output left in a test",
    },
];

/** Determinism leads in one source's declarations, in body order. */
function determinismFindings({
    source,
    entries,
}: {
    source: TestReviewSource;
    entries: readonly ReviewedDeclaration[];
}): TestHygieneFinding[] {
    return entries.flatMap(
        ({ declaration, suppressed }): TestHygieneFinding[] => {
            const body = declaration.maskedBody;
            if (body === null) {
                return [];
            }
            const raw = declaration.body ?? body;
            return DETERMINISM_RULES.flatMap((rule): TestHygieneFinding[] =>
                suppressed.has(rule.rule)
                    ? []
                    : [...body.matchAll(rule.pattern)]
                          .filter(
                              (match) =>
                                  rule.confirm === undefined ||
                                  rule.confirm.test(raw.slice(match.index!)),
                          )
                          .map((match) => {
                              const index = match.index!;
                              return {
                                  rule: rule.rule,
                                  file: source.path,
                                  line: lineInBody({
                                      body,
                                      bodyLine: declaration.bodyLine,
                                      index,
                                  }),
                                  message: `${rule.subject} in test "${declaration.name}": "${collapse(raw.slice(index, index + match[0].length))}" — ${rule.consequence} (or record "Why use ${rule.rule} here: <reason>" above the test)`,
                              };
                          }),
            );
        },
    );
}

/** A fast-check property assertion, whose options can pin a seed. */
const FAST_CHECK_ASSERT = /\bfc\.assert\s*\(/gu;

/** A literal seed inside a fast-check options object. */
const FAST_CHECK_SEED = /\bseed\s*:\s*\d[\d_]*/gu;

/** A C# Replay assignment; its raw value decides literal versus interpolated. */
const REPLAY_ASSIGNMENT = /\bReplay\s*=/gu;

/** One property seed the rule reports. */
interface PropertySeedMatch {
    /** Offset of the seed, replay value or assignment in the masked source. */
    readonly index: number;
    readonly kind: "seed" | "missing" | "frozen-replay" | "even-gamma";
    /** The matched text as written. */
    readonly evidence: string;
    /** The even gamma, when the match is a gamma fault. */
    readonly gamma?: string;
}

/** Bracket characters that nest inside a call's argument list. */
const OPENERS = new Set(["(", "[", "{"]);
const CLOSERS = new Set([")", "]", "}"]);

/**
 * The comma-separated argument slices of a call body, with their offsets.
 * Bracket depth keeps a nested call's commas inside one slice.
 */
function argumentSlices(
    text: string,
): Array<{ readonly start: number; readonly text: string }> {
    const slices: Array<{ start: number; text: string }> = [];
    let depth = 0;
    let start = 0;
    for (let index = 0; index < text.length; index++) {
        const character = text[index]!;
        if (OPENERS.has(character)) {
            depth++;
        } else if (CLOSERS.has(character)) {
            depth = Math.max(0, depth - 1);
        } else if (character === "," && depth === 0) {
            slices.push({ start, text: text.slice(start, index) });
            start = index + 1;
        }
    }
    slices.push({ start, text: text.slice(start) });
    return slices;
}

/**
 * Literal seeds on `fc.assert` options arguments. Only an object-literal
 * argument is read, so a `seed:` key elsewhere in the property never fires.
 */
function fastCheckSeedMatches({
    masked,
    raw,
}: {
    masked: string;
    raw: string;
}): PropertySeedMatch[] {
    return [...masked.matchAll(FAST_CHECK_ASSERT)].flatMap((call) => {
        const open = call.index! + call[0].length - 1;
        const close = matchingClose(masked, open);
        const args = masked.slice(open + 1, close);
        return argumentSlices(args).flatMap((argument) => {
            if (!argument.text.trim().startsWith("{")) {
                return [];
            }
            return [...argument.text.matchAll(FAST_CHECK_SEED)].map((seed) => {
                const index = open + 1 + argument.start + seed.index!;
                return {
                    index,
                    kind: "seed" as const,
                    evidence: raw.slice(index, index + seed[0].length),
                };
            });
        });
    });
}

/**
 * An `fc.assert` whose options argument is readable and carries no `seed` key.
 * A missing options argument is a missing seed. A non-literal options value, a
 * spread or a computed key is unread, so the rule stays silent rather than
 * guess; a quoted or shorthand `seed` key is read from the raw slice because
 * the mask blanks string keys.
 */
function fastCheckMissingSeedMatches({
    masked,
    raw,
}: {
    masked: string;
    raw: string;
}): PropertySeedMatch[] {
    return [...masked.matchAll(FAST_CHECK_ASSERT)].flatMap((call) => {
        const index = call.index!;
        const open = index + call[0].length - 1;
        const close = matchingClose(masked, open);
        const slices = argumentSlices(masked.slice(open + 1, close));
        const used = slices.filter(({ text }) => text.trim() !== "");
        const evidence = raw.slice(index, index + call[0].length);
        const options = used[1];
        if (options === undefined) {
            return [{ index, kind: "missing" as const, evidence }];
        }
        const text = options.text.trim();
        if (!text.startsWith("{")) {
            return [];
        }
        if (/\.\.\.|\[/u.test(text)) {
            return [];
        }
        const start = open + 1 + options.start;
        const rawOptions = raw.slice(start, start + options.text.length);
        if (/\bseed\b/u.test(text) || /\bseed\b/u.test(rawOptions)) {
            return [];
        }
        return [{ index, kind: "missing" as const, evidence }];
    });
}

/** One raw C# Replay value: interpolation and text, or `null` when not literal. */
interface ReplayValue {
    readonly interpolated: boolean;
    readonly value: string;
}

/** Index of the first non-whitespace character at or after `from`. */
function skipSpaces({ raw, from }: { raw: string; from: number }): number {
    let index = from;
    while (index < raw.length && /\s/u.test(raw[index]!)) {
        index++;
    }
    return index;
}

/** The quote after any `$`/`@` prefixes, and whether `$` appeared. */
function replayQuote({
    raw,
    from,
}: {
    raw: string;
    from: number;
}): { readonly interpolated: boolean; readonly quote: number } | null {
    let index = skipSpaces({ raw, from });
    let interpolated = false;
    while (raw[index] === "$" || raw[index] === "@") {
        interpolated = interpolated || raw[index] === "$";
        index++;
    }
    return raw[index] === '"' ? { interpolated, quote: index } : null;
}

/** Index of the closing quote of the literal opened at `quote`, or `-1`. */
function closingQuote({ raw, quote }: { raw: string; quote: number }): number {
    let index = quote + 1;
    while (index < raw.length && raw[index] !== '"' && raw[index] !== "\n") {
        index += raw[index] === "\\" ? 2 : 1;
    }
    return raw[index] === '"' ? index : -1;
}

/** Read the quoted value assigned at `from`, looking past `$`/`@` prefixes. */
function replayValue({
    raw,
    from,
}: {
    raw: string;
    from: number;
}): ReplayValue | null {
    const opening = replayQuote({ raw, from });
    if (opening === null) {
        return null;
    }
    const close = closingQuote({ raw, quote: opening.quote });
    if (close === -1) {
        return null;
    }
    return {
        interpolated: opening.interpolated,
        value: raw.slice(opening.quote + 1, close),
    };
}

/** The numeric gamma after the last comma, when the replay carries one. */
function replayGamma(value: string): string | null {
    const comma = value.lastIndexOf(",");
    if (comma === -1) {
        return null;
    }
    const gamma = value.slice(comma + 1).trim();
    return /^\d+$/u.test(gamma) ? gamma : null;
}

/** A C# replay seed constant: `const string` or `static readonly string`. */
const REPLAY_CONSTANT =
    /\b(?:const|static\s+readonly)\s+string\s+([A-Za-z_]\w*)\s*=/gu;

/** An identifier chain naming a same-file constant. */
const REPLAY_IDENTIFIER = /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*/u;

/** What may follow a resolved identifier in its expression. */
const EXPRESSION_END = /^[;,)\]}]*$/u;

/**
 * Same-file replay constants by name. A `const string`/`static readonly string`
 * counts only when its initialiser is a literal tuple (never an interpolated
 * string, which a `const` cannot be). A name declared twice with different
 * values is ambiguous and resolves to nothing.
 */
function replayConstants({
    masked,
    raw,
}: {
    masked: string;
    raw: string;
}): Map<string, ReplayValue | null> {
    const constants = new Map<string, ReplayValue | null>();
    for (const match of masked.matchAll(REPLAY_CONSTANT)) {
        const name = match[1]!;
        const value = replayValue({
            raw,
            from: match.index! + match[0].length,
        });
        const literal = value !== null && !value.interpolated ? value : null;
        if (!constants.has(name)) {
            constants.set(name, literal);
            continue;
        }
        if (constants.get(name)?.value !== literal?.value) {
            constants.set(name, null);
        }
    }
    return constants;
}

/**
 * Resolve a `Replay = Pin` or `Replay = SomeType.Pin` identifier against the
 * same-file constants, or `null` when the file does not define it or the
 * expression continues past a bare name (a call, member access, indexer).
 *
 * ponytail: the final chain segment is matched by name, so `SomeType.Pin` is
 * not scoped to its type. Cross-file and imported symbols are never resolved;
 * the gate reads one file at a time. Upgrade to a symbol table if a same-name
 * collision ever turns up.
 */
function replayIdentifier({
    raw,
    from,
    constants,
}: {
    raw: string;
    from: number;
    constants: ReadonlyMap<string, ReplayValue | null>;
}): ReplayValue | null {
    const start = skipSpaces({ raw, from });
    const chain = REPLAY_IDENTIFIER.exec(raw.slice(start))?.[0];
    if (chain === undefined) {
        return null;
    }
    const end = skipSpaces({ raw, from: start + chain.length });
    if (!EXPRESSION_END.test(raw[end] ?? "")) {
        return null;
    }
    const name = chain.slice(chain.lastIndexOf(".") + 1);
    return constants.get(name) ?? null;
}

/** The finding shape for one replay value, or `[]` when it cannot be judged. */
function replayValueMatches({
    index,
    replay,
}: {
    index: number;
    replay: ReplayValue;
}): PropertySeedMatch[] {
    const gamma = replayGamma(replay.value);
    if (gamma !== null && /[02468]$/u.test(gamma)) {
        return [
            {
                index,
                kind: "even-gamma" as const,
                evidence: replay.value,
                gamma,
            },
        ];
    }
    if (replay.interpolated) {
        return [];
    }
    return [
        {
            index,
            kind: "frozen-replay" as const,
            evidence: replay.value,
        },
    ];
}

/**
 * C# Replay values that freeze the run: a literal replay that never rotates,
 * and an even gamma, which FsCheck rejects by crashing the test host. The gamma
 * branch is read first, so an even literal reports once. An interpolated replay
 * is judged only when its gamma is a literal tail. An identifier is followed to
 * a same-file literal constant, or left alone.
 */
function replayMatches({
    masked,
    raw,
}: {
    masked: string;
    raw: string;
}): PropertySeedMatch[] {
    const constants = replayConstants({ masked, raw });
    return [...masked.matchAll(REPLAY_ASSIGNMENT)].flatMap((match) => {
        const index = match.index!;
        const from = index + match[0].length;
        const replay =
            replayValue({ raw, from }) ??
            replayIdentifier({ raw, from, constants });
        return replay === null ? [] : replayValueMatches({ index, replay });
    });
}

/** Whether a declaration's body covers a 1-based line. */
function bodyCovers(declaration: TestDeclaration, line: number): boolean {
    return (
        declaration.body !== null &&
        line >= declaration.bodyLine &&
        line < declaration.bodyLine + declaration.body.split("\n").length
    );
}

/** One message for a property-seed match, in the gate's vocabulary. */
function propertySeedMessage(
    match: PropertySeedMatch,
    testName: string | null,
): string {
    if (match.kind === "seed") {
        const test = testName === null ? "" : ` in test "${testName}"`;
        return `literal fast-check seed "${match.evidence}"${test}: a pinned seed freezes the run; replay the printed seed locally and promote the counterexample`;
    }
    if (match.kind === "missing") {
        const test = testName === null ? "" : ` in test "${testName}"`;
        return `fast-check assert has no seed option${test}: route it through the property seed channel with { seed: PROPERTY_SEED }`;
    }
    if (match.kind === "even-gamma") {
        return `FsCheck replay "${match.evidence}" has an even gamma (${match.gamma}): FsCheck requires an odd gamma and crashes the test host`;
    }
    return `frozen FsCheck replay "${match.evidence}": a pinned replay never rotates; record the failing seed in the per-class ledger instead`;
}

/**
 * Property seeds that freeze the run. The seed lives in a test body for
 * fast-check but in an attribute above the declaration for FsCheck, so a finding
 * is suppressed by a note above its declaration or above the finding's own
 * line. Review tier only.
 */
function propertySeedFindings({
    source,
    masked,
    entries,
}: {
    source: TestReviewSource;
    masked: string;
    entries: readonly ReviewedDeclaration[];
}): TestHygieneFinding[] {
    const rule: SuppressibleRule = "unrouted-property-seed";
    const raw = source.content;
    const matches = [
        ...(source.path.endsWith(".cs")
            ? []
            : [
                  ...fastCheckSeedMatches({ masked, raw }),
                  ...fastCheckMissingSeedMatches({ masked, raw }),
              ]),
        ...(source.path.endsWith(".cs") ? replayMatches({ masked, raw }) : []),
    ];
    return matches.flatMap((match): TestHygieneFinding[] => {
        const line = linesOf(source).lineAt(match.index);
        const owner = entries.find(({ declaration }) =>
            bodyCovers(declaration, line),
        );
        if (match.kind === "missing" && owner?.declaration.property !== true) {
            return [];
        }
        const suppressed =
            owner?.suppressed.has(rule) === true ||
            readSuppressions({ source, line }).suppressed.has(rule);
        if (suppressed) {
            return [];
        }
        return [
            {
                rule,
                file: source.path,
                line,
                message: propertySeedMessage(
                    match,
                    owner?.declaration.name ?? null,
                ),
            },
        ];
    });
}

/** The suffix that makes a canary's role visible in the test list. */
const CANARY_SUFFIX = "_WhenTheImplementationIsMutated_IsFalsified";

/** The law family a name states: `RenderThenParse_…` is the family `RenderThenParse`. */
function lawFamily(name: string): string {
    return name.split("_")[0] || name;
}

/** Whether a declaration is a canary in a property class. */
function isCanaryDeclaration(declaration: TestDeclaration): boolean {
    return (
        declaration.name.endsWith(CANARY_SUFFIX) &&
        (declaration.container?.name ?? "").endsWith("PropertyTests")
    );
}

/**
 * Classes holding property laws with no falsifiability canary. The 2026-11-27
 * decision makes a canary a hard gate for new and changed laws; the gate can
 * see that a class holds none, not whether the one it holds proves the law. One
 * canary guards the class's law family, and a law that needs none carries a
 * why-note.
 */
function canaryFindings({
    source,
    entries,
}: {
    source: TestReviewSource;
    entries: readonly ReviewedDeclaration[];
}): TestHygieneFinding[] {
    if (!source.path.endsWith(".cs")) {
        return [];
    }
    const canaried = new Set<string>();
    for (const { declaration } of entries) {
        if (declaration.name.endsWith(CANARY_SUFFIX)) {
            canaried.add(declaration.container?.name ?? "");
        }
    }
    return entries.flatMap(({ declaration, suppressed }) =>
        missingCanaryFindings({ source, declaration, suppressed, canaried }),
    );
}

/** The canary finding for one law, when its class holds no canary at all. */
function missingCanaryFindings({
    source,
    declaration,
    suppressed,
    canaried,
}: {
    source: TestReviewSource;
    declaration: TestDeclaration;
    suppressed: ReadonlySet<string>;
    canaried: ReadonlySet<string>;
}): TestHygieneFinding[] {
    if (
        declaration.property !== true ||
        suppressed.has("property-canary-missing")
    ) {
        return [];
    }
    const container = declaration.container?.name ?? "";
    if (canaried.has(container)) {
        return [];
    }
    const where = container === "" ? "in no class" : `in class "${container}"`;
    return [
        {
            rule: "property-canary-missing",
            file: source.path,
            line: declaration.line,
            message: `property "${declaration.name}" has no falsifiability canary ${where}: add ${lawFamily(declaration.name)}${CANARY_SUFFIX} beside the laws (the canary is named from the law's first token), or a why-note saying why this law needs none`,
        },
    ];
}

/** Whether a declaration is a JavaScript/TypeScript test. */
function isTypeScriptDeclaration(declaration: TestDeclaration): boolean {
    return (
        declaration.framework === "node-test" ||
        declaration.framework === "jest" ||
        declaration.framework === "vitest"
    );
}

/** The law family a TypeScript law states: the first `_` or whitespace token. */
function typeScriptLawFamily(name: string): string {
    return name.split(/[_\s]/u)[0] || name;
}

/** Whether a declaration is a TypeScript falsifiability canary. */
function isTypeScriptCanary(declaration: TestDeclaration): boolean {
    return (
        isTypeScriptDeclaration(declaration) &&
        declaration.name.endsWith(CANARY_SUFFIX)
    );
}

/** Index of the `]` closing the `[` at `open`, or the last index. */
function matchingSquare(text: string, open: number): number {
    let depth = 0;
    for (let index = open; index < text.length; index += 1) {
        if (text[index] === "[") {
            depth += 1;
        } else if (text[index] === "]") {
            depth -= 1;
            if (depth === 0) {
                return index;
            }
        }
    }
    return text.length - 1;
}

/** The first array literal in `text` whose body carries an `expected:` row. */
function firstMatrixArray(text: string): string | null {
    for (
        let index = text.indexOf("[");
        index !== -1;
        index = text.indexOf("[", index + 1)
    ) {
        const close = matchingSquare(text, index);
        const slice = text.slice(index, close + 1);
        if (/\bexpected\s*:/u.test(slice)) {
            return slice;
        }
    }
    return null;
}

/** One TypeScript canary matrix, inline or a same-file const. */
interface TypeScriptMatrix {
    readonly name: string;
    readonly text: string;
}

/**
 * The mutation matrix a TypeScript canary uses: an inline array literal with an
 * `expected:` row, or a same-file `const` array the canary body names. A matrix
 * imported from another file, built by a call or declared with a multi-line
 * type annotation is unread.
 */
function typeScriptMatrix({
    declaration,
    masked,
}: {
    declaration: TestDeclaration;
    masked: string;
}): TypeScriptMatrix | null {
    const body = declaration.maskedBody ?? "";
    const inline = firstMatrixArray(body);
    if (inline !== null) {
        return { name: "inline", text: inline };
    }
    for (const match of masked.matchAll(
        /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=/gu,
    )) {
        const name = match[1]!;
        if (!new RegExp(identifierPattern(name), "u").test(body)) {
            continue;
        }
        const after = match.index! + match[0].length;
        const open = skipSpaces({ raw: masked, from: after });
        if (masked[open] !== "[") {
            continue;
        }
        const close = matchingSquare(masked, open);
        const text = masked.slice(open, close + 1);
        if (!/\bexpected\s*:/u.test(text)) {
            continue;
        }
        return { name, text };
    }
    return null;
}

/**
 * TypeScript property laws whose family has no falsifiability canary in the
 * same file. The family is the law name's first `_` or whitespace token, so
 * `tfDirectories covers …` and `tfDirectories_ForAny…` share the canary
 * `tfDirectories_WhenTheImplementationIsMutated_IsFalsified`. One finding per
 * family, at its first unsuppressed law.
 */
function typeScriptCanaryFindings({
    source,
    entries,
}: {
    source: TestReviewSource;
    entries: readonly ReviewedDeclaration[];
}): TestHygieneFinding[] {
    if (source.path.endsWith(".cs")) {
        return [];
    }
    const canaries = new Set(
        entries
            .filter(({ declaration }) => isTypeScriptCanary(declaration))
            .map(({ declaration }) => declaration.name),
    );
    const reported = new Set<string>();
    return entries.flatMap(
        ({ declaration, suppressed }): TestHygieneFinding[] => {
            if (
                declaration.property !== true ||
                suppressed.has("property-canary-missing")
            ) {
                return [];
            }
            const family = typeScriptLawFamily(declaration.name);
            const canaryName = `${family}${CANARY_SUFFIX}`;
            if (canaries.has(canaryName) || reported.has(family)) {
                return [];
            }
            reported.add(family);
            return [
                {
                    rule: "property-canary-missing",
                    file: source.path,
                    line: declaration.line,
                    message: `property "${declaration.name}" has no falsifiability canary in this file: add ${canaryName} (the canary is named from the law's first token, "${family}"); rename the law if that subject is not a whole word, or add a why-note saying why this law needs none`,
                },
            ];
        },
    );
}

/**
 * TypeScript canaries with no mutation matrix. The matrix is the shape: a table
 * of rows with an `expected` verdict, inline or as a same-file const the canary
 * body names. A matrix read as unreadable stays silent here and is review-only.
 */
function typeScriptCanaryShapeFindings({
    source,
    entries,
    masked,
}: {
    source: TestReviewSource;
    entries: readonly ReviewedDeclaration[];
    masked: string;
}): TestHygieneFinding[] {
    const rule: SuppressibleRule = "property-canary-shape";
    return entries.flatMap(
        ({ declaration, suppressed }): TestHygieneFinding[] => {
            if (suppressed.has(rule) || !isTypeScriptCanary(declaration)) {
                return [];
            }
            if (typeScriptMatrix({ declaration, masked }) !== null) {
                return [];
            }
            return [
                {
                    rule,
                    file: source.path,
                    line: declaration.line,
                    message: `canary "${declaration.name}" has no mutation matrix: build a MutationCase table with a control row, or put a why-note above the test`,
                },
            ];
        },
    );
}

/**
 * A TypeScript canary matrix with no literal control row. The control proves
 * the real implementation satisfies the law before a mutant is judged; a
 * computed verdict is not a readable control.
 */
function typeScriptCanaryControlRowFindings({
    source,
    entries,
    masked,
}: {
    source: TestReviewSource;
    entries: readonly ReviewedDeclaration[];
    masked: string;
}): TestHygieneFinding[] {
    const rule: SuppressibleRule = "property-canary-control-row";
    return entries.flatMap(
        ({ declaration, suppressed }): TestHygieneFinding[] => {
            if (suppressed.has(rule) || !isTypeScriptCanary(declaration)) {
                return [];
            }
            const matrix = typeScriptMatrix({ declaration, masked });
            if (matrix === null) {
                return [];
            }
            if (/\bexpected\s*:\s*true\b/iu.test(matrix.text)) {
                return [];
            }
            return [
                {
                    rule,
                    file: source.path,
                    line: declaration.line,
                    message: `canary matrix "${matrix.name}" has no control row: add a row whose expected verdict is true for the real implementation, or put a why-note above the canary`,
                },
            ];
        },
    );
}

/** An attribute that makes the method a single-case test. */
const SINGLE_CASE_ATTRIBUTE = /\[\s*(?:Fact|Test|TestMethod)\b/u;

/**
 * A canary written as a single-case fact or test. Since the 2026-12-03 matrix
 * decision the standard's canary is a `[Theory]` over a mutation matrix, so
 * every mutant is its own named case; a `[Fact]` canary is the retired shape.
 * The gate proves the theory has a data attribute, not that its rows are a
 * matrix. One finding per canary, at its line; a why-note above the method
 * records a canary that must stay a single case.
 */
function canaryShapeFindings({
    source,
    entries,
}: {
    source: TestReviewSource;
    entries: readonly ReviewedDeclaration[];
}): TestHygieneFinding[] {
    const rule: SuppressibleRule = "property-canary-shape";
    return entries.flatMap(
        ({ declaration, suppressed }): TestHygieneFinding[] => {
            if (
                suppressed.has(rule) ||
                !isCanaryDeclaration(declaration) ||
                !SINGLE_CASE_ATTRIBUTE.test(declaration.attributes ?? "")
            ) {
                return [];
            }
            return [
                {
                    rule,
                    file: source.path,
                    line: declaration.line,
                    message: `canary "${declaration.name}" is a single-case test: the standard's canary is a [Theory] over a mutation matrix, so each mutant is its own named case — convert it, or put a why-note above the method`,
                },
            ];
        },
    );
}

/** The law class a subject's property file takes its name from. */
function lawClassName(container: string): string {
    const subject = container.endsWith("Tests")
        ? container.slice(0, -"Tests".length)
        : container;
    return `${subject === "" ? "Subject" : subject}PropertyTests`;
}

/** A TypeScript/JavaScript property-law file: `<module>.property.test.<ext>`. */
const TS_PROPERTY_FILE = /\.property\.test\.[cm]?[jt]s$/u;

/**
 * Property laws outside their law file. For C# the pair is a class name: a law
 * in `<Subject>Tests` belongs in `<Subject>PropertyTests`, in the same folder
 * and namespace. For TypeScript/JavaScript the pair is a file name: a law in
 * `<module>.test.mts` belongs in `<module>.property.test.mts`, beside it.
 */
function misplacedPropertyFindings({
    source,
    entries,
}: {
    source: TestReviewSource;
    entries: readonly ReviewedDeclaration[];
}): TestHygieneFinding[] {
    return entries.flatMap(({ declaration, suppressed }) =>
        misplacedFinding({ source, declaration, suppressed }),
    );
}

/** The misplaced-property finding for one law, or none when it sits right. */
function misplacedFinding({
    source,
    declaration,
    suppressed,
}: {
    source: TestReviewSource;
    declaration: TestDeclaration;
    suppressed: ReadonlySet<string>;
}): TestHygieneFinding[] {
    if (declaration.property !== true || suppressed.has("misplaced-property")) {
        return [];
    }
    if (!source.path.endsWith(".cs")) {
        return TS_PROPERTY_FILE.test(source.path)
            ? []
            : [
                  {
                      rule: "misplaced-property",
                      file: source.path,
                      line: declaration.line,
                      message: `property "${declaration.name}" lives in ${source.path}: laws sit in a <module>.property.test.mts file, paired with the examples file`,
                  },
              ];
    }
    const container = declaration.container?.name ?? "";
    // A class the lexical scanner missed is a ceiling, not a defect: stay
    // silent rather than report a law as outside its class.
    if (container === "" || container.endsWith("PropertyTests")) {
        return [];
    }
    return [
        {
            rule: "misplaced-property",
            file: source.path,
            line: declaration.line,
            message: `property "${declaration.name}" lives in class "${container}": laws sit in a ${lawClassName(container)} class, paired with the examples file`,
        },
    ];
}

/** The assembly-level FsCheck registration the standard rules out. */
const ASSEMBLY_PROPERTIES = /\[assembly:\s*Propert(?:y|ies)\b/gu;

/** Whether the method's attribute or its class registers an arbitrary. */
function registersArbitrary(declaration: TestDeclaration): boolean {
    return (
        /\bArbitrary\s*=/u.test(declaration.attributes ?? "") ||
        /\bArbitrary\s*=/u.test(declaration.container?.attributes ?? "")
    );
}

/** A generator built inside the law's own body. */
const INLINE_GENERATOR = /\bProp\s*\.\s*ForAll\s*\(/u;

/**
 * Property laws that do not register their generator at the method. This is the
 * C# FsCheck shape; the TypeScript analogue is `unnamed-property-generator`.
 * Scoped to .cs until the TypeScript property rules land.
 */
function unregisteredArbitraryFindings(
    args: Parameters<typeof dotNetArbitraryFindings>[0],
): TestHygieneFinding[] {
    return args.source.path.endsWith(".cs")
        ? dotNetArbitraryFindings(args)
        : [];
}

/**
 * C# laws that do not register their generator at the method. FsCheck's
 * invented inputs are not the documented domain, and a body-built generator
 * hides the domain from the reader; the classic inline shape reports once, as
 * the unregistered arbitrary, so one root cause is one finding.
 */
function dotNetArbitraryFindings({
    source,
    masked,
    entries,
}: {
    source: TestReviewSource;
    masked: string;
    entries: readonly ReviewedDeclaration[];
}): TestHygieneFinding[] {
    const rule: SuppressibleRule = "unregistered-property-arbitrary";
    return [
        ...entries.flatMap(({ declaration, suppressed }) =>
            arbitraryFindings({ source, declaration, suppressed, rule }),
        ),
        ...assemblyArbitraryFindings({ source, masked, rule }),
    ];
}

/** True when a property-family rule does not apply: no law, or suppressed. */
function propertyRuleSilent(
    declaration: TestDeclaration,
    suppressed: ReadonlySet<string>,
    rule: SuppressibleRule,
): boolean {
    return declaration.property !== true || suppressed.has(rule);
}

/** The arbitrary-registration finding for one law, or none when registered. */
function arbitraryFindings({
    source,
    declaration,
    suppressed,
    rule,
}: {
    source: TestReviewSource;
    declaration: TestDeclaration;
    suppressed: ReadonlySet<string>;
    rule: SuppressibleRule;
}): TestHygieneFinding[] {
    if (propertyRuleSilent(declaration, suppressed, rule)) {
        return [];
    }
    if (!registersArbitrary(declaration)) {
        return [
            {
                rule,
                file: source.path,
                line: declaration.line,
                message: `property "${declaration.name}" registers no Arbitrary at the method: FsCheck invents inputs from the members, not the documented domain — add [Property(Arbitrary = [typeof(...)])]`,
            },
        ];
    }
    return INLINE_GENERATOR.test(declaration.maskedBody ?? "")
        ? [
              {
                  rule,
                  file: source.path,
                  line: declaration.line,
                  message: `property "${declaration.name}" builds its generator in the body ("Prop.ForAll"): register the domain at the method with [Property(Arbitrary = [typeof(...)])] and take the input as a typed parameter`,
              },
          ]
        : [];
}

/** Assembly-level FsCheck registrations, which hide the domain from every law. */
function assemblyArbitraryFindings({
    source,
    masked,
    rule,
}: {
    source: TestReviewSource;
    masked: string;
    rule: SuppressibleRule;
}): TestHygieneFinding[] {
    return [...masked.matchAll(ASSEMBLY_PROPERTIES)].flatMap((match) =>
        assemblyArbitraryFinding({ source, match, rule }),
    );
}

/** One assembly-level registration finding, or none when suppressed. */
function assemblyArbitraryFinding({
    source,
    match,
    rule,
}: {
    source: TestReviewSource;
    match: RegExpExecArray;
    rule: SuppressibleRule;
}): TestHygieneFinding[] {
    const line = linesOf(source).lineAt(match.index!);
    const suppressed = readSuppressions({ source, line }).suppressed;
    return suppressed.has(rule)
        ? []
        : [
              {
                  rule,
                  file: source.path,
                  line,
                  message:
                      "assembly-level FsCheck registration: an arbitrary registered for the assembly hides the domain from every law; register it at the method",
              },
          ];
}

/** A fast-check property call whose first argument is an inline generator. */
const FAST_CHECK_PROPERTY_CALL = /\bfc\.(?:property|asyncProperty)\s*\(/gu;
const INLINE_FAST_CHECK_GENERATOR = /^\s*(fc\.[A-Za-z_$][\w$]*)\s*\(/u;

/**
 * Property laws that pass a fast-check generator inline instead of naming it.
 * The generator is the documented domain; an inline `fc.integer()` hides it in
 * the law and makes the boundary invisible. The rule reads the first argument of
 * `fc.property`/`fc.asyncProperty`; a named generator, a wrapper call or a
 * non-literal generator is unread. One finding per inline call, at its line; a
 * why-note above the declaration or the call records a deliberate
 * one-primitive case.
 */
function unnamedGeneratorFindings({
    source,
    entries,
}: {
    source: TestReviewSource;
    entries: readonly ReviewedDeclaration[];
}): TestHygieneFinding[] {
    const rule: SuppressibleRule = "unnamed-property-generator";
    return entries.flatMap(({ declaration, suppressed }) =>
        inlineGeneratorFindingsFor({ source, declaration, suppressed, rule }),
    );
}

/** Inline-generator findings for one law, or none when suppressed. */
function inlineGeneratorFindingsFor({
    source,
    declaration,
    suppressed,
    rule,
}: {
    source: TestReviewSource;
    declaration: TestDeclaration;
    suppressed: ReadonlySet<string>;
    rule: SuppressibleRule;
}): TestHygieneFinding[] {
    if (propertyRuleSilent(declaration, suppressed, rule)) {
        return [];
    }
    const body = declaration.maskedBody ?? "";
    return [...body.matchAll(FAST_CHECK_PROPERTY_CALL)].flatMap((call) =>
        inlineGeneratorFinding({ source, declaration, body, call, rule }),
    );
}

/** One inline generator call inside a law, or none when named or suppressed. */
function inlineGeneratorFinding({
    source,
    declaration,
    body,
    call,
    rule,
}: {
    source: TestReviewSource;
    declaration: TestDeclaration;
    body: string;
    call: RegExpExecArray;
    rule: SuppressibleRule;
}): TestHygieneFinding[] {
    const open = call.index! + call[0].length - 1;
    const close = matchingClose(body, open);
    const [first] = argumentSlices(body.slice(open + 1, close));
    if (first === undefined) {
        return [];
    }
    const generator = INLINE_FAST_CHECK_GENERATOR.exec(first.text)?.[1];
    if (generator === undefined) {
        return [];
    }
    const line = lineInBody({
        body,
        bodyLine: declaration.bodyLine,
        index: call.index!,
    });
    const direct = readSuppressions({ source, line }).suppressed;
    return direct.has(rule)
        ? []
        : [
              {
                  rule,
                  file: source.path,
                  line,
                  message: `property "${declaration.name}" passes an inline fast-check generator (${generator}): name the generator so the documented domain is visible, or add a why-note`,
              },
          ];
}

/**
 * Property tests that state more than one law. Two `fc.assert` calls in one
 * declaration share a test name, so a failure cannot say which contract broke;
 * each law belongs in its own test. One finding per declaration, at the
 * declaration's line, with a why-note above it as the escape.
 */
function oneLawFindings({
    source,
    entries,
}: {
    source: TestReviewSource;
    entries: readonly ReviewedDeclaration[];
}): TestHygieneFinding[] {
    const rule: SuppressibleRule = "property-one-law";
    return entries.flatMap(
        ({ declaration, suppressed }): TestHygieneFinding[] => {
            if (propertyRuleSilent(declaration, suppressed, rule)) {
                return [];
            }
            const body = declaration.maskedBody ?? "";
            const count = [...body.matchAll(FAST_CHECK_ASSERT)].length;
            if (count <= 1) {
                return [];
            }
            return [
                {
                    rule,
                    file: source.path,
                    line: declaration.line,
                    message: `test "${declaration.name}" holds ${count} fast-check laws: split it so one test states one law, or add a why-note`,
                },
            ];
        },
    );
}

/** Whether a JSDoc block ends on the line directly above the declaration. */
function hasDocblockAbove(content: string, line: number): boolean {
    const lines = content.split("\n");
    for (let index = line - 2; index >= 0; index -= 1) {
        const trimmed = lines[index]?.trim() ?? "";
        if (trimmed.startsWith("/**")) {
            return true;
        }
        if (!trimmed.startsWith("*")) {
            return false;
        }
    }
    return false;
}

/**
 * Whether a C# docblock with a `<summary>` ends on the line directly above an
 * attribute block. A blank line or a code line ends the block; a class docblock
 * does not count because the walk starts at the attribute block.
 */
function hasCsharpDocblockAbove(
    content: string,
    attributeStartLine: number,
): boolean {
    const lines = content.split("\n");
    for (let index = attributeStartLine - 2; index >= 0; index -= 1) {
        const trimmed = lines[index]?.trim() ?? "";
        if (trimmed.startsWith("///")) {
            if (trimmed.includes("<summary>")) {
                return true;
            }
            continue;
        }
        if (trimmed.startsWith("[")) {
            continue;
        }
        return false;
    }
    return false;
}

/**
 * TypeScript property laws with no docblock summary directly above them. The
 * reader should not have to open the implementation to learn the law and its
 * domain; the test name alone is not the documentation. One finding per law,
 * at its declaration line, with a why-note as the escape. The C# half is
 * `csharpDocblockFindings` below.
 */
function docblockFindings({
    source,
    entries,
}: {
    source: TestReviewSource;
    entries: readonly ReviewedDeclaration[];
}): TestHygieneFinding[] {
    const rule: SuppressibleRule = "property-docblock";
    return entries.flatMap(
        ({ declaration, suppressed }): TestHygieneFinding[] => {
            if (
                declaration.property !== true ||
                !isTypeScriptDeclaration(declaration) ||
                suppressed.has(rule) ||
                hasDocblockAbove(source.content, declaration.line)
            ) {
                return [];
            }
            return [
                {
                    rule,
                    file: source.path,
                    line: declaration.line,
                    message: `property "${declaration.name}" has no docblock summary: state the law and its domain above the declaration, or add a why-note`,
                },
            ];
        },
    );
}

/**
 * C# property laws with no `<summary>` docblock directly above their attribute
 * block. The summary states the law and its domain; the test name alone is not
 * the documentation. One finding per law, at its signature line, with a
 * why-note above the attribute as the escape. The declaration reader already
 * excludes NUnit's metadata `[Property("Category", "Slow")]`, and an
 * expression-bodied law is still a law.
 */
function csharpDocblockFindings({
    source,
    masked,
    entries,
}: {
    source: TestReviewSource;
    masked: string;
    entries: readonly ReviewedDeclaration[];
}): TestHygieneFinding[] {
    const rule: SuppressibleRule = "property-docblock";
    return entries.flatMap(
        ({ declaration, suppressed }): TestHygieneFinding[] => {
            if (
                declaration.property !== true ||
                isTypeScriptDeclaration(declaration) ||
                suppressed.has(rule) ||
                hasCsharpDocblockAbove(
                    source.content,
                    precedingAttributes({
                        content: source.content,
                        masked,
                        declarationLine: declaration.line,
                    }).startLine,
                )
            ) {
                return [];
            }
            return [
                {
                    rule,
                    file: source.path,
                    line: declaration.line,
                    message: `property "${declaration.name}" has no <summary> docblock: state the law and its domain above the [Property] attribute, or add a why-note`,
                },
            ];
        },
    );
}

/** A fast-check sample call: the distribution proof. */
const FAST_CHECK_SAMPLE = /\bfc\.sample\s*\(/u;

/** A generator passed directly to a fast-check factory: a law or a sample. */
const FAST_CHECK_GENERATOR_ARG =
    /\bfc\.(?:property|asyncProperty|sample)\s*\(\s*([A-Za-z_$][A-Za-z0-9_$]*)/gu;

/**
 * TypeScript property generators with no docblock summary directly above their
 * module-scope declaration. PT14 names the generator beside the law: the law
 * states what it proves, the generator states its domain and the boundary it
 * reaches. One finding per generator, at its declaration line, so a generator
 * shared by two laws reports once; a why-note above the declaration is the
 * escape. A generator declared inside a test body belongs to that law's own
 * body and is not judged.
 */
function generatorDocblockFindings({
    source,
    masked,
}: {
    source: TestReviewSource;
    masked: string;
}): TestHygieneFinding[] {
    const rule: SuppressibleRule = "property-docblock";
    const names = new Set<string>();
    for (const match of masked.matchAll(FAST_CHECK_GENERATOR_ARG)) {
        const name = match[1];
        if (name !== undefined) {
            names.add(name);
        }
    }
    const findings: TestHygieneFinding[] = [];
    for (const name of names) {
        const pattern = new RegExp(
            String.raw`^(?:export\s+)?const\s+${escapeRegex(name)}\s*=`,
            "mu",
        );
        const declaration = pattern.exec(masked);
        if (declaration === null) {
            continue;
        }
        const line = linesOf(source).lineAt(declaration.index);
        if (hasDocblockAbove(source.content, line)) {
            continue;
        }
        const { suppressed, faults } = readSuppressions({ source, line });
        findings.push(...faults);
        if (suppressed.has(rule)) {
            continue;
        }
        findings.push({
            rule,
            file: source.path,
            line,
            message: `generator "${name}" has no docblock summary: state its domain and the boundary it reaches above the declaration, or add a why-note`,
        });
    }
    return findings;
}

/** A `.filter` call; the receiver chain decides whether it is a generator. */
const FILTER_CALL = /\.filter\s*\(/gu;

/** Whether `character` continues a JavaScript identifier. */
function isIdentifierCharacter(character: string | undefined): boolean {
    return character !== undefined && /[A-Za-z0-9_$]/u.test(character);
}

/** The index before the run of whitespace ending at `index`. */
function skipWhitespaceBackward(masked: string, index: number): number {
    while (index >= 0 && /\s/u.test(masked[index]!)) {
        index--;
    }
    return index;
}

/** The `(` matching the `)` at `closeIndex`, or -1 when it has no match. */
function matchingOpenParen(masked: string, closeIndex: number): number {
    let depth = 0;
    for (let index = closeIndex; index >= 0; index--) {
        if (masked[index] === ")") {
            depth++;
        } else if (masked[index] === "(") {
            depth--;
            if (depth === 0) {
                return index;
            }
        }
    }
    return -1;
}

/** The identifier ending just before `endIndex`, or `null` when none does. */
function identifierEndingAt(
    masked: string,
    endIndex: number,
): { name: string; start: number } | null {
    let cursor = endIndex;
    while (cursor > 0 && isIdentifierCharacter(masked[cursor - 1])) {
        cursor--;
    }
    if (cursor === endIndex) {
        return null;
    }
    return { name: masked.slice(cursor, endIndex), start: cursor };
}

/**
 * The identifier that roots the member chain ending at the dot at `dotIndex`,
 * or `null` when the chain has no readable root. Calls are walked back through
 * their arguments: `fc.integer({ max: 5 }).map(fn)` roots at `fc`.
 */
function memberChainRoot(masked: string, dotIndex: number): string | null {
    let index = dotIndex - 1;
    for (;;) {
        index = skipWhitespaceBackward(masked, index);
        if (masked[index] === ")") {
            const open = matchingOpenParen(masked, index);
            if (open < 0) {
                return null;
            }
            index = open - 1;
            continue;
        }
        const identifier = identifierEndingAt(masked, index + 1);
        if (identifier === null) {
            return null;
        }
        index = skipWhitespaceBackward(masked, identifier.start - 1);
        if (masked[index] !== ".") {
            return identifier.name;
        }
        index--;
    }
}

/**
 * TypeScript property generators that filter a wider domain instead of
 * constructing the viable one. PT5 asks the generator to reach the boundary by
 * construction; a filter after the factory samples the domain and throws cases
 * away, so a documented edge may never be generated. The trigger is the member
 * chain's root: only `fc.*` chains report, so `items.filter(...)`,
 * `MUTATIONS.filter(...)` and `values.filter(Boolean)` stay silent. One finding
 * per filter call at its line, with a why-note above the call as the escape. A
 * filter in a comment or string is masked out; `fc.pre` is a law precondition,
 * not a generator filter.
 *
 * Deliberate ceiling (ponytail): the read is lexical, so a filter on the array
 * `fc.sample` returns shares the `fc` root and reports, and a destructured
 * fast-check import (`integer(...).filter`) is unread. Upgrade to a type-aware
 * read if either turns up in a real corpus.
 */
function filteredGeneratorFindings({
    source,
    masked,
}: {
    source: TestReviewSource;
    masked: string;
}): TestHygieneFinding[] {
    const rule: SuppressibleRule = "filtered-property-generator";
    const findings: TestHygieneFinding[] = [];
    for (const match of masked.matchAll(FILTER_CALL)) {
        if (memberChainRoot(masked, match.index) !== "fc") {
            continue;
        }
        const line = linesOf(source).lineAt(match.index);
        const { suppressed, faults } = readSuppressions({ source, line });
        findings.push(...faults);
        if (suppressed.has(rule)) {
            continue;
        }
        findings.push({
            rule,
            file: source.path,
            line,
            message:
                "generator filters its domain: construct the viable set instead (fc.integer({ min: 1, max: 100 })), or add a why-note",
        });
    }
    return findings;
}

/**
 * Property files with laws but no sampling test. PT7 asks the generator to
 * prove it reaches the documented edges, not only the safe middle. One finding
 * per file, at its first law, with a why-note above that declaration as the
 * escape for a generator with no documented edge.
 */
function samplingFindings({
    source,
    masked,
    entries,
}: {
    source: TestReviewSource;
    masked: string;
    entries: readonly ReviewedDeclaration[];
}): TestHygieneFinding[] {
    const rule: SuppressibleRule = "property-sampling-missing";
    if (!TS_PROPERTY_FILE.test(source.path)) {
        return [];
    }
    const laws = entries.filter(
        ({ declaration }) =>
            declaration.property === true &&
            isTypeScriptDeclaration(declaration),
    );
    const first = laws[0];
    if (
        first === undefined ||
        first.suppressed.has(rule) ||
        FAST_CHECK_SAMPLE.test(masked)
    ) {
        return [];
    }
    return [
        {
            rule,
            file: source.path,
            line: first.declaration.line,
            message: `property file states ${laws.length} law(s) but has no sampling test: use fc.sample on the law's generator and assert its documented boundary values are reachable, not only that sampled values stay in range, or add a why-note`,
        },
    ];
}

/** A file-level property marker: code, or the fast-check import specifier. */
const PROPERTY_TRIGGER_MARKER = /\bfc\.assert\b|\[Property\]/u;
const FAST_CHECK_IMPORT =
    /\bfrom\s+["']fast-check["']|\brequire\s*\(\s*["']fast-check["']\s*\)/u;

/**
 * Parameterised tables of four or more static rows with no property marker or
 * why-note. The trigger is file-level: one property in the file answers every
 * table in it. A table whose rows the scanner cannot count is unread, so the
 * rule stays silent rather than guess; a loop table reports and suppresses at
 * its loop line, where the note sits.
 */
function propertyTriggerFindings({
    source,
    masked,
    entries,
}: {
    source: TestReviewSource;
    masked: string;
    entries: readonly ReviewedDeclaration[];
}): TestHygieneFinding[] {
    const rule: SuppressibleRule = "property-trigger-unmet";
    if (
        PROPERTY_TRIGGER_MARKER.test(masked) ||
        FAST_CHECK_IMPORT.test(source.content)
    ) {
        return [];
    }
    return entries.flatMap(({ declaration, suppressed }) =>
        triggerFindingsFor({ source, declaration, suppressed, rule }),
    );
}

/** The trigger finding for one data-row table, or none when converted. */
function triggerFindingsFor({
    source,
    declaration,
    suppressed,
    rule,
}: {
    source: TestReviewSource;
    declaration: TestDeclaration;
    suppressed: ReadonlySet<string>;
    rule: SuppressibleRule;
}): TestHygieneFinding[] {
    const rows = declaration.dataRowCount;
    if (rows === undefined || rows < 4) {
        return [];
    }
    const line = declaration.dataRowLine ?? declaration.line;
    if (declaration.dataRowLine === undefined) {
        return suppressed.has(rule)
            ? []
            : [triggerFinding({ source, rule, line, rows })];
    }
    const loop = readSuppressions({ source, line });
    return loop.suppressed.has(rule)
        ? [...loop.faults]
        : [...loop.faults, triggerFinding({ source, rule, line, rows })];
}

/** The data-row table finding, at the loop line or the declaration line. */
function triggerFinding({
    source,
    rule,
    line,
    rows,
}: {
    source: TestReviewSource;
    rule: SuppressibleRule;
    line: number;
    rows: number;
}): TestHygieneFinding {
    return {
        rule,
        file: source.path,
        line,
        message: `${rows} data rows: convert the sweep to a property, or put a why-note above the table (or the loop declaration) saying why these rows are distinct cases`,
    };
}

/** The house vocabulary for a shared clause predicate. */
const CLAUSE_VOCABULARY = /^(?:Is|Has|ComposesToIdentity)\w*$/u;

/** A private static bool member: the shape a shared law clause takes. */
const BOOL_CLAUSE = /^[ \t]*private\s+static\s+bool\s+([A-Za-z_]\w*)\s*\(/gmu;

/**
 * Clause predicates in a property class whose name leaves the house vocabulary:
 * `Is*`, `Has*` or `ComposesToIdentity*`. The exemption is the same test: a bool
 * helper no `[Property]` law calls is a canary mutant, not a clause, so a
 * mutant's verb-led name stays silent. One finding per member, at its line;
 * a why-note above the clause silences it.
 */
function clauseNameFindings({
    source,
    masked,
    entries,
}: {
    source: TestReviewSource;
    masked: string;
    entries: readonly ReviewedDeclaration[];
}): TestHygieneFinding[] {
    const rule: SuppressibleRule = "property-clause-name";
    const laws = entries.filter(
        ({ declaration }) =>
            declaration.property === true &&
            (declaration.container?.name ?? "").endsWith("PropertyTests"),
    );
    if (laws.length === 0) {
        return [];
    }
    const findings: TestHygieneFinding[] = [];
    for (const match of masked.matchAll(BOOL_CLAUSE)) {
        const name = match[1]!;
        if (name === "" || CLAUSE_VOCABULARY.test(name)) {
            continue;
        }
        const called = new RegExp(String.raw`\b${escapeRegex(name)}\b`, "u");
        const fromALaw = laws.some(({ declaration }) =>
            called.test(declaration.maskedBody ?? ""),
        );
        if (!fromALaw) {
            continue;
        }
        const line = linesOf(source).lineAt(match.index!);
        const { suppressed, faults } = readSuppressions({ source, line });
        findings.push(...faults);
        if (suppressed.has(rule)) {
            continue;
        }
        findings.push({
            rule,
            file: source.path,
            line,
            message: `clause "${name}" is called from a law: name it Is*, Has*, or ComposesToIdentity*, or put a why-note above the clause`,
        });
    }
    return findings;
}

/** A `[MemberData]` that names a member by `nameof`. */
const NAMED_MEMBER_DATA = /\[MemberData\(\s*nameof\(\s*([A-Za-z_]\w*)\s*\)/u;

/** Whether a canary's attribute block declares the matrix's theory shape. */
function isMatrixTheory(attributes: string): boolean {
    return (
        /\b(?:Theory|DataTestMethod)\b/u.test(attributes) &&
        !/\b(?:ClassData|DynamicData)\b/u.test(attributes)
    );
}

/** One `MutationCase` row: the call text and its literal expected verdict. */
interface MutationRow {
    readonly text: string;
    readonly expected: boolean | null;
}

/** A canary's readable matrix rows, or the text coverage falls back to. */
interface CanaryRows {
    /** Text a clause call is read from: the rows, or the attributes and body. */
    readonly text: string;
    /** Parsed rows, or `null` when the data is not a readable member. */
    readonly rows: readonly MutationRow[] | null;
    /** The same-file member's name, or empty when the data is not a member. */
    readonly memberName: string;
}

/** A `MutationCase` row constructor, with or without a generic subject. */
const MUTATION_ROW = /\bnew\s+MutationCase(?:\s*<[^<>]*>)?\s*\(/gu;

/** The verdict one row's argument text states, or `null` when it is computed. */
function rowVerdict(
    args: ReadonlyArray<{ readonly text: string }>,
): boolean | null {
    const named = args.find((argument) =>
        /^\s*Expected\s*:/u.test(argument.text),
    );
    const value = (named ?? args[1])?.text
        .replace(/^\s*Expected\s*:\s*/u, "")
        .trim();
    if (value === "true") {
        return true;
    }
    return value === "false" ? false : null;
}

/** The `MutationCase` rows in a readable member body, in source order. */
function mutationRows(body: string): MutationRow[] {
    return [...body.matchAll(MUTATION_ROW)].map((match) => {
        const start = match.index!;
        const open = start + match[0].length - 1;
        const close = matchingClose(body, open);
        return {
            text: body.slice(start, close + 1),
            expected: rowVerdict(argumentSlices(body.slice(open + 1, close))),
        };
    });
}

/** The readable `MutationCase` rows of a member expression, or `null`. */
function readableMutationRows(body: string | null): MutationRow[] | null {
    if (
        body === null ||
        isEmptyTheoryData(body) ||
        !/\bMutationCase\b/u.test(body)
    ) {
        return null;
    }
    const rows = mutationRows(body);
    return rows.length === 0 ? null : rows;
}

/** The member a `[MemberData(nameof(X))]` attribute names. */
function memberDataName(attributes: string): string {
    return NAMED_MEMBER_DATA.exec(attributes)?.[1] ?? "";
}

/**
 * A canary's readable rows. A same-file `[MemberData(nameof(X))]` member whose
 * values are `new MutationCase(...)` rows gives coverage the row text and the
 * parsed verdicts. `null` when the canary is a single-case test, the rows come
 * from another type (`MemberType`, `ClassData`, `DynamicData`), the member is
 * not in this file, the table is empty (a `theory-without-data` defect), or the
 * rows are not built as `MutationCase` values here, so the rows cannot be read.
 */
function canaryRows(
    declaration: TestDeclaration,
    masked: string,
): CanaryRows | null {
    const attributes = declaration.attributes ?? "";
    if (!isMatrixTheory(attributes)) {
        return null;
    }
    if (!/\bMemberData\b/u.test(attributes)) {
        return {
            text: `${attributes}\n${declaration.maskedBody ?? ""}`,
            rows: null,
            memberName: "",
        };
    }
    if (!NAMED_MEMBER_DATA.test(attributes)) {
        return null;
    }
    const rows = readableMutationRows(
        memberDataBody({ masked, annotations: attributes }),
    );
    if (rows === null) {
        return null;
    }
    return {
        text: rows.map((row) => row.text).join("\n"),
        rows,
        memberName: memberDataName(attributes),
    };
}

/** The canary rows a class offers, joined, or `null` when unreadable. */
function canaryRowsFor({
    entries,
    container,
    masked,
}: {
    entries: readonly ReviewedDeclaration[];
    container: string;
    masked: string;
}): string | null {
    const canaries = entries.filter(
        ({ declaration }) =>
            declaration.name.endsWith(CANARY_SUFFIX) &&
            (declaration.container?.name ?? "") === container,
    );
    if (canaries.length === 0) {
        return null;
    }
    const texts: string[] = [];
    for (const { declaration } of canaries) {
        const canary = canaryRows(declaration, masked);
        if (canary === null) {
            return null;
        }
        texts.push(canary.text);
    }
    return texts.join("\n");
}

/** The shared clause predicates declared in one masked source. */
function clauseDeclarations({
    source,
    masked,
}: {
    source: TestReviewSource;
    masked: string;
}): ReadonlyArray<{ readonly name: string; readonly line: number }> {
    return [...masked.matchAll(BOOL_CLAUSE)].flatMap((match) => {
        const name = match[1]!;
        return name === ""
            ? []
            : [
                  {
                      name,
                      line: linesOf(source).lineAt(match.index!),
                  },
              ];
    });
}

/** One finding for an uncovered clause, with its suppression faults. */
function coverageFindings({
    source,
    rule,
    clause,
    law,
}: {
    source: TestReviewSource;
    rule: SuppressibleRule;
    clause: { readonly name: string; readonly line: number };
    law: TestDeclaration;
}): TestHygieneFinding[] {
    const { suppressed, faults } = readSuppressions({
        source,
        line: clause.line,
    });
    if (suppressed.has(rule)) {
        return [...faults];
    }
    return [
        ...faults,
        {
            rule,
            file: source.path,
            line: clause.line,
            message: `clause "${clause.name}" is called from law "${law.name}" but no canary row calls it: add a row proving the clause rejects its mutant, or put a why-note above the clause`,
        },
    ];
}

/** Uncovered clauses of one law's class, reporting each clause once. */
function uncoveredClauseFindings({
    source,
    rule,
    clauses,
    law,
    canaryText,
    reported,
}: {
    source: TestReviewSource;
    rule: SuppressibleRule;
    clauses: ReadonlyArray<{ readonly name: string; readonly line: number }>;
    law: TestDeclaration;
    canaryText: string;
    reported: Set<string>;
}): TestHygieneFinding[] {
    const findings: TestHygieneFinding[] = [];
    for (const clause of clauses) {
        if (reported.has(clause.name)) {
            continue;
        }
        const called = new RegExp(
            String.raw`\b${escapeRegex(clause.name)}\b`,
            "u",
        );
        if (!called.test(law.maskedBody ?? "") || called.test(canaryText)) {
            continue;
        }
        reported.add(clause.name);
        findings.push(...coverageFindings({ source, rule, clause, law }));
    }
    return findings;
}

/**
 * Clause predicates a class's canary never calls. The law and its canary share
 * the extracted clauses, so a matrix that exercises only some of them proves
 * only those can fail. One finding per clause, at its line; a why-note above
 * the clause records a clause the matrix deliberately leaves alone. A class
 * whose canary rows live in another type is not judged.
 */
function canaryClauseCoverageFindings({
    source,
    masked,
    entries,
}: {
    source: TestReviewSource;
    masked: string;
    entries: readonly ReviewedDeclaration[];
}): TestHygieneFinding[] {
    const rule: SuppressibleRule = "property-canary-clause-coverage";
    const laws = entries.filter(
        ({ declaration }) =>
            declaration.property === true &&
            (declaration.container?.name ?? "").endsWith("PropertyTests"),
    );
    if (laws.length === 0) {
        return [];
    }
    const clauses = clauseDeclarations({ source, masked });
    const findings: TestHygieneFinding[] = [];
    const reported = new Set<string>();
    for (const { declaration: law } of laws) {
        const canaryText = canaryRowsFor({
            entries,
            container: law.container?.name ?? "",
            masked,
        });
        if (canaryText === null) {
            continue;
        }
        findings.push(
            ...uncoveredClauseFindings({
                source,
                rule,
                clauses,
                law,
                canaryText,
                reported,
            }),
        );
    }
    return findings;
}

/** The camelCase house vocabulary for a TypeScript clause predicate. */
const TS_CLAUSE_VOCABULARY = /^(?:is|has|composesToIdentity)\w*$/u;

/** A module-scope boolean function: the shape a TypeScript clause takes. */
const TS_BOOL_CLAUSE =
    /^(?:export\s+)?function\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*:\s*boolean\b/gmu;

/** The TypeScript property laws in one source. */
function typeScriptLaws(
    entries: readonly ReviewedDeclaration[],
): ReviewedDeclaration[] {
    return entries.filter(
        ({ declaration }) =>
            declaration.property === true &&
            isTypeScriptDeclaration(declaration),
    );
}

/** The module-scope boolean functions in one masked source. */
function typeScriptClauseDeclarations({
    source,
    masked,
}: {
    source: TestReviewSource;
    masked: string;
}): ReadonlyArray<{ readonly name: string; readonly line: number }> {
    return [...masked.matchAll(TS_BOOL_CLAUSE)].flatMap((match) => {
        const name = match[1]!;
        return name === ""
            ? []
            : [
                  {
                      name,
                      line: linesOf(source).lineAt(match.index!),
                  },
              ];
    });
}

/**
 * TypeScript clauses whose name leaves the camelCase vocabulary. Only a
 * module-scope boolean function called from a law is a clause; a fixture
 * builder with another return type, an arrow-function mutant, or an imported
 * helper is not judged. One finding per function, at its line; a why-note above
 * the clause silences it.
 */
function typeScriptClauseNameFindings({
    source,
    masked,
    entries,
}: {
    source: TestReviewSource;
    masked: string;
    entries: readonly ReviewedDeclaration[];
}): TestHygieneFinding[] {
    const rule: SuppressibleRule = "property-clause-name";
    const laws = typeScriptLaws(entries);
    if (laws.length === 0) {
        return [];
    }
    const findings: TestHygieneFinding[] = [];
    for (const clause of typeScriptClauseDeclarations({ source, masked })) {
        if (TS_CLAUSE_VOCABULARY.test(clause.name)) {
            continue;
        }
        const called = new RegExp(
            String.raw`${identifierPattern(clause.name)}\s*\(`,
            "u",
        );
        const fromALaw = laws.some(({ declaration }) =>
            called.test(declaration.maskedBody ?? ""),
        );
        if (!fromALaw) {
            continue;
        }
        const { suppressed, faults } = readSuppressions({
            source,
            line: clause.line,
        });
        findings.push(...faults);
        if (suppressed.has(rule)) {
            continue;
        }
        findings.push({
            rule,
            file: source.path,
            line: clause.line,
            message: `clause "${clause.name}" is called from a TypeScript law: name it is*, has*, or composesToIdentity*, or put a why-note above the clause`,
        });
    }
    return findings;
}

/**
 * TypeScript clauses a law family's canary matrix never calls. The matrix is
 * the canary rows; a clause called only in the runner body is not covered. A
 * missing canary or an unreadable matrix is left to the missing/shape rules.
 * One finding per clause, at its line; a why-note above the clause records a
 * deliberate omission.
 */
function typeScriptCanaryClauseCoverageFindings({
    source,
    masked,
    entries,
}: {
    source: TestReviewSource;
    masked: string;
    entries: readonly ReviewedDeclaration[];
}): TestHygieneFinding[] {
    const rule: SuppressibleRule = "property-canary-clause-coverage";
    const laws = typeScriptLaws(entries);
    if (laws.length === 0) {
        return [];
    }
    const clauses = typeScriptClauseDeclarations({ source, masked });
    const findings: TestHygieneFinding[] = [];
    const reported = new Set<string>();
    for (const { declaration: law } of laws) {
        const canary = familyCanary({ entries, law });
        if (canary === undefined) {
            continue;
        }
        const matrix = typeScriptMatrix({
            declaration: canary.declaration,
            masked,
        });
        if (matrix === null) {
            continue;
        }
        findings.push(
            ...uncoveredTypeScriptClauseFindings({
                source,
                rule,
                law,
                matrix,
                clauses,
                reported,
            }),
        );
    }
    return findings;
}

/** The falsifiability canary for one law's family, or undefined. */
function familyCanary({
    entries,
    law,
}: {
    entries: readonly ReviewedDeclaration[];
    law: TestDeclaration;
}): ReviewedDeclaration | undefined {
    const canaryName = `${typeScriptLawFamily(law.name)}${CANARY_SUFFIX}`;
    return entries.find(
        ({ declaration }) =>
            declaration.name === canaryName && isTypeScriptCanary(declaration),
    );
}

/** Every clause a law calls that its canary matrix never calls. */
function uncoveredTypeScriptClauseFindings({
    source,
    rule,
    law,
    matrix,
    clauses,
    reported,
}: {
    source: TestReviewSource;
    rule: SuppressibleRule;
    law: TestDeclaration;
    matrix: TypeScriptMatrix;
    clauses: ReadonlyArray<{ readonly name: string; readonly line: number }>;
    reported: Set<string>;
}): TestHygieneFinding[] {
    const findings: TestHygieneFinding[] = [];
    for (const clause of clauses) {
        if (reported.has(clause.name)) {
            continue;
        }
        const called = new RegExp(
            String.raw`${identifierPattern(clause.name)}\s*\(`,
            "u",
        );
        if (!called.test(law.maskedBody ?? "") || called.test(matrix.text)) {
            continue;
        }
        reported.add(clause.name);
        findings.push(...coverageFindings({ source, rule, clause, law }));
    }
    return findings;
}

/** Whether the rows carry a control: `null` when any verdict is unread. */
function controlRowState(rows: readonly MutationRow[]): boolean | null {
    if (rows.some((row) => row.expected === null)) {
        return null;
    }
    return rows.some((row) => row.expected === true);
}

/** A readable matrix's control state, or `null` when it cannot be read. */
function matrixControl(
    declaration: TestDeclaration,
    masked: string,
): { readonly memberName: string; readonly control: boolean } | null {
    const matrix = canaryRows(declaration, masked);
    const rows = matrix?.rows;
    if (!rows || rows.length === 0) {
        return null;
    }
    const control = controlRowState(rows);
    if (control === null) {
        return null;
    }
    return { memberName: matrix?.memberName ?? "", control };
}

/**
 * A readable mutation matrix with no control row. A matrix of mutants alone
 * proves the law can fail but never that the real implementation passes, so the
 * control is the row that keeps an always-false law from passing. One finding
 * per matrix member, at its canary; a why-note above the canary records a matrix
 * that deliberately carries none. A computed verdict leaves the matrix to
 * review, and a matrix in another type or file is not read.
 */
function canaryControlRowFindings({
    source,
    masked,
    entries,
}: {
    source: TestReviewSource;
    masked: string;
    entries: readonly ReviewedDeclaration[];
}): TestHygieneFinding[] {
    const rule: SuppressibleRule = "property-canary-control-row";
    const findings: TestHygieneFinding[] = [];
    const reported = new Set<string>();
    for (const { declaration, suppressed } of entries) {
        if (suppressed.has(rule) || !isCanaryDeclaration(declaration)) {
            continue;
        }
        const matrix = matrixControl(declaration, masked);
        if (matrix === null || matrix.control) {
            continue;
        }
        const key = `${declaration.container?.name ?? ""}\u0000${matrix.memberName}`;
        if (reported.has(key)) {
            continue;
        }
        reported.add(key);
        findings.push({
            rule,
            file: source.path,
            line: declaration.line,
            message: `canary matrix "${matrix.memberName}" has no control row: add a row whose Expected is true for the real implementation, or put a why-note above the canary`,
        });
    }
    return findings;
}

const TAUTOLOGY_RULES: ReadonlyArray<{
    readonly pattern: RegExp;
    readonly derivation: string;
}> = [
    {
        pattern:
            /\bexpect\s*\(\s*(true|false|-?\d+(?:\.\d+)?)\s*\)\s*\.to(?:Be|Equal)\s*\(\s*\1\s*\)/g,
        derivation: "both operands of the assertion are the same literal",
    },
    {
        pattern:
            /\bexpect\s*\(\s*([\w.]+)\s*\)\s*\.to(?:Be|Equal)\s*\(\s*\1\s*\)/g,
        derivation: "both operands are the same expression",
    },
    {
        pattern:
            /\bAssert\.(?:Equal|AreEqual)\s*\(\s*(true|false|-?\d+(?:\.\d+)?)\s*,\s*\1\s*[,)]/g,
        derivation: "both operands of the assertion are the same literal",
    },
    {
        pattern: /\bAssert\.AreEqual\s*\(\s*([\w.]+)\s*,\s*\1\s*[,)]/g,
        derivation: "both operands are the same expression",
    },
    {
        pattern: /\bAssert\.(?:True|IsTrue)\s*\(\s*true\s*[,)]/g,
        derivation: "the asserted value is the literal true",
    },
    {
        pattern: /\bAssert\.(?:False|IsFalse)\s*\(\s*false\s*[,)]/g,
        derivation: "the asserted value is the literal false",
    },
];

/** 1-based line of an offset inside a declaration's body. */
function lineInBody({
    body,
    bodyLine,
    index,
}: {
    body: string;
    bodyLine: number;
    index: number;
}): number {
    let line = bodyLine;
    for (let i = 0; i < index; i++) {
        if (body[i] === "\n") {
            line++;
        }
    }
    return line;
}

/**
 * Tautological assertions in one source's declarations.
 *
 * The first pattern to claim a position wins, so a literal compared with
 * itself reports once, as a literal.
 */
function tautologyFindings({
    source,
    declarations,
}: {
    source: TestReviewSource;
    declarations: readonly TestDeclaration[];
}): TestHygieneFinding[] {
    return declarations.flatMap((declaration): TestHygieneFinding[] => {
        const body = declaration.maskedBody;
        if (body === null) {
            return [];
        }
        const claimed = new Set<number>();
        return TAUTOLOGY_RULES.flatMap((rule): TestHygieneFinding[] =>
            [...body.matchAll(rule.pattern)].flatMap(
                (match): TestHygieneFinding[] => {
                    const index = match.index!;
                    if (claimed.has(index)) {
                        return [];
                    }
                    claimed.add(index);
                    return [
                        {
                            rule: "literal-tautology",
                            file: source.path,
                            line: lineInBody({
                                body,
                                bodyLine: declaration.bodyLine,
                                index,
                            }),
                            message: `literal tautology in test "${declaration.name}": ${rule.derivation}, so it cannot fail`,
                        },
                    ];
                },
            ),
        );
    });
}

/** A comment-led body line that still carries an assertion call. */
const COMMENT_LED = /^(?:\/\/|\/\*|#|\*|--)/;

/** The leading comment marker and the space after it. */
const COMMENT_MARKER = /^(?:\/\/|\/\*|#|\*|--)\s*/;

/** An assertion verb inside a block, across the frameworks. */
const ASSERTION_VERB = /\b(?:Assert|assert|expect|should|verify)\b/;

/** Assertion call shapes the JavaScript frameworks share. */
const JS_ASSERTION_CALLS: readonly RegExp[] = [
    /\b(?:expect|assert|should)(?:[A-Z]\w*)?\s*\(/u,
    /\bassert\.\w+/u,
    /\bshould\.\w+/u,
];

/** Assertion call shapes the .NET frameworks share. */
const DOTNET_ASSERTION_CALLS: readonly RegExp[] = [
    /\bAssert\.\w+/u,
    /\bStringAssert\.\w+/u,
    /\bCollectionAssert\.\w+/u,
    /\b\w*Assert\.\w+\s*\(/u,
    /\b(?:Assert|Verify|Expect)(?:[A-Z]\w*)?\s*[(<]/u,
    /\.Should\s*\(/u,
    /\bAnd\.\w+\s*\(/u,
    /\bShould(?:Be|Not|Have|Contain|Match|Start|End|Equal|Satisfy|Throw)\w*\s*[(<]/u,
    /\bShould\.(?:Throw|NotThrow|CompleteIn)\w*\s*[(<]/u,
    /\bCheck\.\w*ThrowOnFailure\w*\s*[(<]/u,
    /\bCheck\.(?:One|Method|All)\w*\s*(?:<[^<>()]*>\s*)?\(\s*Config\.\w*ThrowOnFailure\b/u,
];

/** Assertion call shapes, keyed by the framework the declaration is for. */
const ASSERTION_CALLS: Readonly<Record<TestFramework, readonly RegExp[]>> = {
    jest: JS_ASSERTION_CALLS,
    vitest: JS_ASSERTION_CALLS,
    "node-test": JS_ASSERTION_CALLS,
    xunit: DOTNET_ASSERTION_CALLS,
    nunit: DOTNET_ASSERTION_CALLS,
    mstest: DOTNET_ASSERTION_CALLS,
};

/** An assertion call shape inside comment text. */
const ASSERTION_CALL =
    /\b(?:Assert|assert|expect|should|verify)(?:\.\w+\s*\(|\()/;

/**
 * Assertion calls left behind in comments inside one source's declarations.
 * Only comment-led lines are read, so text that merely resembles a comment
 * inside a fixture string cannot trigger the rule.
 */
function commentedAssertionFindings({
    source,
    declarations,
}: {
    source: TestReviewSource;
    declarations: readonly TestDeclaration[];
}): TestHygieneFinding[] {
    return declarations.flatMap((declaration): TestHygieneFinding[] => {
        const body = declaration.body;
        if (body === null) {
            return [];
        }
        return body.split("\n").flatMap((raw, offset) => {
            const trimmed = raw.trim();
            if (!COMMENT_LED.test(trimmed)) {
                return [];
            }
            const text = trimmed.replace(COMMENT_MARKER, "");
            if (!ASSERTION_CALL.test(text)) {
                return [];
            }
            return [
                {
                    rule: "commented-out-assertion",
                    file: source.path,
                    line: declaration.bodyLine + offset,
                    message: `commented-out assertion in test "${declaration.name}": "${text}" — the assertion never runs`,
                },
            ];
        });
    });
}

/**
 * Parameterised declarations the scanner found no data source for: the
 * runner executes zero cases and reports green.
 */
function theoryWithoutDataFindings({
    source,
    declarations,
}: {
    source: TestReviewSource;
    declarations: readonly TestDeclaration[];
}): TestHygieneFinding[] {
    return declarations.flatMap((declaration): TestHygieneFinding[] => {
        if (declaration.dataSourceMissing !== true) {
            return [];
        }
        return [
            {
                rule: "theory-without-data",
                file: source.path,
                line: declaration.line,
                message: `parameterised test declaration "${declaration.name}" names no data source: the runner executes zero cases`,
            },
        ];
    });
}

/**
 * A `[Property]` method returning `Property`: FsCheck.Xunit evaluates the law
 * itself and throws on a falsified case, so the framework is the assertion.
 */
function isPropertyReturningLaw(declaration: TestDeclaration): boolean {
    const returnType = declaration.returnType ?? "";
    const lastSegment = returnType.slice(returnType.lastIndexOf(".") + 1);
    return declaration.property === true && lastSegment === "Property";
}

/** Findings for declarations whose body makes no assertion at all. */
function noAssertionFindings({
    source,
    declarations,
}: {
    source: TestReviewSource;
    declarations: readonly TestDeclaration[];
}): TestHygieneFinding[] {
    return declarations.flatMap((declaration): TestHygieneFinding[] => {
        const body = declaration.maskedBody;
        if (
            body === null ||
            declaration.skipped ||
            isPropertyReturningLaw(declaration) ||
            ASSERTION_CALLS[declaration.framework].some((pattern) =>
                pattern.test(body),
            )
        ) {
            return [];
        }
        return [
            {
                rule: "no-assertions",
                file: source.path,
                line: declaration.line,
                message: `test declaration "${declaration.name}" contains no assertion call: it cannot fail for any input`,
            },
        ];
    });
}

/**
 * Async assertion calls that execute only when awaited or returned. The call
 * shape (`<` or `(`) keeps a regex literal or fixture string naming the
 * assertion from triggering the rule.
 */
const ASYNC_ASSERTION = /\b(?:ThrowsAsync|ThrowAsync)\s*[<(]|\.rejects\b/g;

/**
 * Moq configuration calls, including the generic and protected shapes such as
 * `Protected().Setup<Task<HttpResponseMessage>>(...)`. `ThrowsAsync`/
 * `ThrowAsync` chained to one of these arranges mock behaviour; it is not an
 * assertion and is never awaited.
 */
const MOQ_CONFIGURATION =
    /\.(?:Setup|SetupSet|SetupSequence)\s*(?:<[^(]*>\s*)?\(/u;

/** Start of the statement containing `index`: after the last statement end. */
function statementStart(body: string, index: number): number {
    return (
        Math.max(
            body.lastIndexOf(";", index - 1),
            body.lastIndexOf("{", index - 1),
            body.lastIndexOf("}", index - 1),
        ) + 1
    );
}

/** End of the statement containing `index`, including its semicolon. */
function statementEnd(body: string, index: number): number {
    const end = body.indexOf(";", index);
    return end === -1 ? body.length : end + 1;
}

/** Collapse whitespace and cap length, so evidence stays one readable line. */
function collapse(text: string, cap = 100): string {
    const collapsed = text.replace(/\s+/gu, " ").trim();
    return collapsed.length > cap ? `${collapsed.slice(0, cap)}...` : collapsed;
}

/**
 * Async assertion statements that are neither awaited nor returned, so the
 * assertion never executes. Expression-arrow bodies return implicitly, which
 * the runner awaits, so only block bodies are read.
 */
function unawaitedAssertionFindings({
    source,
    declarations,
}: {
    source: TestReviewSource;
    declarations: readonly TestDeclaration[];
}): TestHygieneFinding[] {
    return declarations.flatMap((declaration): TestHygieneFinding[] => {
        const body = declaration.maskedBody;
        // A delimited block body starts at its brace; an arrow expression
        // starts at its first token and returns implicitly.
        if (!body?.startsWith("{")) {
            return [];
        }
        // The mask blanks literals in place, so the raw body shares its
        // offsets: quote the original when the message needs to be readable.
        const raw = declaration.body ?? body;
        return [...body.matchAll(ASYNC_ASSERTION)].flatMap(
            (match): TestHygieneFinding[] => {
                const index = match.index!;
                const start = statementStart(body, index);
                const prefix = body.slice(start, index);
                // A ThrowsAsync/ThrowAsync chained to a Moq setup call is mock
                // configuration, not an assertion.
                if (
                    /ThrowsAsync|ThrowAsync/u.test(match[0]) &&
                    MOQ_CONFIGURATION.test(prefix)
                ) {
                    return [];
                }
                if (
                    /(?:^|[^A-Za-z0-9_$])await\b/u.test(prefix) ||
                    /\breturn\b/u.test(prefix)
                ) {
                    return [];
                }
                return [
                    {
                        rule: "unawaited-async-assertion",
                        file: source.path,
                        line: lineInBody({
                            body,
                            bodyLine: declaration.bodyLine,
                            index,
                        }),
                        message: `unawaited async assertion in test "${declaration.name}": "${collapse(raw.slice(start, statementEnd(body, index)))}" — it never runs unless awaited or returned`,
                    },
                ];
            },
        );
    });
}

/** A catch clause with its block. A promise `.catch(` does not match. */
const CATCH_OPEN = /\b(?<!\.)catch\s*(?:(?:\([^)]*\))\s*)?\{/g;

/**
 * Index of the bracket closing the one at `open`, or the last index when the
 * body is unbalanced. Only the bracket kind at `open` is matched; the text is
 * already masked, so a bracket inside a string cannot close the block.
 */
function matchingClose(text: string, open: number): number {
    const opener = text[open] ?? "";
    const closer = opener === "{" ? "}" : ")";
    let depth = 0;
    for (let index = open; index < text.length; index++) {
        if (text[index] === opener) {
            depth++;
        } else if (text[index] === closer) {
            depth--;
            if (depth === 0) {
                return index;
            }
        }
    }
    return text.length - 1;
}

/** Index of the bracket opening the block closed at `close`, or `-1`. */
function matchingOpen(text: string, close: number): number {
    const closer = text[close] ?? "";
    const opener = closer === "}" ? "{" : ")";
    let depth = 0;
    for (let index = close; index >= 0; index--) {
        if (text[index] === closer) {
            depth++;
        } else if (text[index] === opener) {
            depth--;
            if (depth === 0) {
                return index;
            }
        }
    }
    return -1;
}

/**
 * Whether a catch body only assigns flags and a later assertion reads one.
 * The documented flag-then-assert exception: a lexical read, not a parser's.
 */
function flagThenAssert({
    contents,
    after,
}: {
    contents: string;
    after: string;
}): boolean {
    if (!ASSERTION_VERB.test(after)) {
        return false;
    }
    return [
        ...contents.matchAll(/(?<![\w$])([A-Za-z_$][\w$]*)\s*=(?!=)/gu),
    ].some((match) =>
        new RegExp(identifierPattern(match[1]!), "u").test(after),
    );
}

/**
 * Catch blocks that neither assert nor rethrow: the test passes when anything
 * throws, including the wrong exception.
 */
function swallowedExceptionFindings({
    source,
    declarations,
}: {
    source: TestReviewSource;
    declarations: readonly TestDeclaration[];
}): TestHygieneFinding[] {
    return declarations.flatMap((declaration): TestHygieneFinding[] => {
        const body = declaration.maskedBody;
        if (body === null) {
            return [];
        }
        return [...body.matchAll(CATCH_OPEN)].flatMap(
            (match): TestHygieneFinding[] => {
                const index = match.index!;
                const open = index + match[0].length - 1;
                const close = matchingClose(body, open);
                const contents = body.slice(open + 1, close);
                if (
                    ASSERTION_VERB.test(contents) ||
                    /\bthrow\b/u.test(contents) ||
                    flagThenAssert({ contents, after: body.slice(close + 1) })
                ) {
                    return [];
                }
                return [
                    {
                        rule: "swallowed-exception",
                        file: source.path,
                        line: lineInBody({
                            body,
                            bodyLine: declaration.bodyLine,
                            index,
                        }),
                        message: `swallowed exception in test "${declaration.name}": "${collapse((declaration.body ?? body).slice(index, index + match[0].length).replace(/\{$/u, ""))}" neither asserts nor rethrows, so the test passes when anything throws`,
                    },
                ];
            },
        );
    });
}

/** Name fragments that mark an environment variable as credential-like. */
const SECRET_NAME =
    /(?:token|secret|password|passwd|api[_-]?key|apikey|credential|authoriz(?:ation|ed))|auth(?!or)/iu;

/** Findings for an OpenCollection request file. */
function collectionFindings(source: TestReviewSource): TestHygieneFinding[] {
    const request = readCollectionRequest({
        path: source.path,
        content: source.content,
    });
    if (request === null) {
        return [];
    }
    const findings: TestHygieneFinding[] = [];
    if (!request.hasAssertions && !request.hasTestsScript) {
        findings.push({
            rule: "no-tests",
            file: source.path,
            line: 1,
            message: `OpenCollection request "${request.name}" declares no assertions and no tests script: nothing checks the response`,
        });
    }
    if (request.url !== null) {
        findings.push({
            rule: "hardcoded-host",
            file: source.path,
            line: request.url.line,
            message: `OpenCollection request "${request.name}" pins a literal scheme and host: "${request.url.text}" — use a variable so the request runs against any environment`,
        });
    }
    if (request.credential !== null) {
        findings.push({
            rule: "plaintext-credential",
            file: source.path,
            line: request.credential.line,
            message: `OpenCollection request "${request.name}" carries a literal credential: "${request.credential.text}" — the value is withheld; use an environment variable`,
        });
    }
    return findings;
}

/** Findings for an OpenCollection environment file. */
function environmentFindings(source: TestReviewSource): TestHygieneFinding[] {
    if (!isEnvironmentPath(source.path)) {
        return [];
    }
    return readEnvironmentVariables(source.content).flatMap(
        (variable): TestHygieneFinding[] => {
            if (
                !SECRET_NAME.test(variable.name) ||
                variable.secret ||
                variable.value === "" ||
                variable.value.startsWith("{{")
            ) {
                return [];
            }
            return [
                {
                    rule: "unlabelled-secret-var",
                    file: source.path,
                    line: variable.line,
                    message: `environment variable "${variable.name}" holds a literal value and is not marked secret: true, so the value is committed`,
                },
            ];
        },
    );
}

/** One phase a structure label can name. */
type PhaseLabel = "arrange" | "act" | "assert";

/** Phase labels in canonical order, for evidence text. */
const PHASE_LABELS: readonly PhaseLabel[] = ["arrange", "act", "assert"];

/**
 * A comment line, capturing the label text after the comment marker. The
 * capture takes the raw remainder; the phase-word scan works from word
 * boundaries, so leading whitespace is inert.
 */
const COMMENT_LINE = /^[ \t]*(?:\/\/|#(?:region )?|\/\*|\*|--)(.*)$/;

/** A phase word inside a comment's label text. Stateful: reset per line. */
const PHASE_WORD = /\b(arrange|act|assert)\b/gi;

/**
 * What may follow a phase word for it to name a phase: a joiner (`&`, `/`,
 * `,`, `+`, `and`), a dash, a colon, a trailing block-comment close, or the
 * end of the comment. A dot (`Assert.Equal`) or prose (`Arrange the folder`)
 * does not.
 */
const PHASE_FOLLOWER = /^[ \t]*(?:\*\/[ \t]*)?(?:[&/,+]|and\b|[:—–-]|$)/i;

/** One body line's phase labels. */
interface PhaseEntry {
    /** 0-based line index inside the declaration body. */
    readonly lineIndex: number;
    readonly labels: ReadonlySet<PhaseLabel>;
}

/**
 * The phase labels each comment line of the body names, in body order.
 * Strings are masked with comments kept, so a label quoted inside a fixture
 * is data, not a phase, and an apostrophe in prose cannot open a literal.
 */
function labelLines(body: string): PhaseEntry[] {
    const lines = maskTestSource(body, { comments: "keep" }).split("\n");
    const entries: PhaseEntry[] = [];
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
        const text = COMMENT_LINE.exec(lines[lineIndex] ?? "")?.[1];
        if (text === undefined) {
            continue;
        }
        PHASE_WORD.lastIndex = 0;
        const labels = new Set<PhaseLabel>();
        for (const word of text.matchAll(PHASE_WORD)) {
            const after = text.slice((word.index ?? 0) + word[0].length);
            if (PHASE_FOLLOWER.test(after)) {
                labels.add((word[1] ?? "").toLowerCase() as PhaseLabel);
            }
        }
        if (labels.size > 0) {
            entries.push({ lineIndex, labels });
        }
    }
    return entries;
}

/**
 * Whether a masked body line holds a real statement. The block's own opening
 * brace is a delimiter, not a statement.
 */
function isStatementLine(line: string): boolean {
    const trimmed = line.trim();
    return trimmed !== "" && trimmed !== "{";
}

/*
 * Count depth-0 statements in a masked region: a semicolon outside every
 * bracket. Paren and bracket depth keeps `for (;;)` headers and nested
 * lambdas above zero, so only statements of the region itself count.
 *
 * ponytail: counting `;` reads no language whose statements end in a
 * newline — Python and Go bodies count 0 and never fire. The upgrade path is a
 * per-language statement splitter.
 */
function topLevelStatements(slice: string): number {
    let depth = 0;
    let count = 0;
    for (const character of slice) {
        if (character === "{" || character === "(" || character === "[") {
            depth++;
        } else if (
            character === "}" ||
            character === ")" ||
            character === "]"
        ) {
            depth = Math.max(0, depth - 1);
        } else if (character === ";" && depth === 0) {
            count++;
        }
    }
    return count;
}

/** A label line's phases, capitalised and joined for evidence text. */
function regionName(labels: ReadonlySet<PhaseLabel>): string {
    return PHASE_LABELS.filter((label) => labels.has(label))
        .map((label) => label.charAt(0).toUpperCase() + label.slice(1))
        .join(" & ");
}

/** All phases the body's label comments name. */
function phasesFound(entries: readonly PhaseEntry[]): Set<PhaseLabel> {
    const found = new Set<PhaseLabel>();
    for (const entry of entries) {
        for (const label of entry.labels) {
            found.add(label);
        }
    }
    return found;
}

/**
 * The missing-structure lead, or `null` when the body is structured: act and
 * assert both labelled — separately or combined — and arrange labelled or
 * unpreceded by any statement. A fabricated empty `// Arrange` names a phase
 * that does not exist, so a no-arrangement test is never asked for one.
 */
function missingStructureFinding(
    declaration: TestDeclaration,
    entries: readonly PhaseEntry[],
    found: ReadonlySet<PhaseLabel>,
): TestHygieneFinding | null {
    const firstLabelLine = entries[0]?.lineIndex;
    const statementsBefore = (declaration.maskedBody ?? "")
        .split("\n")
        .slice(0, firstLabelLine)
        .some(isStatementLine);

    if (
        found.has("act") &&
        found.has("assert") &&
        (found.has("arrange") || !statementsBefore)
    ) {
        return null;
    }

    const present = PHASE_LABELS.filter((label) => found.has(label));
    const evidence =
        present.length === 0 ? "found: none" : `found: ${present.join(", ")}`;
    const assertOnly =
        present.length === 1 && present[0] === "assert"
            ? ` — an assert-only body may label it "// Act & Assert"`
            : "";
    return {
        rule: "missing-structure",
        file: declaration.path,
        line: declaration.line,
        message: `test "${declaration.name}" has incomplete phase structure (${evidence}): Act and Assert must be labelled, and Arrange only when statements precede the first label${assertOnly}`,
    };
}

/**
 * The multi-statement-act lead for the first act-bearing region — from its
 * label to the next label or the body's end — or `null` when the region holds
 * one statement or cannot be read. A second depth-0 statement means more than
 * one outcome is pinned, or an act and an assert share a label.
 */
function multiStatementActFinding(
    declaration: TestDeclaration,
    entries: readonly PhaseEntry[],
): TestHygieneFinding | null {
    const actIndex = entries.findIndex((entry) => entry.labels.has("act"));
    const actEntry = entries[actIndex];
    if (actEntry === undefined || declaration.maskedBody === null) {
        return null;
    }
    const regionEnd = entries[actIndex + 1]?.lineIndex;
    const region = declaration.maskedBody
        .split("\n")
        .slice(actEntry.lineIndex + 1, regionEnd)
        .join("\n");
    const statements = topLevelStatements(region);
    if (statements <= 1) {
        return null;
    }
    return {
        rule: "multi-statement-act",
        file: declaration.path,
        line: declaration.bodyLine + actEntry.lineIndex,
        message: `test "${declaration.name}" act region (region: ${regionName(actEntry.labels)}; statements: ${statements}) holds more than one depth-0 statement: one statement is the expected shape — for a mutable call under "// Act & Assert", label the call "// Act" and its assertions "// Assert"`,
    };
}

/** A conditional block that can hold an assertion. */
const CONDITIONAL_OPEN = /\bif\s*\([^)]*\)\s*\{/g;

/** A braceless conditional whose body is an assertion. */
const CONDITIONAL_BARE_CALL =
    /\bif\s*\([^)]*\)\s*(?=(?:Assert|Assertions|assert|expect|Should)[.(])/g;

/** The Python one-liner: `if cond: assert ...`. */
const CONDITIONAL_BARE_PYTHON = /\bif\b[^:{]*:[ \t]*(?=assert\b)/g;

/** A loop block that can hold an assertion. */
const LOOP_OPEN = /\b(?:for|foreach|while)\s*\([^)]*\)\s*\{/g;

/** A call whose callback can hold an assertion. */
const FOR_EACH_CALL = /\.forEach\s*\(/g;

/** An `else` clause with a block. */
const ELSE_BLOCK = /\belse\s*\{/g;

/** A braceless `else` whose statement is an assertion. */
const ELSE_BARE =
    /\belse\b(?!\s*if\b)\s*(?=(?:Assert|Assertions|assert|expect|Should)[.(])/g;

/**
 * Boolean assertion calls whose operand can join two conditions. The
 * capital-`A` `Assert.` family is the assertion framework's own class; any
 * other receiver (`fc.assert`, `t.assert`) is treated as a wrapper and stays
 * silent.
 */
const BOOLEAN_ASSERTION =
    /\b(?:Assert\.(?:True|IsTrue|False|IsFalse|That)|(?<![\w$.])(?:assert(?:\.ok)?|assertTrue|assertFalse))\s*\(/g;

/**
 * The receiver immediately before a `.forEach` match, so evidence names the
 * call: `items.forEach(`.
 */
function receiverBefore(body: string, start: number): string {
    let index = start;
    while (index > 0 && /[A-Za-z0-9_$.]/.test(body[index - 1] ?? "")) {
        index--;
    }
    return body.slice(index, start);
}

/** A block header without its opening brace, so evidence reads `if (x)`. */
function headerText(text: string): string {
    const trimmed = text.trimEnd();
    return trimmed.endsWith("{") ? trimmed.slice(0, -1).trimEnd() : trimmed;
}

/** Whether the branch immediately before `else` also holds an assertion. */
function previousBranchAsserts(body: string, elseIndex: number): boolean {
    let before = elseIndex - 1;
    while (before >= 0 && /\s/.test(body[before] ?? "")) {
        before--;
    }
    if (body[before] === "}") {
        const open = matchingOpen(body, before);
        return open >= 0 && ASSERTION_VERB.test(body.slice(open + 1, before));
    }
    if (body[before] === ";") {
        const statement = body.slice(statementStart(body, before), before + 1);
        return /^\s*if\s*\(/.test(statement) && ASSERTION_VERB.test(statement);
    }
    return false;
}

/** Matches of a block-opening pattern whose bracket-matched block asserts. */
function assertionBlocks({
    body,
    pattern,
    evidenceOf,
}: {
    body: string;
    pattern: RegExp;
    evidenceOf: (body: string, index: number, matchText: string) => string;
}): Array<{ index: number; evidence: string }> {
    return [...body.matchAll(pattern)].flatMap((match) => {
        const index = match.index!;
        const open = index + match[0].length - 1;
        const close = matchingClose(body, open);
        if (!ASSERTION_VERB.test(body.slice(open + 1, close))) {
            return [];
        }
        return [{ index, evidence: evidenceOf(body, index, match[0]) }];
    });
}

/** One finding for a matched assertion shape inside a block. */
function assertionFinding({
    declaration,
    body,
    rule,
    match,
    message,
}: {
    declaration: TestDeclaration;
    body: string;
    rule: SuppressibleRule;
    match: { index: number; evidence: string };
    message: (evidence: string) => string;
}): TestHygieneFinding {
    return {
        rule,
        file: declaration.path,
        line: lineInBody({
            body,
            bodyLine: declaration.bodyLine,
            index: match.index,
        }),
        message: message(match.evidence),
    };
}

/** Assertions inside a conditional block or a braceless guard. */
function conditionalAssertionFindings({
    entries,
}: {
    entries: readonly ReviewedDeclaration[];
}): TestHygieneFinding[] {
    return entries.flatMap(
        ({ declaration, suppressed }): TestHygieneFinding[] => {
            const body = declaration.maskedBody;
            if (body === null || suppressed.has("conditional-assertion")) {
                return [];
            }
            const blocks = assertionBlocks({
                body,
                pattern: CONDITIONAL_OPEN,
                evidenceOf: (_body, _index, text) => headerText(text),
            });
            const bare = [
                CONDITIONAL_BARE_CALL,
                CONDITIONAL_BARE_PYTHON,
            ].flatMap((pattern) =>
                [...body.matchAll(pattern)].map((match) => ({
                    index: match.index!,
                    evidence: headerText(match[0]),
                })),
            );
            return [...blocks, ...bare].map((match) =>
                assertionFinding({
                    declaration,
                    body,
                    rule: "conditional-assertion",
                    match,
                    message: (evidence) =>
                        `assertion guarded by a conditional in test "${declaration.name}": "${collapse(evidence)}" — it may never run, let alone fail`,
                }),
            );
        },
    );
}

/** Assertions inside a loop body or a forEach callback. */
function loopAssertionFindings({
    entries,
}: {
    entries: readonly ReviewedDeclaration[];
}): TestHygieneFinding[] {
    return entries.flatMap(
        ({ declaration, suppressed }): TestHygieneFinding[] => {
            const body = declaration.maskedBody;
            if (body === null || suppressed.has("assertion-in-loop")) {
                return [];
            }
            const loops = assertionBlocks({
                body,
                pattern: LOOP_OPEN,
                evidenceOf: (_body, _index, text) => headerText(text),
            });
            const callbacks = assertionBlocks({
                body,
                pattern: FOR_EACH_CALL,
                evidenceOf: (text, index) =>
                    `${receiverBefore(text, index)}.forEach(`,
            });
            return [...loops, ...callbacks].map((match) =>
                assertionFinding({
                    declaration,
                    body,
                    rule: "assertion-in-loop",
                    match,
                    message: (evidence) =>
                        `assertion inside a loop in test "${declaration.name}": "${collapse(evidence)}" — several cases reported as one test, only the first failure visible; split independent cases into separate tests, or keep one behaviour in the loop with a "Why use assertion-in-loop here:" note`,
                }),
            );
        },
    );
}

/** Assertions in an else branch: the outcome depends on the branch taken. */
function elseBranchFindings({
    entries,
}: {
    entries: readonly ReviewedDeclaration[];
}): TestHygieneFinding[] {
    return entries.flatMap(
        ({ declaration, suppressed }): TestHygieneFinding[] => {
            const body = declaration.maskedBody;
            if (body === null || suppressed.has("else-branch-assertion")) {
                return [];
            }
            const blocks = assertionBlocks({
                body,
                pattern: ELSE_BLOCK,
                evidenceOf: () => "",
            }).map((match) => ({
                ...match,
                evidence: previousBranchAsserts(body, match.index)
                    ? "both branches assert"
                    : "else branch asserts",
            }));
            const bare = [...body.matchAll(ELSE_BARE)].map((match) => ({
                index: match.index!,
                evidence: previousBranchAsserts(body, match.index!)
                    ? "both branches assert"
                    : "else branch asserts",
            }));
            return [...blocks, ...bare].map((match) =>
                assertionFinding({
                    declaration,
                    body,
                    rule: "else-branch-assertion",
                    match,
                    message: (evidence) =>
                        `asserting else branch in test "${declaration.name}": ${evidence} — a different outcome per branch should be parameterised or split`,
                }),
            );
        },
    );
}

/** Two conditions joined in one boolean assertion: one ambiguous failure. */
function compoundAssertionFindings({
    entries,
}: {
    entries: readonly ReviewedDeclaration[];
}): TestHygieneFinding[] {
    return entries.flatMap(
        ({ declaration, suppressed }): TestHygieneFinding[] => {
            const body = declaration.maskedBody;
            if (body === null || suppressed.has("compound-assertion")) {
                return [];
            }
            return [...body.matchAll(BOOLEAN_ASSERTION)].flatMap(
                (match): TestHygieneFinding[] => {
                    const index = match.index!;
                    const open = index + match[0].length - 1;
                    const close = matchingClose(body, open);
                    if (!/[&|]{2}/.test(body.slice(open + 1, close))) {
                        return [];
                    }
                    return [
                        {
                            rule: "compound-assertion",
                            file: declaration.path,
                            line: lineInBody({
                                body,
                                bodyLine: declaration.bodyLine,
                                index,
                            }),
                            message: `compound boolean assertion in test "${declaration.name}": "${collapse((declaration.body ?? body).slice(index, close + 1))}" — the failure message cannot say which condition broke`,
                        },
                    ];
                },
            );
        },
    );
}

/** One source's structure leads: phase coverage and the act region's shape. */
function structureFindings({
    entries,
}: {
    entries: readonly ReviewedDeclaration[];
}): TestHygieneFinding[] {
    return entries.flatMap(
        ({ declaration, suppressed }): TestHygieneFinding[] => {
            // A delimited block is the only body a label can mark.
            if (
                declaration.body === null ||
                declaration.maskedBody === null ||
                !declaration.body.startsWith("{")
            ) {
                return [];
            }
            // A statement-free body has no phases to label; a missing
            // assertion is `no-assertions`' finding, not a structure fault.
            const inner = declaration.maskedBody.slice(1, -1);
            if (!inner.split("\n").some((line) => line.trim() !== "")) {
                return [];
            }
            const labels = labelLines(declaration.body);
            const found = phasesFound(labels);
            return [
                suppressed.has("missing-structure")
                    ? null
                    : missingStructureFinding(declaration, labels, found),
                suppressed.has("multi-statement-act")
                    ? null
                    : multiStatementActFinding(declaration, labels),
            ].filter(
                (finding): finding is TestHygieneFinding => finding !== null,
            );
        },
    );
}

/** All findings from one source, in line order. */
/** A temp directory created directly in a JavaScript test. */
const TEMP_CREATE = /\bmkdtemp(?:Sync)?\s*\(/u;

/** A cleanup call that can remove a temp directory. */
const TEMP_CLEANUP =
    /\b(?:rm|rmSync|unlink|unlinkSync|rmdir|rmdirSync|remove|removeSync|cleanupTempDirs)\s*\(/u;

/** A cleanup scoped to the test itself (`t.after`, `test.after`, `this.after`). */
const TEST_SCOPED_CLEANUP = /\b(?:t|test|this)\.after\s*\(/u;

/** A file-level after hook; `afterEach` is prompt and deliberately excluded. */
const SUITE_AFTER = /(?<!\.)\b(?:after|afterAll)\s*\(/gu;

/** A prompt per-test hook; its body must remove the root to count. */
const AFTER_EACH = /\bafterEach\s*\(/gu;

const OPEN_BRACKETS = "([{";
const CLOSE_BRACKETS = ")]}";

/** The closing bracket index for the bracket at `open`, or the text's end. */
function closeOf(text: string, open: number): number {
    let depth = 0;
    for (let index = open; index < text.length; index += 1) {
        const character = text[index]!;
        if (OPEN_BRACKETS.includes(character)) {
            depth += 1;
        } else if (CLOSE_BRACKETS.includes(character)) {
            depth -= 1;
            if (depth === 0) {
                return index;
            }
        }
    }
    return text.length;
}

/** A top-level function declaration head. */
const TOP_LEVEL_FUNCTION =
    /(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/uy;

/** A top-level arrow-function declaration head, through the `=`. */
const TOP_LEVEL_ARROW =
    /(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?/uy;

/** An arrow parameter list, optional return type and `=>`. */
const ARROW_TAIL = /(?:\([^)]*\)|[\w$]+)\s*(?::[^=]+)?=>\s*/uy;

/** The end of an expression-bodied arrow declaration, at depth zero. */
function expressionArrowEnd({
    masked,
    start,
}: {
    masked: string;
    start: number;
}): number {
    let depth = 0;
    for (let index = start; index < masked.length; index += 1) {
        const character = masked[index]!;
        if (OPEN_BRACKETS.includes(character)) {
            depth += 1;
        } else if (CLOSE_BRACKETS.includes(character)) {
            depth -= 1;
        } else if (depth === 0 && (character === ";" || character === "\n")) {
            return index;
        }
    }
    return masked.length;
}

/** One top-level declaration's body at `index`, or null when it has none. */
function declarationBodyAt({
    masked,
    index,
}: {
    masked: string;
    index: number;
}): { readonly name: string; readonly body: string } | null {
    TOP_LEVEL_FUNCTION.lastIndex = index;
    const fn = TOP_LEVEL_FUNCTION.exec(masked);
    if (fn !== null) {
        const name = fn[1]!;
        const openParen = index + fn[0].length - 1;
        const closeParen = closeOf(masked, openParen);
        const openBrace = masked.indexOf("{", closeParen + 1);
        const semicolon = masked.indexOf(";", closeParen + 1);
        if (openBrace === -1 || (semicolon !== -1 && semicolon < openBrace)) {
            return null;
        }
        return {
            name,
            body: masked.slice(openBrace, closeOf(masked, openBrace) + 1),
        };
    }
    TOP_LEVEL_ARROW.lastIndex = index;
    const arrow = TOP_LEVEL_ARROW.exec(masked);
    if (arrow === null) {
        return null;
    }
    ARROW_TAIL.lastIndex = index + arrow[0].length;
    const tail = ARROW_TAIL.exec(masked);
    if (tail === null) {
        return null;
    }
    const bodyStart = index + arrow[0].length + tail[0].length;
    if (masked[bodyStart] === "{") {
        return {
            name: arrow[1]!,
            body: masked.slice(bodyStart, closeOf(masked, bodyStart) + 1),
        };
    }
    return {
        name: arrow[1]!,
        body: masked.slice(
            bodyStart,
            expressionArrowEnd({ masked, start: bodyStart }),
        ),
    };
}

/** True when a helper body creates a temp directory without cleaning it. */
function isTempCreatingHelper(body: string): boolean {
    return (
        TEMP_CREATE.test(body) &&
        !TEMP_CLEANUP.test(body) &&
        !TEST_SCOPED_CLEANUP.test(body)
    );
}

/** The name of a temp-creating helper declared at `index`, or null. */
function tempHelperNameAt({
    masked,
    index,
}: {
    masked: string;
    index: number;
}): string | null {
    const declaration = declarationBodyAt({ masked, index });
    if (declaration === null || !isTempCreatingHelper(declaration.body)) {
        return null;
    }
    return declaration.name;
}

/**
 * Same-file top-level helpers whose body creates a temp directory without
 * cleaning it itself. An imported helper, a nested declaration, or a helper
 * that calls a cleanup or registers `t.after` is unread.
 */
function tempCreatingHelpers(masked: string): string[] {
    const helpers: string[] = [];
    let depth = 0;
    for (let index = 0; index < masked.length; index += 1) {
        const character = masked[index]!;
        if (character === "{") {
            depth += 1;
            continue;
        }
        if (character === "}") {
            depth = Math.max(0, depth - 1);
            continue;
        }
        if (depth !== 0 || !"efca".includes(character)) {
            continue;
        }
        const name = tempHelperNameAt({ masked, index });
        if (name !== null) {
            helpers.push(name);
        }
    }
    return helpers;
}

/** True when any hook matching `hook` contains a cleanup call. */
function hookCleans(masked: string, hook: RegExp): boolean {
    for (const match of masked.matchAll(hook)) {
        const open = masked.indexOf("(", match.index ?? 0);
        if (open === -1) {
            continue;
        }
        const body = masked.slice(open + 1, closeOf(masked, open));
        if (TEMP_CLEANUP.test(body)) {
            return true;
        }
    }
    return false;
}

/** True when a file-level after hook contains a cleanup call. */
function suiteAfterCleans(masked: string): boolean {
    return hookCleans(masked, SUITE_AFTER);
}

/**
 * Declarations that create a temp directory directly and provide no prompt
 * cleanup: no removal in the body and no test-scoped `after` registration.
 * A why-note naming `rule` silences its declaration.
 */
function leakingTempDeclarations(
    entries: readonly ReviewedDeclaration[],
    rule: SuppressibleRule,
    helpers: readonly string[],
): ReviewedDeclaration[] {
    const helperCalls = helpers.map(
        (name) => new RegExp(String.raw`${identifierPattern(name)}\s*\(`, "u"),
    );
    return entries.filter(({ declaration, suppressed }) => {
        if (suppressed.has(rule)) {
            return false;
        }
        const body = declaration.maskedBody;
        return (
            body !== null &&
            (TEMP_CREATE.test(body) ||
                helperCalls.some((helperCall) => helperCall.test(body))) &&
            !TEMP_CLEANUP.test(body) &&
            !TEST_SCOPED_CLEANUP.test(body)
        );
    });
}

/**
 * A test that creates a temp directory and leaves cleanup to a file-level
 * `after()`/`afterAll()` hook leaks it until the suite ends when the test
 * fails. A test-scoped cleanup (try/finally, `t.after`) is silent; so is a
 * temp root the suite intentionally shares, an imported or nested helper, and
 * a same-file helper whose own body cleans up.
 */
function tempCleanupFindings({
    source,
    entries,
    masked,
}: {
    source: TestReviewSource;
    entries: readonly ReviewedDeclaration[];
    masked: string;
}): TestHygieneFinding[] {
    if (!suiteAfterCleans(masked)) {
        return [];
    }
    return leakingTempDeclarations(
        entries,
        "temp-cleanup-after",
        tempCreatingHelpers(masked),
    ).map(({ declaration }) => ({
        rule: "temp-cleanup-after" as const,
        file: source.path,
        line: declaration.line,
        message: `temp directory created in "${declaration.name}" is cleaned only in a file-level after() hook: a failing test leaks it until the suite ends — clean it in the test (try/finally or t.after)`,
    }));
}

/**
 * A test that creates a temp directory with no prompt cleanup anywhere leaks it
 * until the process ends. A `try/finally` removal, a `t.after` registered
 * inside the test, or an `afterEach` that removes the root is silent. The
 * after-only shape is `temp-cleanup-after`; a file-level after hook that cleans
 * keeps this rule silent, and the shared-root why-note and single-hop helper
 * trace are the same.
 */
function tempCleanupMissingFindings({
    source,
    entries,
    masked,
}: {
    source: TestReviewSource;
    entries: readonly ReviewedDeclaration[];
    masked: string;
}): TestHygieneFinding[] {
    if (suiteAfterCleans(masked) || hookCleans(masked, AFTER_EACH)) {
        return [];
    }
    return leakingTempDeclarations(
        entries,
        "temp-cleanup-missing",
        tempCreatingHelpers(masked),
    ).map(({ declaration }) => ({
        rule: "temp-cleanup-missing" as const,
        file: source.path,
        line: declaration.line,
        message: `temp directory created in "${declaration.name}" has no prompt cleanup: a failing test leaks it until the process ends — remove it in the test (try/finally or t.after) or in an afterEach; an imported helper or a same-file helper beyond the one-hop trace is the ceiling, so record it with a why-note above the test`,
    }));
}

function sourceFindings(source: TestReviewSource): TestHygieneFinding[] {
    const masked = maskTestSource(source.content);
    const declarations = scanTestDeclarations({
        path: source.path,
        content: source.content,
    });
    const suppressions = declarations.map((declaration) =>
        readSuppressions({ source, line: commentAnchor(declaration) }),
    );
    const entries: ReviewedDeclaration[] = declarations.map(
        (declaration, index) => ({
            declaration,
            suppressed: suppressions[index]?.suppressed ?? new Set(),
        }),
    );
    return [
        ...collectionFindings(source),
        ...environmentFindings(source),
        ...matchFindings({
            source,
            masked,
            rule: "focused-test",
            pattern: FOCUSED_TEST,
            message: (marker) =>
                `focused test declaration "${marker}": every other test in the suite is skipped`,
        }),
        ...matchFindings({
            source,
            masked,
            rule: "focused-suite",
            pattern: FOCUSED_SUITE,
            message: (marker) =>
                `focused suite declaration "${marker}": every other suite in the file is skipped`,
        }),
        ...skippedFindings({ source, declarations }),
        ...theoryWithoutDataFindings({ source, declarations }),
        ...tautologyFindings({ source, declarations }),
        ...commentedAssertionFindings({ source, declarations }),
        ...noAssertionFindings({ source, declarations }),
        ...unawaitedAssertionFindings({ source, declarations }),
        ...swallowedExceptionFindings({ source, declarations }),
        ...suppressions.flatMap((entry) => entry.faults),
        ...structureFindings({ entries }),
        ...conditionalAssertionFindings({ entries }),
        ...loopAssertionFindings({ entries }),
        ...elseBranchFindings({ entries }),
        ...compoundAssertionFindings({ entries }),
        ...determinismFindings({ source, entries }),
        ...propertySeedFindings({ source, masked, entries }),
        ...canaryFindings({ source, entries }),
        ...typeScriptCanaryFindings({ source, entries }),
        ...canaryShapeFindings({ source, entries }),
        ...typeScriptCanaryShapeFindings({ source, entries, masked }),
        ...misplacedPropertyFindings({ source, entries }),
        ...unregisteredArbitraryFindings({ source, masked, entries }),
        ...unnamedGeneratorFindings({ source, entries }),
        ...oneLawFindings({ source, entries }),
        ...docblockFindings({ source, entries }),
        ...csharpDocblockFindings({ source, masked, entries }),
        ...generatorDocblockFindings({ source, masked }),
        ...filteredGeneratorFindings({ source, masked }),
        ...samplingFindings({ source, masked, entries }),
        ...clauseNameFindings({ source, masked, entries }),
        ...typeScriptClauseNameFindings({ source, masked, entries }),
        ...canaryClauseCoverageFindings({ source, masked, entries }),
        ...typeScriptCanaryClauseCoverageFindings({
            source,
            masked,
            entries,
        }),
        ...canaryControlRowFindings({ source, masked, entries }),
        ...typeScriptCanaryControlRowFindings({
            source,
            entries,
            masked,
        }),
        ...propertyTriggerFindings({ source, masked, entries }),
        ...tempCleanupFindings({ source, entries, masked }),
        ...tempCleanupMissingFindings({ source, entries, masked }),
    ];
}

/** Deterministic code-unit ordering (never the ambient locale). */
function compareFindings(
    left: TestHygieneFinding,
    right: TestHygieneFinding,
): number {
    if (left.file !== right.file) {
        return left.file < right.file ? -1 : 1;
    }
    if (left.line !== right.line) {
        return left.line - right.line;
    }
    if (left.rule === right.rule) {
        return 0;
    }
    return left.rule < right.rule ? -1 : 1;
}

/**
 * Run the rule set over the named sources.
 *
 * @param sources Files to read, already read from disk by the caller.
 * @returns Findings ordered by file, line and rule; the first property-shape
 *   finding per file also names the expected property-file shape.
 */
export function reviewTestSources(
    sources: readonly TestReviewSource[],
): TestHygieneFinding[] {
    return addPropertyShapeHints(
        sources
            .flatMap((source) => sourceFindings(source))
            .sort(compareFindings),
    );
}

/** The rule family whose first finding per file names the expected shape. */
const PROPERTY_SHAPE_RULES: ReadonlySet<string> = new Set([
    "property-docblock",
    "property-sampling-missing",
    "property-one-law",
]);

/** The expected property-file shape appended to the first finding in a file. */
const PROPERTY_SHAPE_HINT =
    " — expected property shape: a documented law (docblock), a named generator, a sampling test and a same-file canary";

/**
 * Append the expected property shape to the first `PROPERTY_SHAPE_RULES`
 * finding in each file, so a new property file reads the whole target shape
 * once rather than discovering one rule at a time.
 */
function addPropertyShapeHints(
    findings: readonly TestHygieneFinding[],
): TestHygieneFinding[] {
    const hinted = new Set<string>();
    return findings.map((finding) => {
        if (
            !PROPERTY_SHAPE_RULES.has(finding.rule) ||
            hinted.has(finding.file)
        ) {
            return finding;
        }
        hinted.add(finding.file);
        return {
            ...finding,
            message: `${finding.message}${PROPERTY_SHAPE_HINT}`,
        };
    });
}
