// Tests for standards/duplicate-shapes.mjs: a condition or optional-spread
// shape repeated in one file is one decision written twice.
// Run: node --test runtime/lib/duplicate-shapes.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import {
    duplicateConditionals,
    duplicateConditionalsRule,
    optionalSpreadDuplicationRule,
    optionalSpreadDuplications,
} from "../../standards/duplicate-shapes.mjs";

interface Node {
    type: string;
    [key: string]: unknown;
}

const ident = (name: string): Node => ({ type: "Identifier", name });
const literal = (value: unknown): Node => ({ type: "Literal", value });
const block = (...body: Node[]): Node => ({ type: "BlockStatement", body });
const expr = (expression: Node): Node => ({
    type: "ExpressionStatement",
    expression,
});
const ifStmt = (test: Node): Node => ({
    type: "IfStatement",
    test,
    consequent: block(),
    alternate: null,
});
const ternary = (test: Node): Node => ({
    type: "ConditionalExpression",
    test,
    consequent: literal(1),
    alternate: literal(2),
});
const whileStmt = (test: Node): Node => ({
    type: "WhileStatement",
    test,
    body: block(),
});
const unary = (operator: string, argument: Node): Node => ({
    type: "UnaryExpression",
    operator,
    argument,
    prefix: true,
});
const binary = (operator: string, left: Node, right: Node): Node => ({
    type: "BinaryExpression",
    operator,
    left,
    right,
});
const object = (...properties: Node[]): Node => ({
    type: "ObjectExpression",
    properties,
});
const prop = (name: string, value: Node, shorthand = false): Node => ({
    type: "Property",
    key: ident(name),
    value,
    kind: "init",
    computed: false,
    shorthand,
});
const spread = (argument: Node): Node => ({ type: "SpreadElement", argument });
const optionalSpread = (name: string): Node =>
    spread({
        type: "ConditionalExpression",
        test: binary("!==", ident(name), ident("undefined")),
        consequent: object(prop(name, ident(name), true)),
        alternate: object(),
    });
const program = (...body: Node[]): Node => ({
    type: "Program",
    body,
    sourceType: "module",
});
const line = (value: number): { start: { line: number } } => ({
    start: { line: value },
});

function withLines(nodes: Node[], start = 1): Node[] {
    nodes.forEach((node, index) => {
        node.loc = line(start + index);
    });
    return nodes;
}

/** Source text for the test nodes: their identifier/literal names. */
function textOf(node: unknown): string {
    const typed = node as Node;
    if (typed.type === "Identifier") {
        return String(typed.name);
    }
    if (typed.type === "Literal") {
        return String(typed.value);
    }
    if (typed.type === "UnaryExpression") {
        return `${String(typed.operator)}${textOf(typed.argument)}`;
    }
    if (typed.type === "BinaryExpression") {
        return `${textOf(typed.left)}${String(typed.operator)}${textOf(typed.right)}`;
    }
    if (typed.type === "MemberExpression") {
        return `${textOf(typed.object)}.${textOf(typed.property)}`;
    }
    if (typed.type === "LogicalExpression") {
        return `${textOf(typed.left)}${String(typed.operator)}${textOf(typed.right)}`;
    }
    return "";
}

const logical = (left: string, right: string): Node => ({
    type: "LogicalExpression",
    operator: "&&",
    left: ident(left),
    right: ident(right),
});

test("a composite condition repeated three times reports the duplicates", () => {
    // Arrange
    const nodes = withLines([
        ifStmt(logical("a", "b")),
        ifStmt(logical("a", "b")),
        ifStmt(logical("a", "b")),
    ]);

    // Act
    const findings = duplicateConditionals({
        root: program(...nodes),
        text: textOf,
    });

    // Assert
    assert.equal(findings.length, 2);
    assert.deepEqual(findings[0]?.condition, "a&&b");
    assert.equal(findings[0]?.firstLine, 1);
});

