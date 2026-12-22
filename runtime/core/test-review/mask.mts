// core/test-review/mask.mts — offset-preserving masking for test source.
//
// Every test-hygiene rule reads masked source: a declaration, phase label or
// assertion quoted inside a string or comment is data, not test code. Masking
// blanks strings and comments with spaces, keeps every newline, and leaves all
// offsets aligned with the original content, so a regex match index still maps
// to the right line.
//
// Public surface:
//   maskTestSource(content, { comments }) — the masked source, same length as
//   the input; `comments: "keep"` blanks strings but leaves comment text
//   verbatim for rules that read phase labels out of comments.
//
// A quote inside a comment never opens a literal: line and block comments are
// consumed before quotes are considered, in both modes. An unterminated literal
// masks to the end of the source, matching the scanner's reading.
//
// Regex literals are masked too, since a bracket inside a pattern would
// otherwise close a bracket-matched span. A `/` starts a regex after an
// operator, a bracket or a keyword that expects an expression (`return /x/`);
// after a name or a close bracket it is division. The engine is a frame stack,
// so template literals nest: a `${`
// pushes an interpolation frame, a nested template inside it pushes a literal
// frame of its own, and each closing delimiter pops back to the frame that
// opened it. Interpolation content is still masked as data, but its structure
// is tracked, so an inner backtick can no longer close the outer literal. A
// regex after a close bracket (`if (ok) /x/.test(s)`) is read as division;
// mask.test.mts pins that ceiling, so upgrade to token-aware parsing only if a
// blind spot ever earns the dependency.
//
// Pure: every helper closes over the function's local output and frame arrays,
// so no input is mutated and no caller-visible state is shared.

type Quote = '"' | "'" | "`";

/** Whether comment text is blanked (`blank`) or kept (`keep`). */
export type MaskComments = "blank" | "keep";

interface CodeFrame {
    readonly kind: "code";
}

interface LineCommentFrame {
    readonly kind: "line-comment";
}

interface BlockCommentFrame {
    readonly kind: "block-comment";
}

interface LiteralFrame {
    readonly kind: "literal";
    readonly quote: Quote;
}

interface RegexFrame {
    readonly kind: "regex";
    readonly inClass: boolean;
}

/** Code inside a template interpolation; `braces` counts unmatched `{`. */
interface InterpolationFrame {
    readonly kind: "interpolation";
    readonly braces: number;
}

type Frame =
    | CodeFrame
    | LineCommentFrame
    | BlockCommentFrame
    | LiteralFrame
    | RegexFrame
    | InterpolationFrame;

/**
 * Characters after which a `/` opens a regex literal rather than division.
 * Keywords that expect an expression are recognised separately; a `/` after a
 * close bracket (`if (ok) /x/.test(s)`) still reads as division, a documented
 * ceiling.
 */
const REGEX_PREFIX = new Set([..."(,=:[!&|?{};+-*%~^<>"]);

/** Keywords after which a `/` opens a regex literal rather than division. */
const REGEX_KEYWORDS = new Set([
    "return",
    "case",
    "typeof",
    "yield",
    "await",
    "throw",
    "delete",
    "void",
    "new",
    "in",
    "of",
    "else",
    "do",
]);

/** Whether the `/` at `index` opens a regex literal. */
function startsRegex(content: string, index: number): boolean {
    let before = index - 1;
    while (before >= 0 && /\s/u.test(content.charAt(before))) {
        before--;
    }
    if (before < 0 || REGEX_PREFIX.has(content.charAt(before))) {
        return true;
    }
    if (!/[A-Za-z0-9_$]/u.test(content.charAt(before))) {
        return false;
    }
    let start = before;
    while (start > 0 && /[A-Za-z0-9_$]/u.test(content.charAt(start - 1))) {
        start--;
    }
    const word = content.slice(start, before + 1);
    if (!REGEX_KEYWORDS.has(word)) {
        return false;
    }
    return start === 0 || content.charAt(start - 1) !== ".";
}

/** Whether a character opens a quoted literal. */
function isQuote(char: string): char is Quote {
    return char === '"' || char === "'" || char === "`";
}

/**
 * Blank strings and comments without changing the source's length or lines.
 *
 * @param content Raw test-source text.
 * @param options Masking options.
 * @param options.comments `"keep"` leaves comment text verbatim so rules can
 *   read phase labels from it; the default blanks it.
 * @returns The masked text, aligned with `content` offset for offset.
 */
