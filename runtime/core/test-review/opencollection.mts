// core/test-review/opencollection.mts — OpenCollection (Bruno) request and
// environment readers.
//
// Line-oriented on purpose: only the sections the collection rules need are
// read — `info.name`, a literal `http.url`, a literal credential inside
// `http.auth`, whether `runtime` declares an assertion or a tests script, and
// the variables of an environment file. Everything else is the reviewer's.
//
// Public surface:
//   readCollectionRequest({ path, content }) — the request, or `null` when the
//     file is not an OpenCollection request
//   readEnvironmentVariables(content) — the variables in an environment file
//   isEnvironmentPath(path) — whether a path is an `environments/*.ya?ml`
//
// Deliberate ceiling (ponytail): lexical, not a YAML parser. Auth written
// inline (`auth: { token: x }`), credentials outside `http.auth`, inherited
// collection auth and non-http request blocks are not read; the mask is never
// involved because YAML values are data, not code.

/** A line of a request the rules point at: 1-based line and its text. */
export interface CollectionLine {
    /** 1-based line number. */
    readonly line: number;
    /** The line as written, trimmed. */
    readonly text: string;
}

/** The parts of an OpenCollection request the rules read. */
export interface CollectionRequest {
    /** `info.name`, or the file name when the request names none. */
    readonly name: string;
    /** Whether `runtime.assertions` declares at least one row. */
    readonly hasAssertions: boolean;
    /** Whether a `type: tests` script carries a non-blank code block. */
    readonly hasTestsScript: boolean;
    /** The literal url line, when the url names a scheme and host. */
    readonly url: CollectionLine | null;
    /** The literal credential line, when `http.auth` holds one. */
    readonly credential: CollectionLine | null;
}

/** One variable entry from an OpenCollection environment file. */
export interface EnvironmentVariable {
    /** The variable name. */
    readonly name: string;
    /** The literal value, or an empty string when the entry has none. */
    readonly value: string;
    /** Whether the entry is marked `secret: true`. */
    readonly secret: boolean;
    /** 1-based line of the entry. */
    readonly line: number;
}

/** The sections the reader follows and the fields it fills as it goes. */
interface RequestDraft {
    readonly section: string;
    readonly name: string;
    readonly hasAssertions: boolean;
    readonly hasTestsScript: boolean;
    readonly url: CollectionLine | null;
    readonly credential: CollectionLine | null;
    readonly authIndent: number | null;
}

/** A top-level YAML section heading. */
const TOP_SECTION = /^([A-Za-z]\w*):[ \t]*$/u;

/** The credential keys an auth block can hold. */
const CREDENTIAL_KEY =
    /^[ \t]+(token|password|apiKey|api_key|clientSecret):[ \t]*(\S.*)$/u;

