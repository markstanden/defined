// core/regex-trial/census.mts — an AST census of regex sites.
//
// The regex-policy trial needs a trustworthy inventory before it judges any
// rule: every literal and every RegExp constructor, where it sits, whether it
// has a name, and the facts the candidate rules measure. A lexical scan cannot
// do this — a pattern inside a string or a comment is data, and `/` after a
// name is division — so the census reads the TypeScript syntax tree and reports
// nodes, not matches.
//
// Public surface:
//   analyseRegexSites({ path, text, density }) — every regex site in one
//   source file, in source order. Pure: no filesystem, no clock; the density
//   scorer is injected so core imports nothing outside.
//
// A "literal" is a `/pattern/flags` node. A "constructor" is `RegExp(...)` or
// `new RegExp(...)`; it is `interpolated` unless its pattern argument is
// statically known (a string literal, an expression-free template, or
// `String.raw` over one). An interpolated pattern has no static facts, so its
// captures, density and alternation width are reported as 0, 0 and 1.
//
// `named` follows the density rule's grammar-home idea: the site is bound to a
// variable, a class property, or an element of an array table bound to either.
//
// Malformed patterns are read too: an unmatched `)` is ignored and never pops
// the enclosing branch frame, so a later top-level alternation still counts.

import ts from "typescript";

/** Scores one static regex pattern's density; the house rule is injected. */
export type RegexDensityScorer = (pattern: string) => number;

/** One regex site, with the facts the policy trial measures. */
export interface RegexSite {
    /** Repo-relative file path, as supplied by the caller. */
    readonly path: string;
    /** 1-based line of the first character of the site. */
    readonly line: number;
    /** The literal (`/x/gu`) or the constructor call text. */
    readonly source: string;
    /** The static pattern text; "" when the pattern is interpolated. */
    readonly pattern: string;
    /** A regex literal, or a `RegExp(...)` constructor call. */
    readonly form: "literal" | "constructor";
    /** Constructor only: the pattern is not statically known. */
    readonly interpolated: boolean;
    /** Bound to a variable, class property, or array table. */
    readonly named: boolean;
    /** Capturing groups in the static pattern. */
    readonly captures: number;
    /** The density rule's score for the static pattern. */
    readonly density: number;
    /** Widest alternation at any depth; 1 when there is none. */
    readonly alternationWidth: number;
    /** Interpolated expression texts, in source order; [] when static. A
     * non-template argument contributes one fragment, its whole text. */
    readonly fragments: readonly string[];
    /** How the site is consumed at its call site. */
    readonly usage: RegexUsage;
}

/** How a regex site is consumed at its call site. */
export type RegexUsage = "test" | "extract" | "replace" | "other";

/** One source file to census. */
export interface CensusInput {
    /** Repo-relative path; it picks the grammar and labels the records. */
    readonly path: string;
    /** The file's source text. */
    readonly text: string;
    /** Scores one static pattern's density; injected from the house rule. */
    readonly density: RegexDensityScorer;
}

/** The facts derived from one static pattern. */
interface PatternFacts {
    readonly captures: number;
    readonly alternationWidth: number;
    readonly density: number;
}

/** Census every regex site in a source file, in source order. */
export function analyseRegexSites({
    path,
    text,
    density,
}: CensusInput): RegexSite[] {
    const sourceFile = ts.createSourceFile(
        path,
        text,
        ts.ScriptTarget.Latest,
        true,
        scriptKind(path),
    );
    const sites: RegexSite[] = [];

    visit(sourceFile);
    return sites;

    /** Walk the tree, recording literal and constructor sites. */
    function visit(node: ts.Node): void {
        if (ts.isRegularExpressionLiteral(node)) {
            sites.push(literalSite(node));
        } else if (isRegExpConstructor(node)) {
            sites.push(constructorSite(node));
        }
        ts.forEachChild(node, visit);
    }

    /** A `/pattern/flags` literal and its static pattern facts. */
    function literalSite(node: ts.RegularExpressionLiteral): RegexSite {
        const pattern = literalPattern(node.text);
        return {
            path,
            line: lineOf(node),
            source: node.text,
            pattern,
            form: "literal",
            interpolated: false,
            named: isNamed(node),
            fragments: [],
            usage: usageOf(node),
            ...facts(pattern, density),
        };
    }

    /** A `RegExp(...)` call: static when the pattern argument is known. */
    function constructorSite(
        node: ts.NewExpression | ts.CallExpression,
    ): RegexSite {
        const argument = node.arguments?.[0];
        const pattern = staticPattern(argument);
        return {
            path,
            line: lineOf(node),
            source: node.getText(sourceFile),
            pattern: pattern ?? "",
            form: "constructor",
            interpolated: pattern === null,
            named: isNamed(node),
            fragments: templateFragments(argument),
            usage: usageOf(node),
            ...(pattern === null ? EMPTY_FACTS : facts(pattern, density)),
        };
    }

    /** The expression texts inside an interpolated pattern argument. */
    function templateFragments(
        argument: ts.Expression | undefined,
    ): readonly string[] {
        const template =
            argument !== undefined && ts.isTaggedTemplateExpression(argument)
                ? argument.template
                : argument;
        if (template !== undefined && ts.isTemplateExpression(template)) {
            return template.templateSpans.map((span) =>
                span.expression.getText(sourceFile),
            );
        }
        // A concatenation or a whole-pattern variable has no spans: the
        // argument is the one expression to judge, never an empty list.
        return argument === undefined ? [] : [argument.getText(sourceFile)];
    }

    /** 1-based line of a node's first character. */
    function lineOf(node: ts.Node): number {
        const { line } = sourceFile.getLineAndCharacterOfPosition(
            node.getStart(sourceFile),
        );
        return line + 1;
    }
}

