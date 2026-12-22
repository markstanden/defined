// core/test-review/declarations.mts — test declarations for the stacks the
// engine reads.
//
// The rules that read a test body need the declaration around it: its
// name, line, body and the skip/focus modifiers on its head. `scanTestDeclarations`
// dispatches by path: a JavaScript/TypeScript source is read by the JS scanner
// over offset-preserving masked source (core/test-review/mask.mts), a `.cs`
// source by the C# scanner. A declaration quoted inside a string or a comment
// is data, not a test. A JS file with no vitest, Jest or node:test marker is
// not a test file; a C# method with no test attribute block above it is not a
// test declaration and yields nothing. FsCheck's `[Property]` is a test
// attribute too — xUnit runs it through FsCheck.Xunit — so a property carries
// its enclosing class, its own attribute block and its return type; the
// property shape rules and the `no-assertions` exemption read those.
//
// Public surface:
//   scanTestDeclarations({ path, content }) — declarations in file order
//   lineAt({ content, index }) — the 1-based line holding an offset
//
// Deliberate ceiling (ponytail): a lexical scanner, not a parser. JS titles are
// classified by their first token, bodies by bracket matching, and a method
// named `it`/`test`/`specify` on an object is not a declaration. C# supports
// one level of generic arguments and requires at least one modifier on the
// method; attributes are read from the contiguous lines above the signature,
// with comment and doc lines walked over but never read as attributes. A class
// container is read from its head line and brace-matched, so a record with a
// semicolon body is not a container. NUnit's metadata `[Property("name", …)]`
// is excluded by its string first argument; its named-argument form is read as
// FsCheck — a why-note decides that ceiling. The mask is JavaScript-shaped, so
// C# verbatim/interpolated strings may end early. Upgrade to a parser if exotic
// styles ever earn the dependency.

import { escapeRegex } from "../regex-escape.mts";
import { createLineIndex, type LineIndex } from "./line-index.mts";
import { maskTestSource } from "./mask.mts";

/** The test frameworks the scanner recognises. */
export type TestFramework =
    "node-test" | "jest" | "vitest" | "xunit" | "nunit" | "mstest";

/** The class a C# test method is declared in. */
export interface TestContainer {
    /** The class name as declared. */
    readonly name: string;
    /** The attribute lines above the class head, joined; empty when none. */
    readonly attributes: string;
}

/** One JavaScript/TypeScript test declaration and the body it opens. */
export interface TestDeclaration {
    /** Repo-relative path of the source. */
    readonly path: string;
    /** 1-based line of the declaration head. */
    readonly line: number;
    /** The title as written, without its delimiters. */
    readonly name: string;
    /** The framework the file is written for. */
    readonly framework: TestFramework;
    /** Whether the head marks the declaration skipped. */
    readonly skipped: boolean;
    /** The skip marker as written, when the declaration is skipped. */
    readonly skipMarker?: string;
    /** The reason the framework records for a skip, when it records one. */
    readonly skipReason?: string;
    /** Whether the head marks the declaration focused (`.only`). */
    readonly focused: boolean;
    /** The focus marker as written, when the declaration is focused. */
    readonly focusMarker?: string;
    /**
     * Whether the declaration is parameterised but runs no cases: a C#
     * `[Theory]` with no data attribute, or an `it.each` table that is an empty
     * array literal.
     */
    readonly dataSourceMissing?: boolean;
    /** Static data rows in a table or loop, or undefined when unread. */
    readonly dataRowCount?: number;
    /** 1-based line of the loop or named-table declaration when it differs from the test. */
    readonly dataRowLine?: number;
    /** Whether the declaration is an FsCheck property. */
    readonly property?: boolean;
    /** The .NET return type as written, without modifiers. */
    readonly returnType?: string;
    /** The declaration's own attribute lines, joined; .NET only. */
    readonly attributes?: string;
    /** 1-based line the attribute block starts on, or the signature line; .NET only. */
    readonly attributeLine?: number;
    /** The enclosing class; .NET only, absent outside any class. */
    readonly container?: TestContainer;
    /** Raw body text, or `null` when the declaration has no delimited body. */
    readonly body: string | null;
    /** The body with strings and comments blanked, or `null`. */
    readonly maskedBody: string | null;
    /** 1-based line the body starts on (the brace or the first expression). */
    readonly bodyLine: number;
}

/** How a declaration head marks skipping or focus, if at all. */
interface ModifierFlags {
    readonly skipped: boolean;
    readonly focused: boolean;
    readonly skipMarker?: string;
    readonly focusMarker?: string;
}

/** A title the scanner read from one declaration. */
interface TitleShape {
    readonly name: string;
}

/** 1-based line number for a character offset. */
export function lineAt({
    content,
    index,
}: {
    content: string;
    index: number;
}): number {
    return createLineIndex({ content }).lineAt(index);
}

/**
 * Whether an offset is live code rather than a string, comment or regex
 * literal.
 *
 * `maskTestSource` blanks all three while preserving offsets, so a character
 * that changed between the source and its mask marks the offset as data.
 */
function inCode(content: string, masked: string, index: number): boolean {
    let offset = index;
    while (content[offset] === " " || content[offset] === "\t") {
        offset++;
    }
    return masked[offset] === content[offset];
}

/** Offset of the next non-whitespace character, or the end of the text. */
function skipWhitespace(text: string, from: number): number {
    let i = from;
    while (i < text.length && /\s/.test(text[i]!)) {
        i++;
    }
    return i;
}

/** Whether a character opens a bracket. */
function isOpener(char: string): boolean {
    return char === "(" || char === "[" || char === "{";
}

/** Whether a character closes a bracket. */
function isCloser(char: string): boolean {
    return char === ")" || char === "]" || char === "}";
}