/** The unquoted value of a YAML scalar. */
function yamlValue(raw: string): string {
    return raw.trim().replace(/^["']/u, "").replace(/["']$/u, "");
}

/** Whether a file's content is an OpenCollection http request. */
function isRequest(content: string): boolean {
    return (
        /^info:[ \t]*$/mu.test(content) &&
        /^http:[ \t]*$/mu.test(content) &&
        /^[ \t]+type:[ \t]*http\b/mu.test(content)
    );
}

/** Leading whitespace length of a line. */
function indentOf(line: string): number {
    return line.length - line.trimStart().length;
}

/** Whether the `code:` block below its header line holds any text. */
function codeBlockHasText(
    lines: readonly string[],
    header: number,
    indent: number,
): boolean {
    for (let index = header + 1; index < lines.length; index++) {
        const line = lines[index]!;
        if (line.trim() === "") {
            continue;
        }
        return indentOf(line) > indent;
    }
    return false;
}

/** Whether a `type: tests` entry at `from` carries non-blank code. */
function scriptHasCode(lines: readonly string[], from: number): boolean {
    for (let index = from + 1; index < lines.length; index++) {
        const line = lines[index]!;
        if (/^[ \t]*-[ \t]+\w+:/u.test(line)) {
            return false;
        }
        const header = /^([ \t]+)code:[ \t]*\|-?[ \t]*$/u.exec(line);
        if (header !== null) {
            return codeBlockHasText(lines, index, header[1]!.length);
        }
    }
    return false;
}

/** The `name` field of an `info` line, or null when the line names none. */
function readInfoName(line: string): string | null {
    const field = /^[ \t]+name:[ \t]*(\S.*)$/u.exec(line);
    return field === null ? null : yamlValue(field[1]!);
}

/** The next `auth` block indent after one `http` line. */
function nextAuthIndent(
    line: string,
    authIndent: number | null,
): number | null {
    const indent = indentOf(line);
    if (authIndent !== null && line.trim() !== "" && indent <= authIndent) {
        return null;
    }
    if (/^[ \t]+auth:[ \t]*$/u.test(line)) {
        return indent;
    }
    return authIndent;
}

/** A literal url line, or null when the line is not a literal url. */
function literalUrl(line: string, index: number): CollectionLine | null {
    const urlField = /^[ \t]+url:[ \t]*(\S.*)$/u.exec(line);
    const value = yamlValue(urlField?.[1] ?? "");
    // A templated authority (`https://{{host}}/...`) is not a literal host.
    if (urlField !== null && /^https?:\/\/(?!\{\{)/u.test(value)) {
        return { line: index + 1, text: line.trim() };
    }
    return null;
}

/** A literal credential line inside the auth block, or null. */
function literalCredential(
    line: string,
    index: number,
    authIndent: number | null,
): CollectionLine | null {
    if (authIndent === null) {
        return null;
    }
    const found = CREDENTIAL_KEY.exec(line);
    const value = yamlValue(found?.[2] ?? "");
    if (found !== null && value !== "" && !value.startsWith("{{")) {
        return {
            line: index + 1,
            text: `${found[1]}: <literal>`,
        };
    }
    return null;
}

/** Apply one line of the `http` section: url and auth credential. */
function readHttpLine(
    line: string,
    index: number,
    draft: RequestDraft,
): RequestDraft {
    const authIndent = nextAuthIndent(line, draft.authIndent);
    const url = literalUrl(line, index) ?? draft.url;
    const credential =
        literalCredential(line, index, authIndent) ?? draft.credential;
    return { ...draft, authIndent, url, credential };
}

/** Apply one line of the `runtime` section: assertions and tests scripts. */
function readRuntimeLine(
    lines: readonly string[],
    line: string,
    index: number,
    draft: RequestDraft,
): RequestDraft {
    const hasAssertions =
        draft.hasAssertions || /^[ \t]+-[ \t]+expression:/u.test(line);
    const script = /^[ \t]+-[ \t]+type:[ \t]*(\S.*)$/u.exec(line);
    const hasTestsScript =
        draft.hasTestsScript ||
        (script !== null &&
            yamlValue(script[1]!) === "tests" &&
            scriptHasCode(lines, index));
    return { ...draft, hasAssertions, hasTestsScript };
}

/** The last path segment of a repo-relative path. */
function fileName(path: string): string {
    let end = path.length;
    while (end > 0 && path.charAt(end - 1) === "/") {
        end -= 1;
    }
    const trimmed = path.slice(0, end);
    const index = trimmed.lastIndexOf("/");
    return index === -1 ? trimmed : trimmed.slice(index + 1);
}

/** Apply one source line to the request draft. */
function applyRequestLine(
    lines: readonly string[],
    line: string,
    index: number,
    draft: RequestDraft,
): RequestDraft {
    const top = TOP_SECTION.exec(line);
    if (top !== null) {
        return { ...draft, section: top[1]!, authIndent: null };
    }
    if (draft.section === "info") {
        const name = readInfoName(line);
        return name === null ? draft : { ...draft, name };
    }
    if (draft.section === "http") {
        return readHttpLine(line, index, draft);
    }
    if (draft.section === "runtime") {
        return readRuntimeLine(lines, line, index, draft);
    }
    return draft;
}

/**
 * Read the parts of one OpenCollection request.
 *
 * @param root0 the parameter object
 * @param root0.path Repo-relative path, for the name fallback.
 * @param root0.content Full contents of the file.
 * @returns The request, or `null` when the content is not an http request.
 */
export function readCollectionRequest({
    path,
    content,
}: {
    readonly path: string;
    readonly content: string;
}): CollectionRequest | null {
    if (!isRequest(content)) {
        return null;
    }
    const lines = content.split("\n");
    let draft: RequestDraft = {
        section: "",
        name: "",
        hasAssertions: false,
        hasTestsScript: false,
        url: null,
        credential: null,
        authIndent: null,
    };

    for (const [index, line] of lines.entries()) {
        draft = applyRequestLine(lines, line, index, draft);
    }

    return {
        name: draft.name === "" ? fileName(path) : draft.name,
        hasAssertions: draft.hasAssertions,
        hasTestsScript: draft.hasTestsScript,
        url: draft.url,
        credential: draft.credential,
    };
}

/** Whether a path is an OpenCollection environment file. */
export function isEnvironmentPath(path: string): boolean {
    return /(?:^|\/)environments\//u.test(path) && /\.ya?ml$/u.test(path);
}

/** Apply one `key: value` field to the variable being read, if any. */
function applyEnvironmentField({
    current,
    key,
    raw,
}: {
    current: EnvironmentVariable | null;
    key: string;
    raw: string;
}): EnvironmentVariable | null {
    if (current === null) {
        return null;
    }
    const value = yamlValue(raw);
    if (key === "name") {
        return { ...current, name: value };
    }
    if (key === "value") {
        return { ...current, value };
    }
    if (key === "secret") {
        return { ...current, secret: value === "true" };
    }
    return current;
}

/** The variables declared in an OpenCollection environment file. */
export function readEnvironmentVariables(
    content: string,
): EnvironmentVariable[] {
    const entries: EnvironmentVariable[] = [];
    let current: EnvironmentVariable | null = null;

    for (const [index, line] of content.split("\n").entries()) {
        const item = /^[ \t]*-[ \t]+(\w+):[ \t]*(\S.*)?$/u.exec(line);
        if (item !== null) {
            if (current !== null) {
                entries.push(current);
            }
            current = {
                name: "",
                value: "",
                secret: false,
                line: index + 1,
            };
            current = applyEnvironmentField({
                current,
                key: item[1]!,
                raw: item[2] ?? "",
            });
            continue;
        }
        const field = /^[ \t]+(\w+):[ \t]*(\S.*)?$/u.exec(line);
        if (field !== null) {
            current = applyEnvironmentField({
                current,
                key: field[1]!,
                raw: field[2] ?? "",
            });
        }
    }
    if (current !== null) {
        entries.push(current);
    }
    return entries;
}