/** Facts for an unknown pattern: nothing static to measure. */
const EMPTY_FACTS: PatternFacts = {
    captures: 0,
    alternationWidth: 1,
    density: 0,
};

/** The SelectableScriptKind for a path; TS grammar unless it is plainly JS. */
function scriptKind(path: string): ts.ScriptKind {
    if (path.endsWith(".tsx")) {
        return ts.ScriptKind.TSX;
    }
    if (path.endsWith(".jsx")) {
        return ts.ScriptKind.JSX;
    }
    if (
        path.endsWith(".mts") ||
        path.endsWith(".ts") ||
        path.endsWith(".cts")
    ) {
        return ts.ScriptKind.TS;
    }
    return ts.ScriptKind.JS;
}

/** How a regex site is consumed at its call site. */
function usageOf(node: ts.Node): RegexUsage {
    const parent = node.parent;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
        return callUsage(parent.name.text);
    }
    if (
        ts.isCallExpression(parent) &&
        parent.arguments[0] === node &&
        ts.isPropertyAccessExpression(parent.expression)
    ) {
        return callUsage(parent.expression.name.text);
    }
    return "other";
}

/** Map a method name to the usage it implies. */
function callUsage(name: string): RegexUsage {
    if (name === "test") {
        return "test";
    }
    if (name === "exec" || name === "match" || name === "matchAll") {
        return "extract";
    }
    if (name === "replace" || name === "replaceAll") {
        return "replace";
    }
    return "other";
}

/** Whether a node is `RegExp(...)` or `new RegExp(...)`. */
function isRegExpConstructor(
    node: ts.Node,
): node is ts.NewExpression | ts.CallExpression {
    let callee: ts.Expression | undefined;
    if (ts.isNewExpression(node) || ts.isCallExpression(node)) {
        callee = node.expression;
    }
    return (
        callee !== undefined &&
        ts.isIdentifier(callee) &&
        callee.text === "RegExp"
    );
}

/** The pattern of a `/pattern/flags` literal, without the delimiters. */
function literalPattern(literal: string): string {
    const end = literal.lastIndexOf("/");
    return literal.slice(1, end);
}

/** The pattern argument when it is statically known, else `null`. */
function staticPattern(node: ts.Expression | undefined): string | null {
    if (node === undefined) {
        return "";
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        return node.text;
    }
    if (
        ts.isTaggedTemplateExpression(node) &&
        ts.isPropertyAccessExpression(node.tag) &&
        node.tag.getText() === "String.raw"
    ) {
        return ts.isNoSubstitutionTemplateLiteral(node.template)
            ? node.template.text
            : null;
    }
    return null;
}

/** Whether the site is bound to a name or an array/object table. */
function isNamed(node: ts.Node): boolean {
    let current: ts.Node = node;
    while (isNamingContainer(current.parent)) {
        current = current.parent;
    }
    const parent = current.parent;
    return ts.isVariableDeclaration(parent) || ts.isPropertyDeclaration(parent);
}

/** Whether a node can carry a grammar home up to its declaration. */
function isNamingContainer(node: ts.Node): boolean {
    return (
        ts.isArrayLiteralExpression(node) ||
        ts.isObjectLiteralExpression(node) ||
        ts.isPropertyAssignment(node) ||
        ts.isParenthesizedExpression(node) ||
        ts.isAsExpression(node) ||
        ts.isSatisfiesExpression(node)
    );
}

/** Capture, alternation and density facts for one static pattern. */
function facts(pattern: string, density: RegexDensityScorer): PatternFacts {
    const { captures, alternationWidth } = scanPattern(pattern);
    return { captures, alternationWidth, density: density(pattern) };
}

/** Count capturing groups and the widest alternation, respecting escapes. */
function scanPattern(pattern: string): {
    captures: number;
    alternationWidth: number;
} {
    let captures = 0;
    let width = 1;
    let inClass = false;
    const branches = [1];
    let index = 0;
    while (index < pattern.length) {
        index = stepPattern(index) + 1;
    }
    return {
        captures,
        alternationWidth: Math.max(width, branches[0]!),
    };

    /** Consume one pattern character, returning the last index it consumed. */
    function stepPattern(index: number): number {
        const character = pattern[index]!;
        if (character === "\\") {
            return index + 1;
        }
        return inClass
            ? stepClass(character, index)
            : stepOutside(character, index);
    }

    /** Consume one character inside a class: `]` closes it. */
    function stepClass(character: string, index: number): number {
        if (character === "]") {
            inClass = false;
        }
        return index;
    }

    /** Consume one character outside a class. */
    function stepOutside(character: string, index: number): number {
        switch (character) {
            case "[":
                inClass = true;
                return index;
            case "(":
                openGroup(index);
                return index;
            case ")":
                closeGroup();
                return index;
            case "|":
                addBranch();
                return index;
            default:
                return index;
        }
    }

    /** Open one group: count it when it captures, then start its branch count. */
    function openGroup(index: number): void {
        if (isCapturingGroup(pattern, index)) {
            captures += 1;
        }
        branches.push(1);
    }

    /** Close one group; an unmatched close leaves the top-level frame. */
    function closeGroup(): void {
        if (branches.length <= 1) {
            return;
        }
        width = Math.max(width, branches.pop()!);
    }

    /** Record one alternation in the current group. */
    function addBranch(): void {
        const last = branches.length - 1;
        branches[last] = branches[last]! + 1;
    }
}

/** Whether the group opening at `open` captures (named groups do). */
function isCapturingGroup(pattern: string, open: number): boolean {
    if (pattern[open + 1] !== "?") {
        return true;
    }
    if (pattern[open + 2] !== "<") {
        return false;
    }
    return pattern[open + 3] !== "=" && pattern[open + 3] !== "!";
}