/** A non-empty span from `start` to `end`, or `null` when empty. */
function nonEmptySpan(start: number, end: number): [number, number] | null {
    return end > start ? [start, end] : null;
}

/**
 * Index just past the closing quote that starts at `start`, honouring
 * backslash escapes. Returns `text.length` when the literal is unterminated.
 */
function quotedEnd(text: string, start: number, quote: string): number {
    let end = start + 1;
    while (end < text.length) {
        if (text[end] === "\\") {
            end += 2;
            continue;
        }
        end++;
        if (text[end - 1] === quote) {
            break;
        }
    }
    return end;
}

/** Brace-matched span for a block-bodied declaration, else `null`. */
function bodySpan(masked: string, from: number): [number, number] | null {
    const open = masked.indexOf("{", from);
    if (open === -1) {
        return null;
    }
    const semicolon = masked.indexOf(";", from);
    if (semicolon !== -1 && semicolon < open) {
        return null;
    }
    let depth = 0;
    for (let i = open; i < masked.length; i++) {
        if (masked[i] === "{") {
            depth++;
        } else if (masked[i] === "}") {
            depth--;
            if (depth === 0) {
                return [open, i + 1];
            }
        }
    }
    return null;
}

/**
 * Bracket-matched span for an expression-bodied arrow test.
 *
 * Starts after the `=>` and stops at the closing bracket of the `it(...)`
 * call, or at a top-level comma when the arrow is not the final argument (for
 * example a trailing timeout). Brackets inside masked strings, comments and
 * regex literals are blank, so the count cannot be fooled by them.
 *
 * ponytail: lexical delimiting, not a parser. The arrow window is bounded by
 * the caller; a nested arrow inside the expression is delimited by bracket
 * depth, not by syntax. Upgrade if exotic styles turn up.
 */
function expressionSpan(masked: string, from: number): [number, number] | null {
    const start = skipWhitespace(masked, from);
    const end = expressionEnd({ masked, start });
    return end === null ? null : nonEmptySpan(start, end);
}

/** One character's effect on bracket depth, and whether it ends the span. */
function spanStep({ char, depth }: { char: string; depth: number }): {
    depth: number;
    end: boolean;
} {
    if (isOpener(char)) {
        return { depth: depth + 1, end: false };
    }
    if (isCloser(char)) {
        return { depth: depth - 1, end: depth === 0 };
    }
    if (char === ",") {
        return { depth, end: depth === 0 };
    }
    return { depth, end: false };
}

/** The index of the top-level closer or comma ending an expression. */
function expressionEnd({
    masked,
    start,
}: {
    masked: string;
    start: number;
}): number | null {
    let depth = 0;
    for (let index = start; index < masked.length; index += 1) {
        const step = spanStep({ char: masked[index]!, depth });
        depth = step.depth;
        if (step.end) {
            return index;
        }
    }
    return null;
}

/** Body span for a JavaScript test: arrow expression first, brace otherwise. */
function javaScriptBodySpan(
    masked: string,
    index: number,
): [number, number] | null {
    const arrow = masked.indexOf("=>", index);
    if (arrow === -1 || arrow - index >= 500) {
        return bodySpan(masked, index);
    }
    return expressionSpan(masked, arrow + 2) ?? bodySpan(masked, arrow + 2);
}

/** Body text, masked text and the line the body starts on. */
function bodySlice(
    content: string,
    masked: string,
    span: [number, number] | null,
    declarationLine: number,
    lines: LineIndex,
): {
    readonly body: string | null;
    readonly maskedBody: string | null;
    readonly bodyLine: number;
} {
    if (span === null) {
        return { body: null, maskedBody: null, bodyLine: declarationLine };
    }
    return {
        body: content.slice(span[0], span[1]),
        maskedBody: masked.slice(span[0], span[1]),
        bodyLine: lines.lineAt(span[0]),
    };
}

/**
 * Offset where a title expression ends: the first top-level comma, or the
 * bracket that closes the declaration's argument list. Brackets inside the
 * expression are depth-counted on the masked text, so a call's own commas are
 * not boundaries and a comma inside a string cannot end the title.
 */
function titleExpressionEnd(masked: string, start: number): number {
    let depth = 0;
    let index = start;
    for (const char of masked.slice(start)) {
        if (isOpener(char)) {
            depth++;
        } else if (isCloser(char)) {
            if (depth === 0) {
                return index;
            }
            depth--;
        } else if (char === "," && depth === 0) {
            return index;
        }
        index++;
    }
    return masked.length;
}

/** An identifier chain that can start a title: `title`, `row.label`, `$x`. */
const IDENTIFIER_CHAIN = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/;

/** A computed title: the whole expression, whitespace collapsed to one line. */
function computedTitle(
    content: string,
    masked: string,
    start: number,
): TitleShape {
    const end = titleExpressionEnd(masked, start);
    return {
        name: content.slice(start, end).replace(/\s+/g, " ").trim(),
    };
}

/** Whether the title is continued by `+` or `?` and so computed. */
function titleContinues(
    content: string,
    masked: string,
    from: number,
): boolean {
    const next = content[skipWhitespace(masked, from)]!;
    return next === "+" || next === "?";
}

/** A quoted or backtick title: its inner text, or the whole expression. */
function quotedTitle(
    content: string,
    masked: string,
    start: number,
    quote: string,
): TitleShape {
    const end = quotedEnd(content, start, quote);
    if (titleContinues(content, masked, end)) {
        return computedTitle(content, masked, start);
    }
    // The mask blanks an unterminated literal to the source end, so a title
    // that reached here is closed; `quotedEnd` stops just past the quote.
    return { name: content.slice(start + 1, end - 1) };
}