export function maskTestSource(
    content: string,
    options: { readonly comments?: MaskComments } = {},
): string {
    const out = content.split("");
    const keep = options.comments === "keep";
    const frames: Frame[] = [{ kind: "code" }];

    /** Replace one character with a space unless it is the newline we preserve. */
    function blank(index: number): void {
        if (out[index] !== "\n") {
            out[index] = " ";
        }
    }

    /** Replace both characters of a two-character delimiter with spaces. */
    function blankPair(index: number): void {
        blank(index);
        if (index + 1 < out.length) {
            blank(index + 1);
        }
    }

    /** Open a comment frame, blanking its delimiter unless the source is kept. */
    function startComment(
        index: number,
        kind: "line-comment" | "block-comment",
    ): number {
        frames.push({ kind });
        if (!keep) {
            blankPair(index);
        }
        return index + 2;
    }

    /** The comment kind opening at `index`, or null when none opens. */
    function commentKind(
        index: number,
    ): "line-comment" | "block-comment" | null {
        if (content.charAt(index) !== "/") {
            return null;
        }
        const next = content.charAt(index + 1);
        if (next === "/") {
            return "line-comment";
        }
        if (next === "*") {
            return "block-comment";
        }
        return null;
    }

    /** Blank one delimiter character and push its frame. */
    function openFrame(index: number, frame: Frame): number {
        out[index] = " ";
        frames.push(frame);
        return index + 1;
    }

    /**
     * Open the comment, regex or literal starting at `index`, blanking its
     * delimiter; `null` when the character opens no construct.
     */
    function startConstruct(index: number): number | null {
        const comment = commentKind(index);
        if (comment !== null) {
            return startComment(index, comment);
        }
        const char = content.charAt(index);
        if (char === "/" && startsRegex(content, index)) {
            return openFrame(index, { kind: "regex", inClass: false });
        }
        if (isQuote(char)) {
            return openFrame(index, { kind: "literal", quote: char });
        }
        return null;
    }

    /** Consume one source character in code state. */
    function stepCode(index: number): number {
        return startConstruct(index) ?? index + 1;
    }

    /**
     * Consume one character of a literal, honouring escapes, its own quote and —
     * for a template — an interpolation opener, which pushes a frame instead of
     * ending the literal.
     */
    function stepLiteral(index: number, frame: LiteralFrame): number {
        const char = content[index];
        if (char === "\\") {
            blankPair(index);
            return index + 2;
        }
        if (frame.quote === "`" && char === "$" && content[index + 1] === "{") {
            blankPair(index);
            frames.push({ kind: "interpolation", braces: 0 });
            return index + 2;
        }
        blank(index);
        if (char === frame.quote) {
            frames.pop();
        }
        return index + 1;
    }

    /** Consume one character of a template interpolation. Its content is data, so
     * every character is blanked, but its structure is tracked: comments, strings,
     * regexes and nested templates push their own frames, `{` deepens the brace
     * count, and the unmatched `}` pops back to the enclosing template literal.
     */
    function stepInterpolation(
        index: number,
        frame: InterpolationFrame,
    ): number {
        const char = content.charAt(index);
        if (char === "{" || char === "}") {
            return stepInterpolationBrace(index, frame, char);
        }
        const stepped = startConstruct(index);
        if (stepped !== null) {
            return stepped;
        }
        blank(index);
        return index + 1;
    }

    /** Consume one brace of a template interpolation. */
    function stepInterpolationBrace(
        index: number,
        frame: InterpolationFrame,
        char: string,
    ): number {
        blank(index);
        if (char === "}") {
            if (frame.braces === 0) {
                frames.pop();
            } else {
                frames[frames.length - 1] = {
                    kind: "interpolation",
                    braces: frame.braces - 1,
                };
            }
            return index + 1;
        }
        frames[frames.length - 1] = {
            kind: "interpolation",
            braces: frame.braces + 1,
        };
        return index + 1;
    }

    /** Consume one character of a line comment, closing at the newline. */
    function stepLineComment(index: number): number {
        if (content[index] === "\n") {
            frames.pop();
            return index + 1;
        }
        if (!keep) {
            blank(index);
        }
        return index + 1;
    }

    /** Consume one character of a block comment, closing on the delimiter. */
    function stepBlockComment(index: number): number {
        if (content[index] === "*" && content[index + 1] === "/") {
            if (!keep) {
                blankPair(index);
            }
            frames.pop();
            return index + 2;
        }
        if (!keep) {
            blank(index);
        }
        return index + 1;
    }

    /** Consume one non-escape regex pattern character. */
    function stepRegexChar(index: number, frame: RegexFrame): number {
        const char = content[index];
        if (char === "[" && !frame.inClass) {
            blank(index);
            frames[frames.length - 1] = { kind: "regex", inClass: true };
            return index + 1;
        }
        if (char === "]" && frame.inClass) {
            blank(index);
            frames[frames.length - 1] = { kind: "regex", inClass: false };
            return index + 1;
        }
        blank(index);
        if (char === "/" && !frame.inClass) {
            frames.pop();
        }
        return index + 1;
    }

    /** Consume one character of a regex literal, closing on unescaped `/`. */
    function stepRegex(index: number, frame: RegexFrame): number {
        const char = content[index];
        if (char === "\\") {
            blankPair(index);
            return index + 2;
        }
        if (char === "\n") {
            // An unterminated pattern: the literal cannot span a line.
            frames.pop();
            return index + 1;
        }
        return stepRegexChar(index, frame);
    }

    /** Consume the character at `index` in the innermost frame. */
    function consume(index: number): number {
        const frame = frames.at(-1)!;
        if (frame.kind === "line-comment") {
            return stepLineComment(index);
        }
        if (frame.kind === "block-comment") {
            return stepBlockComment(index);
        }
        if (frame.kind === "literal") {
            return stepLiteral(index, frame);
        }
        if (frame.kind === "regex") {
            return stepRegex(index, frame);
        }
        if (frame.kind === "interpolation") {
            return stepInterpolation(index, frame);
        }
        return stepCode(index);
    }

    let index = 0;
    while (index < content.length) {
        index = consume(index);
    }
    return out.join("");
}