test("two occurrences are ordinary code, not a repeated decision", () => {
    // Arrange
    const nodes = withLines([
        ifStmt(logical("a", "b")),
        ifStmt(logical("a", "b")),
    ]);

    // Act
    const findings = duplicateConditionals({
        root: program(...nodes),
        text: textOf,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("a simple guard repeated is not a duplicate decision", () => {
    // Arrange
    const nodes = withLines([
        ifStmt(unary("!", ident("input"))),
        ifStmt(unary("!", ident("input"))),
        ifStmt(unary("!", ident("input"))),
    ]);

    // Act
    const findings = duplicateConditionals({
        root: program(...nodes),
        text: textOf,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("whitespace and outer parentheses normalise to the same condition", () => {
    // Arrange
    const nodes = withLines([
        ifStmt(logical("a", "b")),
        ifStmt(logical("a", "b")),
        ifStmt(logical("a", "b")),
    ]);

    // Act
    const findings = duplicateConditionals({
        root: program(...nodes),
        text: () => "( a && b )",
    });

    // Assert
    assert.equal(findings.length, 2);
    assert.equal(findings[0]?.condition, "a&&b");
});

test("different conditions do not report", () => {
    // Arrange
    const nodes = withLines([
        ifStmt(logical("a", "b")),
        ifStmt(logical("b", "c")),
        ifStmt(logical("c", "d")),
    ]);

    // Act
    const findings = duplicateConditionals({
        root: program(...nodes),
        text: textOf,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("a single condition does not report", () => {
    // Act
    const findings = duplicateConditionals({
        root: program(ifStmt(logical("a", "b"))),
        text: textOf,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("literal loop tests are not duplicate decisions", () => {
    // Arrange
    const first = whileStmt(literal(true));
    const second = whileStmt(literal(true));
    const third = whileStmt(literal(true));
    withLines([first, second, third]);

    // Act
    const findings = duplicateConditionals({
        root: program(first, second, third),
        text: textOf,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("three occurrences of an identifier are not composite", () => {
    // Arrange
    const nodes = withLines([
        ifStmt(ident("ready")),
        ternary(ident("ready")),
        ifStmt(ident("ready")),
    ]);

    // Act
    const findings = duplicateConditionals({
        root: program(...nodes),
        text: textOf,
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("a composite condition repeated across functions still reports", () => {
    // Arrange
    const nodes = withLines([
        ifStmt(logical("a", "b")),
        ifStmt(logical("a", "b")),
        ifStmt(logical("a", "b")),
    ]);
    const fn = (body: Node): Node => ({
        type: "FunctionDeclaration",
        id: ident("run"),
        params: [],
        body: block(expr(body)),
    });

    // Act
    const findings = duplicateConditionals({
        root: program(...nodes.map(fn)),
        text: textOf,
    });

    // Assert
    assert.equal(findings.length, 2);
});

test("the duplicate-conditional rule reports through ESLint", () => {
    // Arrange
    const nodes = withLines(
        [
            ifStmt(logical("a", "b")),
            ifStmt(logical("a", "b")),
            ifStmt(logical("a", "b")),
        ],
        4,
    );
    const reports: Array<{ node: unknown; data: unknown }> = [];
    const context = {
        sourceCode: {
            getText: (node: Node) =>
                node.type === "IfStatement" ||
                node.type === "LogicalExpression" ||
                node.type === "Identifier"
                    ? "a && b"
                    : "",
        },
        report: (descriptor: { node: unknown; data: unknown }) =>
            reports.push(descriptor),
    };

    // Act
    (
        duplicateConditionalsRule.create(context) as {
            // eslint-disable-next-line @typescript-eslint/naming-convention -- visitor API key
            Program: (root: Node) => void;
        }
    ).Program(program(...nodes));

    // Assert
    assert.equal(reports.length, 2);
    assert.deepEqual(reports[0]?.data, {
        condition: "a&&b",
        firstLine: "4",
    });
});

test("two optional spreads report the repetition", () => {
    // Arrange
    const first = optionalSpread("a");
    const second = optionalSpread("b");
    withLines([first, second]);

    // Act
    const findings = optionalSpreadDuplications({
        root: program(expr(first), expr(second)),
    });

    // Assert
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.count, 2);
});

test("one optional spread is silent", () => {
    // Act
    const findings = optionalSpreadDuplications({
        root: program(expr(optionalSpread("a"))),
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("an optional spread with a non-shorthand value is silent", () => {
    // Arrange
    const shape = (name: string): Node =>
        spread({
            type: "ConditionalExpression",
            test: binary("!==", ident(name), ident("undefined")),
            consequent: object(prop(name, ident("other"))),
            alternate: object(),
        });
    const first = shape("a");
    const second = shape("b");
    withLines([first, second]);

    // Act
    const findings = optionalSpreadDuplications({
        root: program(expr(first), expr(second)),
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("an optional spread with a non-empty alternate is silent", () => {
    // Arrange
    const shape = (name: string): Node =>
        spread({
            type: "ConditionalExpression",
            test: binary("!==", ident(name), ident("undefined")),
            consequent: object(prop(name, ident(name), true)),
            alternate: object(prop("extra", literal(1))),
        });
    const first = shape("a");
    const second = shape("b");
    withLines([first, second]);

    // Act
    const findings = optionalSpreadDuplications({
        root: program(expr(first), expr(second)),
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("a plain object spread is not an optional spread", () => {
    // Arrange
    const first = spread(ident("base"));
    const second = spread(ident("other"));
    withLines([first, second]);

    // Act
    const findings = optionalSpreadDuplications({
        root: program(expr(first), expr(second)),
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("the optional-spread rule reports through ESLint", () => {
    // Arrange
    const first = optionalSpread("a");
    const second = optionalSpread("b");
    withLines([first, second]);
    const reports: Array<{ node: unknown; data: unknown }> = [];
    const context = {
        report: (descriptor: { node: unknown; data: unknown }) =>
            reports.push(descriptor),
    };

    // Act
    (
        optionalSpreadDuplicationRule.create(context) as {
            // eslint-disable-next-line @typescript-eslint/naming-convention -- visitor API key
            Program: (root: Node) => void;
        }
    ).Program(program(expr(first), expr(second)));

    // Assert
    assert.equal(reports.length, 1);
    assert.deepEqual(reports[0]?.data, { count: "2" });
});

// --- optional-spread shape boundaries --------------------------------------

function optionalSpreadWith(test: Node, name: string): Node {
    return spread({
        type: "ConditionalExpression",
        test,
        consequent: object(prop(name, ident(name), true)),
        alternate: object(),
    });
}

test("a loose inequality and a reversed comparison are the same shape", () => {
    // Arrange
    const loose = optionalSpreadWith(
        binary("!=", ident("a"), ident("undefined")),
        "a",
    );
    const reversed = optionalSpreadWith(
        binary("!==", ident("undefined"), ident("b")),
        "b",
    );
    withLines([loose, reversed]);

    // Act
    const findings = optionalSpreadDuplications({
        root: program(expr(loose), expr(reversed)),
    });

    // Assert
    assert.equal(findings.length, 1);
});

test("a conditional spread testing something else is not the shape", () => {
    // Arrange
    const first = optionalSpreadWith(
        binary("!==", ident("a"), ident("null")),
        "a",
    );
    const second = optionalSpreadWith(
        binary("!==", ident("b"), ident("null")),
        "b",
    );
    withLines([first, second]);

    // Act
    const findings = optionalSpreadDuplications({
        root: program(expr(first), expr(second)),
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("a spread of a non-conditional expression is not the shape", () => {
    // Arrange
    const first = spread(ident("base"));
    const second = spread(ident("other"));
    withLines([first, second]);

    // Act
    const findings = optionalSpreadDuplications({
        root: program(expr(first), expr(second)),
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("a conditional spread with a non-object consequent is not the shape", () => {
    // Arrange
    const first = spread({
        type: "ConditionalExpression",
        test: binary("!==", ident("a"), ident("undefined")),
        consequent: ident("a"),
        alternate: object(),
    });
    const second = spread({
        type: "ConditionalExpression",
        test: binary("!==", ident("b"), ident("undefined")),
        consequent: ident("b"),
        alternate: object(),
    });
    withLines([first, second]);

    // Act
    const findings = optionalSpreadDuplications({
        root: program(expr(first), expr(second)),
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("a conditional spread with a non-inequality test is not the shape", () => {
    // Arrange
    const first = optionalSpreadWith(ident("a"), "a");
    const second = optionalSpreadWith(
        binary("===", ident("b"), ident("undefined")),
        "b",
    );
    withLines([first, second]);

    // Act
    const findings = optionalSpreadDuplications({
        root: program(expr(first), expr(second)),
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("an empty root is safe", () => {
    // Act
    const findings = duplicateConditionals({
        root: null,
        text: () => "a && b",
    });

    // Assert
    assert.deepEqual(findings, []);
});

test("the rule falls back to getSourceCode", () => {
    // Arrange
    const reports: unknown[] = [];
    const context = {
        getSourceCode: () => ({ getText: () => "a && b" }),
        report: (descriptor: unknown) => reports.push(descriptor),
    };
    const rule = duplicateConditionalsRule.create(context) as unknown as {
        // eslint-disable-next-line @typescript-eslint/naming-convention -- visitor API key
        Program: (root: Node) => void;
    };

    // Act
    rule.Program(program());

    // Assert
    assert.deepEqual(reports, []);
});

test("a condition without a location reports line zero", () => {
    // Arrange
    const first = ifStmt(logical("a", "b"));
    const second = ifStmt(logical("a", "b"));
    const third = ifStmt(logical("a", "b"));

    // Act
    const findings = duplicateConditionals({
        root: program(first, second, third),
        text: textOf,
    });

    // Assert
    assert.equal(findings[0]?.firstLine, 0);
});