/** An identifier-led title, classified by what follows the chain. */
function identifierTitle(
    content: string,
    masked: string,
    start: number,
): TitleShape | null {
    const chain = IDENTIFIER_CHAIN.exec(content.slice(start));
    if (chain === null) {
        return null;
    }
    const identifier = chain[0];
    // A body callback is not a title; a title-less declaration is left out.
    if (identifier === "async" || identifier === "function") {
        return null;
    }
    const tail = start + identifier.length;
    // A tagged template is data, so the mask blanks it; read the raw text.
    if (content[skipWhitespace(content, tail)] === "`") {
        return computedTitle(content, masked, start);
    }
    const next = content[skipWhitespace(masked, tail)]!;
    if (next === ",") {
        return { name: identifier };
    }
    if (next === "(" || titleContinues(content, masked, tail)) {
        return computedTitle(content, masked, start);
    }
    if (identifier === "await") {
        return computedTitle(content, masked, start);
    }
    return null;
}

/** Classify the first argument of a test declaration; `null` when title-less. */
function javascriptTitle(
    content: string,
    masked: string,
    start: number,
): TitleShape | null {
    const first = content[start]!;
    if (first === '"' || first === "'" || first === "`") {
        return quotedTitle(content, masked, start, first);
    }
    return identifierTitle(content, masked, start);
}

/** How a declaration head marks skipping or focus, if at all. */
function modifierFlags(prefix: string): ModifierFlags {
    const modifier = /\b(it|test|specify)\.(skip|todo|only)\b/.exec(prefix);
    if (modifier === null) {
        return { skipped: false, focused: false };
    }
    const [, call = "", kind = ""] = modifier;
    if (kind === "only") {
        return { skipped: false, focused: true, focusMarker: `${call}.only` };
    }
    return { skipped: true, skipMarker: `${call}.${kind}`, focused: false };
}

/** The JavaScript frameworks the JS scanner recognises. */
type JavaScriptFramework = Extract<
    TestFramework,
    "node-test" | "jest" | "vitest"
>;

/** The framework a JavaScript test file is written for, or `null` if none. */
function frameworkOf(content: string): JavaScriptFramework | null {
    if (/from\s+["']vitest["']|\bvitest\b/.test(content)) {
        return "vitest";
    }
    if (/@jest\/globals|\bjest\b/.test(content)) {
        return "jest";
    }
    if (/from\s+["']node:test["']|\bnode:test\b/.test(content)) {
        return "node-test";
    }
    return null;
}

/**
 * One declaration head: `it`, `it.each`, `test.only` and the like. A head may
 * not follow a `.`: `regex.test(...)` is a method call, not a test
 * declaration, and its arguments are not titles.
 *
 * The head stops after its modifier; the argument list is found separately by
 * `argumentListOpen`, because a table argument nests brackets of its own and
 * cannot be delimited by a flat character class.
 */
const DECLARATION_HEAD = /(?<!\.)\b(it|test|specify)(?:\.\w+)?/g;

/**
 * Offset just past the bracket span opening at `start`, matching all three
 * bracket kinds. Strings, comments and regex literals are blank in the mask,
 * so their brackets cannot close the span. Returns `null` when it never
 * closes.
 */
function bracketEnd(masked: string, start: number): number | null {
    const stack: string[] = [];
    for (let i = start; i < masked.length; i++) {
        const char = masked[i]!;
        if (isOpener(char)) {
            stack.push(char);
            continue;
        }
        if (!isCloser(char)) {
            continue;
        }
        stack.pop();
        if (stack.length === 0) {
            return i + 1;
        }
    }
    return null;
}

/**
 * A declaration head's argument list and the table argument before it, if any.
 * `it.each(TABLE)(…)` carries the table in the head's own parentheses, so an
 * empty array literal's span is `([])`; `it(…)` has no table.
 */
interface ArgumentList {
    /** Offset of the argument-list `(`. */
    readonly open: number;
    /** Masked text of the table argument, or `null` when the head carries none. */
    readonly table: string | null;
}

/**
 * The declaration's argument list, and the masked table argument when the head
 * carries one.
 *
 * A head may carry one table argument before its own arguments
 * (`it.each(cases)(…)`, `it.each([…])(…)`, `` it.each`…`(…) ``). The first
 * bracket span is therefore only a table when another `(` follows it;
 * otherwise it is the argument list itself.
 */
function argumentList(
    content: string,
    masked: string,
    from: number,
): ArgumentList | null {
    const start = skipWhitespace(content, from);
    const char = content[start]!;
    let spanEnd: number;
    if (char === "`") {
        spanEnd = quotedEnd(content, start, "`");
    } else if (char === "(" || char === "[") {
        const end = bracketEnd(masked, start);
        if (end === null) {
            return null;
        }
        spanEnd = end;
    } else {
        return null;
    }
    const afterSpan = skipWhitespace(content, spanEnd);
    if (content[afterSpan] === "(") {
        return { open: afterSpan, table: masked.slice(start, spanEnd) };
    }
    return char === "(" ? { open: start, table: null } : null;
}

/** An `it.each` table with no rows: the runner executes zero cases. */
const EMPTY_TABLE = /^\(\s*\[\s*\]\s*\)$/u;

/** A fast-check assertion whose argument is a fast-check property. */
const FAST_CHECK_ASSERT_CALL = /\bfc\.assert\s*\(/gu;
const FAST_CHECK_PROPERTY_CALL = /\bfc\.(?:property|asyncProperty)\s*\(/u;

/**
 * Whether a masked body asserts a fast-check property: `fc.assert(` wrapping
 * `fc.property(` or `fc.asyncProperty(`. A literal quoted in a string or a
 * comment is blank in the mask, so data cannot mark a test as a property.
 */
function isFastCheckProperty(body: string | null): boolean {
    if (body === null) {
        return false;
    }
    return [...body.matchAll(FAST_CHECK_ASSERT_CALL)].some((call) => {
        const open = call.index! + call[0].length - 1;
        const close = bracketEnd(body, open);
        return (
            close !== null &&
            FAST_CHECK_PROPERTY_CALL.test(body.slice(open + 1, close - 1))
        );
    });
}

/** The `property` marker for a fast-check law, or an empty spread. */
function fastCheckPropertyFlag(
    body: string | null,
): Pick<TestDeclaration, "property"> {
    return isFastCheckProperty(body) ? { property: true } : {};
}

/** Top-level row count of a literal array, or undefined when unread. */
/** The array text of a literal table, or null when the table is not one. */
function literalTableText(table: string | null): string | null {
    if (table === null) {
        return null;
    }
    const trimmed = table.trim();
    const inner =
        trimmed.startsWith("(") && trimmed.endsWith(")")
            ? trimmed.slice(1, -1).trim()
            : trimmed;
    if (!inner.startsWith("[")) {
        return null;
    }
    const end = bracketEnd(inner, 0)!;
    const tail = inner.slice(end).trim();
    if (tail !== "" && !/^as const$/u.test(tail)) {
        return null;
    }
    return inner;
}

/** Top-level element count inside a literal array. */
function arrayRowCount(array: string): number {
    const close = bracketEnd(array, 0)! - 1;
    const body = array.slice(1, close);
    if (body.trim() === "") {
        return 0;
    }
    let depth = 0;
    let count = 1;
    for (let index = 1; index < close; index += 1) {
        const char = array[index]!;
        if (isOpener(char)) {
            depth += 1;
        } else if (isCloser(char)) {
            depth -= 1;
        } else if (char === "," && depth === 0) {
            count += 1;
        }
    }
    return body.trimEnd().endsWith(",") ? count - 1 : count;
}

/** Top-level row count of a literal table, or undefined when unread. */
function tableRowCount(table: string | null): number | undefined {
    const array = literalTableText(table);
    return array === null ? undefined : arrayRowCount(array);
}

/** One brace-bodied `for (... of [...])` table. */
interface LoopTable {
    readonly start: number;
    readonly rows: number;
}

/** A `for (... of ...)` header, up to the iterable. */
const LOOP_TABLE = /\bfor\s*\([^)]*\bof\s+/gu;

/** Header close of a loop whose array literal ends `]` or `] as const`. */
function literalHeaderClose(masked: string, close: number): number | null {
    const headerClose = masked.indexOf(")", close);
    const tail = masked.slice(close + 1, headerClose).trim();
    return tail === "" || /^as const$/u.test(tail) ? headerClose : null;
}

/** The literal array and brace body a loop header wraps, or null. */
function literalLoopBody(
    masked: string,
    afterOf: number,
): {
    readonly open: number;
    readonly end: number;
    readonly bodyOpen: number;
    readonly bodyEnd: number;
} | null {
    const open = masked.indexOf("[", afterOf);
    if (open === -1 || masked.slice(afterOf, open).trim() !== "") {
        return null;
    }
    const end = bracketEnd(masked, open)!;
    const headerClose = literalHeaderClose(masked, end - 1);
    if (headerClose === null) {
        return null;
    }
    const bodyOpen = masked.indexOf("{", headerClose);
    if (
        bodyOpen === -1 ||
        masked.slice(headerClose + 1, bodyOpen).trim() !== ""
    ) {
        return null;
    }
    const bodyEnd = bracketEnd(masked, bodyOpen)!;
    return { open, end, bodyOpen, bodyEnd };
}

/** Rows of the literal-array table this loop header wraps `index` in, or null. */
function enclosedLoopRows(
    masked: string,
    afterOf: number,
    index: number,
): number | null {
    const body = literalLoopBody(masked, afterOf);
    if (body === null || index <= body.bodyOpen || index >= body.bodyEnd) {
        return null;
    }
    return tableRowCount(masked.slice(body.open, body.end))!;
}

/** A same-file `const NAME = [...]` array table declared before `before`. */
function namedArrayTable({
    masked,
    name,
    before,
}: {
    masked: string;
    name: string;
    before: number;
}): LoopTable | null {
    const pattern = new RegExp(
        String.raw`\bconst\s+${escapeRegex(name)}\s*=\s*`,
        "gu",
    );
    const tables = [...masked.matchAll(pattern)]
        .filter((match) => match.index! < before)
        .map((match): LoopTable | null => {
            const start = match.index!;
            const bracket = start + match[0].length;
            if (masked[bracket] !== "[") {
                return null;
            }
            const end = bracketEnd(masked, bracket)!;
            if (
                !/^\s*(?:(?:as const)\s*)?(?:;|\n|$)/u.test(masked.slice(end))
            ) {
                return null;
            }
            return {
                start,
                rows: tableRowCount(masked.slice(bracket, end))!,
            };
        });
    return tables.length === 1 ? tables[0]! : null;
}

/** The named loop table when `for (... of NAME) { ... }` encloses `index`. */
function namedLoopTable({
    masked,
    afterOf,
    index,
    loopStart,
}: {
    masked: string;
    afterOf: number;
    index: number;
    loopStart: number;
}): LoopTable | null {
    const header = /^([A-Za-z_$][\w$]*)\s*\)/u.exec(masked.slice(afterOf));
    if (header === null) {
        return null;
    }
    const headerClose = afterOf + header[0].length - 1;
    const bodyOpen = masked.indexOf("{", headerClose);
    if (
        bodyOpen === -1 ||
        masked.slice(headerClose + 1, bodyOpen).trim() !== ""
    ) {
        return null;
    }
    const bodyEnd = bracketEnd(masked, bodyOpen)!;
    if (index <= bodyOpen || index >= bodyEnd) {
        return null;
    }
    return namedArrayTable({
        masked,
        name: header[1]!,
        before: loopStart,
    });
}

/**
 * The nearest enclosing brace-bodied `for (... of [...])` table, literal or
 * same-file named const array, or null. A computed iterable or an unbraced
 * body is unread, matching the scanner.
 */
function loopTable(masked: string, index: number): LoopTable | null {
    const windowStart = Math.max(0, index - 20_000);
    const window = masked.slice(windowStart, index);
    const candidates = [...window.matchAll(LOOP_TABLE)]
        .map((match) => ({
            start: windowStart + match.index!,
            afterOf: windowStart + match.index! + match[0].length,
        }))
        .reverse();
    for (const candidate of candidates) {
        const rows = enclosedLoopRows(masked, candidate.afterOf, index);
        if (rows !== null) {
            return { start: candidate.start, rows };
        }
        const named = namedLoopTable({
            masked,
            afterOf: candidate.afterOf,
            index,
            loopStart: candidate.start,
        });
        if (named !== null) {
            return named;
        }
    }
    return null;
}

/** The data-row fields for one JavaScript declaration. */
function dataRowFields({
    masked,
    index,
    table,
    lines,
}: {
    masked: string;
    index: number;
    table: string | null;
    lines: LineIndex;
}): Pick<TestDeclaration, "dataRowCount" | "dataRowLine"> {
    const eachRows = tableRowCount(table);
    const loop = loopTable(masked, index);
    const dataRowCount = eachRows ?? loop?.rows;
    const dataRowLine =
        eachRows === undefined && loop !== null
            ? lines.lineAt(loop.start)
            : undefined;
    return {
        ...(dataRowCount === undefined ? {} : { dataRowCount }),
        ...(dataRowLine === undefined ? {} : { dataRowLine }),
    };
}

/**
 * One JavaScript/TypeScript declaration from a head match, or null when the
 * head is not in code, has no argument list, or carries no title.
 */
function declarationAtHead({
    path,
    content,
    masked,
    framework,
    match,
    lines,
}: {
    path: string;
    content: string;
    masked: string;
    framework: TestFramework;
    match: RegExpExecArray;
    lines: LineIndex;
}): TestDeclaration | null {
    const index = match.index!;
    if (!inCode(content, masked, index)) {
        return null;
    }
    const list = argumentList(content, masked, index + match[0].length);
    if (list === null) {
        return null;
    }
    const title = javascriptTitle(
        content,
        masked,
        skipWhitespace(content, list.open + 1),
    );
    if (title === null) {
        return null;
    }
    const line = lines.lineAt(index);
    const span = javaScriptBodySpan(masked, list.open);
    const { body, maskedBody, bodyLine } = bodySlice(
        content,
        masked,
        span,
        line,
        lines,
    );
    return {
        path,
        line,
        name: title.name,
        framework,
        ...modifierFlags(content.slice(index, list.open + 1)),
        ...(list.table !== null && EMPTY_TABLE.test(list.table)
            ? { dataSourceMissing: true }
            : {}),
        ...dataRowFields({ masked, index, table: list.table, lines }),
        ...fastCheckPropertyFlag(maskedBody),
        body,
        maskedBody,
        bodyLine,
    };
}

/**
 * Read every JavaScript/TypeScript test declaration in one source.
 *
 * @param root0 the parameter object
 * @param root0.path Repo-relative path of the file.
 * @param root0.content Full contents of the file.
 * @returns Declarations in file order, title-less heads left out; empty when
 *   the file carries no framework marker.
 */
function scanJavaScriptDeclarations({
    path,
    content,
}: {
    readonly path: string;
    readonly content: string;
}): TestDeclaration[] {
    const framework = frameworkOf(content);
    if (framework === null) {
        return [];
    }
    const masked = maskTestSource(content);
    const lines = createLineIndex({ content });
    const tests: TestDeclaration[] = [];

    for (const match of content.matchAll(DECLARATION_HEAD)) {
        const declaration = declarationAtHead({
            path,
            content,
            masked,
            framework,
            match,
            lines,
        });
        if (declaration !== null) {
            tests.push(declaration);
        }
    }
    return tests;
}

/**
 * A C# method head: modifiers, a return type, a name and its argument list.
 * The type is captured because a `Property`-returning law asserts through the
 * framework, and the name is captured because every rule keys on it.
 *
 * Sonar S5843 (complexity 32, limit 20): the modifier run and the type/name
 * split are one grammar, pinned by the declaration tests and the corpus
 * parity. Splitting the literal would fork that grammar; kept deliberately.
 */
const DOTNET_METHOD =
    /^[ \t]*(?:(?:public|private|protected|internal|static|async|virtual|override|sealed|partial|new|unsafe|extern|abstract)\s+)+([A-Za-z_][\w,.?[\]]*(?:<[^>]*>)?)[ \t]+([A-Za-z_]\w*)[ \t]*\(/gm;

/** A test attribute that makes the method below it a declaration. */
const DOTNET_TEST_ATTRIBUTE =
    /\[\s*(Fact|Theory|Test|TestCase|TestMethod|DataTestMethod|InlineData|MemberData|ClassData|DataRow)\b/u;

/** An FsCheck `[Property]` attribute, bare or with named arguments. */
const DOTNET_PROPERTY_ATTRIBUTE = /\[\s*Property\b/u;

/**
 * NUnit's metadata `[Property("Category", "Slow")]` takes a string first, so
 * it is not FsCheck's attribute. Its named-argument form
 * (`[Property(PropertyName = …)]`) is indistinguishable from FsCheck without a
 * parser, so it reads as a property and a why-note decides it.
 */
const DOTNET_NUNIT_PROPERTY = /\[\s*Property\s*\(\s*[$@]*["']/u;

/** The attribute names an annotation block declares, combined lines included. */
const DOTNET_ATTRIBUTE_NAME = /[[,]\s*(?:[A-Za-z_]\w*\s*:\s*)?([A-Za-z_]\w*)/gu;

/** A class head, which opens the container a test method sits in. */
const DOTNET_CLASS =
    /^[ \t]*(?:(?:public|private|protected|internal|static|abstract|sealed|partial|unsafe|new|file)\s+)*class\s+([A-Za-z_]\w*)/gmu;

/** The attribute names one C# attribute block declares. */
function attributeNames(annotations: string): Set<string> {
    const names = new Set<string>();
    for (const match of annotations.matchAll(DOTNET_ATTRIBUTE_NAME)) {
        names.add(match[1]!);
    }
    return names;
}

/** Whether an attribute block holds FsCheck's `[Property]` attribute. */
function isFsCheckProperty(annotations: string): boolean {
    return (
        DOTNET_PROPERTY_ATTRIBUTE.test(annotations) &&
        !DOTNET_NUNIT_PROPERTY.test(annotations)
    );
}

/** The attribute block above a declaration: its text and first line. */
export interface PrecedingAttributes {
    /** The attribute lines, joined in source order. */
    readonly text: string;
    /** The 1-based line the block starts on. */
    readonly startLine: number;
}

/** The trimmed text of one line, or an empty string past the source. */
function trimmedAt(lines: readonly string[], index: number): string {
    return (lines[index] ?? "").trim();
}

/** Whether a line is a comment or doc line, not attribute code. */
function isCommentLine(trimmed: string): boolean {
    return /^(?:\/\/|\/\*|\*|\*\/)/u.test(trimmed);
}

/**
 * Whether a line's `[` opens an attribute list rather than an expression: an
 * attribute names itself, optionally after a target, so a bare `[` or a
 * collection row is not one.
 */
function isAttributeHead(trimmed: string): boolean {
    return /^\[\s*(?:[A-Za-z_]\w*\s*:\s*)?[A-Za-z_]/u.test(trimmed);
}

/** The bracket balance of one masked source line. */
function bracketDelta(line: string): number {
    let delta = 0;
    for (const character of line) {
        if (character === "[") {
            delta += 1;
        } else if (character === "]") {
            delta -= 1;
        }
    }
    return delta;
}

/** One attribute block: its lines and the line it opens on. */
interface AttributeBlock {
    readonly lines: string[];
    readonly startIndex: number;
}

/**
 * One attribute block, starting at `start` and walking upward to its opening
 * line. A wrapped attribute starts with a closing continuation, so bracket
 * depth is read from the masked source and the block is accepted only when the
 * opening line is an attribute. Returns null for a stray close or an unclosed
 * block.
 */
function attributeBlockAt({
    lines,
    maskedLines,
    start,
}: {
    lines: readonly string[];
    maskedLines: readonly string[];
    start: number;
}): AttributeBlock | null {
    const first = trimmedAt(lines, start);
    if (isAttributeHead(first)) {
        return { lines: [first], startIndex: start };
    }
    const firstDelta = bracketDelta(trimmedAt(maskedLines, start));
    if (firstDelta >= 0) {
        return null;
    }
    return collectAttributeBlock({
        lines,
        maskedLines,
        start,
        first,
        pendingOpen: -firstDelta,
    });
}

/** Walk a wrapped attribute upward to the line that opens its bracket. */
function collectAttributeBlock({
    lines,
    maskedLines,
    start,
    first,
    pendingOpen,
}: {
    lines: readonly string[];
    maskedLines: readonly string[];
    start: number;
    first: string;
    pendingOpen: number;
}): AttributeBlock | null {
    const collected = [first];
    for (let index = start - 1; index >= 0; index -= 1) {
        const trimmed = trimmedAt(lines, index);
        if (trimmed === "" || isCommentLine(trimmed)) {
            continue;
        }
        const delta = bracketDelta(trimmedAt(maskedLines, index));
        collected.unshift(trimmed);
        pendingOpen -= delta;
        if (pendingOpen <= 0) {
            return isAttributeHead(trimmed)
                ? { lines: collected, startIndex: index }
                : null;
        }
    }
    return null;
}

/**
 * The contiguous attribute block immediately above a method or class head.
 * Comment and doc lines are walked over but not returned, so a commented-out
 * `[Fact]` cannot make the method below it a test. An attribute may wrap across
 * several lines; bracket depth is read from the masked source, so strings and
 * comments cannot close it early. Stops at the first line that is neither an
 * attribute nor a comment, or at a blank line once the block has started;
 * capped at 16 attribute lines.
 */
export function precedingAttributes({
    content,
    masked,
    declarationLine,
}: {
    content: string;
    masked: string;
    declarationLine: number;
}): PrecedingAttributes {
    const lines = content.split("\n");
    const maskedLines = masked.split("\n");
    const attributeLines: string[] = [];
    let startLine = declarationLine;
    let sawAnnotation = false;
    let index = declarationLine - 2;
    while (index >= 0 && attributeLines.length < 16) {
        const step = precedingStep({
            lines,
            maskedLines,
            index,
            sawAnnotation,
            collected: attributeLines.length,
        });
        if (step.stop) {
            break;
        }
        attributeLines.unshift(...step.lines);
        sawAnnotation = step.sawAnnotation;
        if (step.startLine !== undefined) {
            startLine = step.startLine;
        }
        index = step.nextIndex;
    }
    return { text: attributeLines.join("\n"), startLine };
}

/** One upward step while reading the attribute block above a declaration. */
function precedingStep({
    lines,
    maskedLines,
    index,
    sawAnnotation,
    collected,
}: {
    lines: readonly string[];
    maskedLines: readonly string[];
    index: number;
    sawAnnotation: boolean;
    collected: number;
}): {
    stop: boolean;
    lines: readonly string[];
    sawAnnotation: boolean;
    nextIndex: number;
    startLine?: number;
} {
    const trimmed = trimmedAt(lines, index);
    if (trimmed === "") {
        return {
            stop: sawAnnotation,
            lines: [],
            sawAnnotation,
            nextIndex: index - 1,
        };
    }
    if (isCommentLine(trimmed)) {
        return {
            stop: false,
            lines: [],
            sawAnnotation: true,
            nextIndex: index - 1,
        };
    }
    const block = attributeBlockAt({ lines, maskedLines, start: index });
    if (block === null || collected + block.lines.length > 16) {
        return {
            stop: true,
            lines: [],
            sawAnnotation,
            nextIndex: index - 1,
        };
    }
    return {
        stop: false,
        lines: block.lines,
        sawAnnotation: true,
        nextIndex: block.startIndex - 1,
        startLine: block.startIndex + 1,
    };
}

/** One class and the brace span its body covers. */
interface DotNetContainer extends TestContainer {
    readonly start: number;
    readonly end: number;
}

/** Every class container in one masked source, in declaration order. */
function dotNetContainers({
    content,
    masked,
    lines,
}: {
    content: string;
    masked: string;
    lines: LineIndex;
}): DotNetContainer[] {
    const containers: DotNetContainer[] = [];
    for (const match of masked.matchAll(DOTNET_CLASS)) {
        const index = match.index!;
        const span = bodySpan(masked, index + match[0].length);
        if (span === null) {
            continue;
        }
        containers.push({
            name: match[1]!,
            attributes: precedingAttributes({
                content,
                masked,
                declarationLine: lines.lineAt(index),
            }).text,
            start: span[0],
            end: span[1],
        });
    }
    return containers;
}

/** The innermost class whose span covers an offset. */
function containerOf(
    containers: readonly DotNetContainer[],
    index: number,
): DotNetContainer | undefined {
    let innermost: DotNetContainer | undefined;
    for (const container of containers) {
        if (index > container.start && index < container.end) {
            innermost = container;
        }
    }
    return innermost;
}

/** The C# framework an attribute block names. */
function dotNetFramework(
    annotations: string,
): Extract<TestFramework, "xunit" | "nunit" | "mstest"> {
    const names = attributeNames(annotations);
    if (names.has("TestMethod") || names.has("DataTestMethod")) {
        return "mstest";
    }
    if (names.has("Test") || names.has("TestCase")) {
        return "nunit";
    }
    return "xunit";
}

/**
 * The reason a C# attribute block records for a skip: the annotation text, an
 * empty string for a marker with no text, or `null` when the method is not
 * skipped.
 */
function dotNetSkipReason(annotations: string): string | null {
    const skip = /\bSkip\s*=\s*"([^"]*)"/u.exec(annotations);
    if (skip !== null) {
        return skip[1] ?? "";
    }
    const ignore = /\[Ignore\b(?:\s*\(\s*"([^"]*)")?/u.exec(annotations);
    if (ignore !== null) {
        return ignore[1] ?? "";
    }
    return null;
}

/** A `[MemberData]` that names a member by `nameof`. */
const MEMBER_DATA_NAME = /\[MemberData\(\s*nameof\(\s*([A-Za-z_]\w*)\s*\)/u;

/** A data attribute whose rows the runner reads at runtime. */
const DOTNET_DATA_ATTRIBUTE =
    /\b(?:InlineData|MemberData|ClassData|DataRow|DynamicData)\b/u;

/** Expressions that hold no theory rows. */
const EMPTY_THEORY_DATA: readonly RegExp[] = [
    /^\[\s*\]$/u,
    /^new\s+TheoryData(?:<[^>]*>)?\s*(?:\(\s*\)|\{\s*\})$/u,
    /^(?:Array|Enumerable)\s*\.\s*Empty<[^>]*>\s*\(\s*\)$/u,
];

/** Whether a theory's data expression holds no rows. */
export function isEmptyTheoryData(expression: string): boolean {
    const trimmed = expression.trim();
    return EMPTY_THEORY_DATA.some((pattern) => pattern.test(trimmed));
}

/** The closing bracket paired with each opening bracket. */
const BRACKET_CLOSERS: Readonly<Record<string, string>> = {
    "(": ")",
    "[": "]",
    "{": "}",
};

/** Index of the bracket closing the one at `open`, kind-matched, or `-1`. */
function closeBracket(masked: string, open: number): number {
    const opener = masked[open]!;
    const closer = BRACKET_CLOSERS[opener]!;
    let depth = 0;
    for (let index = open; index < masked.length; index++) {
        if (masked[index] === opener) {
            depth++;
        } else if (masked[index] === closer) {
            depth--;
            if (depth === 0) {
                return index;
            }
        }
    }
    return -1;
}

/** The text from `from` to the first depth-0 semicolon, or `null`. */
function expressionToSemicolon(masked: string, from: number): string | null {
    let depth = 0;
    for (let index = from; index < masked.length; index++) {
        const char = masked[index]!;
        if (isOpener(char)) {
            depth++;
        } else if (isCloser(char)) {
            if (depth === 0) {
                return null;
            }
            depth--;
        } else if (char === ";" && depth === 0) {
            return masked.slice(from, index);
        }
    }
    return null;
}

/** The expression a single-`return` block returns, or `null`. */
function returnedExpression(block: string): string | null {
    const body = block.trim();
    const returned = /^return\b/u.exec(body);
    return returned === null
        ? null
        : expressionToSemicolon(body, returned[0].length);
}

/** The body that follows a member name at `from`, or `null`. */
function memberExpressionAt(masked: string, from: number): string | null {
    let after = skipWhitespace(masked, from);
    if (masked[after] === "(") {
        const close = closeBracket(masked, after);
        if (close === -1) {
            return null;
        }
        after = skipWhitespace(masked, close + 1);
    }
    if (masked.startsWith("=>", after)) {
        return expressionToSemicolon(masked, after + 2);
    }
    if (masked[after] === "{") {
        const close = closeBracket(masked, after);
        return close === -1
            ? null
            : returnedExpression(masked.slice(after + 1, close));
    }
    if (masked[after] === "=" && masked[after + 1] !== "=") {
        return expressionToSemicolon(masked, after + 1);
    }
    return null;
}

/** The body of the same-file member named `name`, or `null`. */
function memberExpression(masked: string, name: string): string | null {
    const head = new RegExp(String.raw`\b${escapeRegex(name)}\b`, "gu");
    for (const match of masked.matchAll(head)) {
        const body = memberExpressionAt(masked, match.index! + name.length);
        if (body !== null) {
            return body;
        }
    }
    return null;
}

/**
 * The body of the same-file member a `[MemberData(nameof(X))]` names, or
 * `null` when the attribute names another type or the member is not in this
 * file.
 */
export function memberDataBody({
    masked,
    annotations,
}: {
    masked: string;
    annotations: string;
}): string | null {
    if (/\bMemberType\s*=/u.test(annotations)) {
        return null;
    }
    const named = MEMBER_DATA_NAME.exec(annotations)?.[1];
    return named === undefined ? null : memberExpression(masked, named);
}

/** Whether a parameterised C# declaration names no data source. */
function dotNetDataSourceMissing({
    annotations,
    masked,
}: {
    annotations: string;
    masked: string;
}): boolean {
    if (!/\b(?:Theory|DataTestMethod)\b/u.test(annotations)) {
        return false;
    }
    if (!DOTNET_DATA_ATTRIBUTE.test(annotations)) {
        return true;
    }
    const body = memberDataBody({ masked, annotations });
    return body !== null && isEmptyTheoryData(body);
}

/** Static C# data rows: InlineData/DataRow, or undefined for a dynamic source. */
function dotNetDataRowCount(annotations: string): number | undefined {
    if (/\b(?:MemberData|ClassData|DynamicData)\b/u.test(annotations)) {
        return undefined;
    }
    const rows = [...annotations.matchAll(/\[(?:InlineData|DataRow)\b/gu)]
        .length;
    return rows === 0 ? undefined : rows;
}

/** The declaration one C# method head opens, or `null` when it is not a test. */
function dotNetDeclaration({
    path,
    content,
    masked,
    containers,
    match,
    lines,
}: {
    path: string;
    content: string;
    masked: string;
    containers: readonly DotNetContainer[];
    match: RegExpExecArray;
    lines: LineIndex;
}): TestDeclaration | null {
    const index = match.index!;
    if (!inCode(content, masked, index)) {
        return null;
    }
    const line = lines.lineAt(index);
    const attributes = precedingAttributes({
        content,
        masked,
        declarationLine: line,
    });
    const annotations = attributes.text;
    const property = isFsCheckProperty(annotations);
    if (!property && !DOTNET_TEST_ATTRIBUTE.test(annotations)) {
        return null;
    }
    const container = containerOf(containers, index);
    const skipReason = dotNetSkipReason(annotations);
    const { body, maskedBody, bodyLine } = bodySlice(
        content,
        masked,
        bodySpan(masked, index),
        line,
        lines,
    );
    return {
        path,
        line,
        name: match[2]!,
        framework: dotNetFramework(annotations),
        property,
        returnType: match[1]!,
        attributes: annotations,
        attributeLine: attributes.startLine,
        ...(container === undefined
            ? {}
            : {
                  container: {
                      name: container.name,
                      attributes: container.attributes,
                  },
              }),
        skipped: skipReason !== null,
        ...(skipReason === null || skipReason === "" ? {} : { skipReason }),
        focused: false,
        dataSourceMissing: dotNetDataSourceMissing({ annotations, masked }),
        dataRowCount: dotNetDataRowCount(annotations),
        body,
        maskedBody,
        bodyLine,
    };
}

/** Read every C# test declaration in one source. */
function scanDotNetDeclarations({
    path,
    content,
}: {
    readonly path: string;
    readonly content: string;
}): TestDeclaration[] {
    // Cheap file-level gate, like the JS framework marker: a source with no
    // test attribute anywhere cannot declare a test, so the method scan is
    // skipped for production files.
    if (
        !DOTNET_TEST_ATTRIBUTE.test(content) &&
        !DOTNET_PROPERTY_ATTRIBUTE.test(content)
    ) {
        return [];
    }
    const masked = maskTestSource(content);
    const lines = createLineIndex({ content });
    const containers = dotNetContainers({ content, masked, lines });
    const declarations: TestDeclaration[] = [];
    for (const match of content.matchAll(DOTNET_METHOD)) {
        const declaration = dotNetDeclaration({
            path,
            content,
            masked,
            containers,
            match,
            lines,
        });
        if (declaration !== null) {
            declarations.push(declaration);
        }
    }
    return declarations;
}

/**
 * Read every test declaration in one source, by stack.
 *
 * @param root0 the parameter object
 * @param root0.path Repo-relative path of the file; `.cs` selects the C# scanner.
 * @param root0.content Full contents of the file.
 * @returns Declarations in file order.
 */
export function scanTestDeclarations({
    path,
    content,
}: {
    readonly path: string;
    readonly content: string;
}): TestDeclaration[] {
    return path.endsWith(".cs")
        ? scanDotNetDeclarations({ path, content })
        : scanJavaScriptDeclarations({ path, content });
}
