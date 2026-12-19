// Tests for standards/cognitive-complexity.mjs: the published metric on
// hand-built AST shapes. The real-parser fidelity lives in the corpus fixture
// (runtime/cognitive-fixture.test.mts); these cases pin each rule of the paper
// so a divergence names the construct at fault.
// Run: node --test runtime/lib/cognitive-complexity.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import {
    cognitiveComplexities,
    cognitiveComplexityRule,
    type CognitiveReportDescriptor,
} from "../../standards/cognitive-complexity.mjs";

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
const ret = (argument: Node | null = null): Node => ({
    type: "ReturnStatement",
    argument,
});
const call = (callee: Node, args: Node[] = []): Node => ({
    type: "CallExpression",
    callee,
    arguments: args,
    optional: false,
});
const member = (object: Node, property: Node, computed = false): Node => ({
    type: "MemberExpression",
    object,
    property,
    computed,
    optional: false,
});
const logical = (operator: string, left: Node, right: Node): Node => ({
    type: "LogicalExpression",
    operator,
    left,
    right,
});
const ternary = (test: Node, consequent: Node, alternate: Node): Node => ({
    type: "ConditionalExpression",
    test,
    consequent,
    alternate,
});
const ifStmt = (
    test: Node,
    consequent: Node,
    alternate: Node | null = null,
): Node => ({ type: "IfStatement", test, consequent, alternate });
const fnDecl = (name: string, body: Node): Node => ({
    type: "FunctionDeclaration",
    id: ident(name),
    params: [],
    body,
    generator: false,
    async: false,
});
const program = (...body: Node[]): Node => ({
    type: "Program",
    body,
    sourceType: "module",
});
const arrow = (body: Node): Node => ({
    type: "ArrowFunctionExpression",
    id: null,
    params: [],
    body,
    expression: false,
    async: false,
});
const declare = (name: string, init: Node): Node => ({
    type: "VariableDeclaration",
    kind: "const",
    declarations: [{ type: "VariableDeclarator", id: ident(name), init }],
});

/** The score attributed to the named function in a one-function program. */
function scoreOf(fn: Node, name: string): number | undefined {
    return cognitiveComplexities(program(fn)).find(
        (entry) => entry.name === name,
    )?.score;
}

test("a function with linear flow scores zero", () => {
    // Arrange
    const fn = fnDecl("plain", block(ret(literal(1))));

    // Act
    const actual = scoreOf(fn, "plain");

    // Assert
    assert.equal(actual, 0);
});

// Why use assertion-in-loop here: the table is one behaviour — the paper's
// increment and nesting rules — and the row label names the construct at fault.
test("each structural, hybrid and fundamental increment follows the paper", () => {
    // Arrange — one function per row, all at top level unless the label nests.
    const rows: Array<[string, Node, number]> = [
        ["if", block(ifStmt(ident("a"), block(ret()))), 1],
        [
            "if nested in if",
            block(ifStmt(ident("a"), block(ifStmt(ident("b"), block())))),
            3,
        ],
        ["if with else", block(ifStmt(ident("a"), block(), block())), 2],
        [
            "if / else if / else",
            block(
                ifStmt(
                    ident("a"),
                    block(),
                    ifStmt(ident("b"), block(), block()),
                ),
            ),
            3,
        ],
        [
            "four nested ifs",
            block(
                ifStmt(
                    ident("a"),
                    block(
                        ifStmt(
                            ident("b"),
                            block(
                                ifStmt(
                                    ident("c"),
                                    block(ifStmt(ident("d"), block())),
                                ),
                            ),
                        ),
                    ),
                ),
            ),
            10,
        ],
        [
            "ternary",
            block(expr(ternary(ident("a"), literal(1), literal(2)))),
            1,
        ],
        [
            "nested ternary",
            block(
                expr(
                    ternary(
                        ident("a"),
                        ternary(ident("b"), literal(1), literal(2)),
                        literal(3),
                    ),
                ),
            ),
            3,
        ],
        [
            "switch with three cases",
            block({
                type: "SwitchStatement",
                discriminant: ident("a"),
                cases: [
                    {
                        type: "SwitchCase",
                        test: literal(1),
                        consequent: [ret()],
                    },
                    {
                        type: "SwitchCase",
                        test: literal(2),
                        consequent: [ret()],
                    },
                    { type: "SwitchCase", test: null, consequent: [ret()] },
                ],
            }),
            1,
        ],
        [
            "while nested in for",
            block({
                type: "ForStatement",
                init: null,
                test: null,
                update: null,
                body: {
                    type: "WhileStatement",
                    test: ident("a"),
                    body: block(),
                },
            }),
            3,
        ],
        [
            "do while",
            block({
                type: "DoWhileStatement",
                test: ident("a"),
                body: block(),
            }),
            1,
        ],
        [
            "catch",
            block({
                type: "TryStatement",
                block: block(),
                handler: {
                    type: "CatchClause",
                    param: ident("error"),
                    body: block(),
                },
                finalizer: block(),
            }),
            1,
        ],
        [
            "if nested in catch",
            block({
                type: "TryStatement",
                block: block(),
                handler: {
                    type: "CatchClause",
                    param: ident("error"),
                    body: block(ifStmt(ident("a"), block())),
                },
                finalizer: null,
            }),
            3,
        ],
        [
            "unlabeled break",
            block({
                type: "WhileStatement",
                test: ident("a"),
                body: block({ type: "BreakStatement", label: null }),
            }),
            1,
        ],
        [
            "labeled continue",
            block({
                type: "ForStatement",
                init: null,
                test: null,
                update: null,
                body: block({
                    type: "ContinueStatement",
                    label: ident("outer"),
                }),
            }),
            2,
        ],
        [
            "same-operator logical run",
            block(
                ifStmt(
                    logical(
                        "&&",
                        logical("&&", ident("a"), ident("b")),
                        ident("c"),
                    ),
                    block(),
                ),
            ),
            2,
        ],
        [
            "mixed logical operators",
            block(
                ifStmt(
                    logical(
                        "||",
                        logical("&&", ident("a"), ident("b")),
                        ident("c"),
                    ),
                    block(),
                ),
            ),
            3,
        ],
        [
            "parenthesised logical run is its own sequence",
            block(
                ifStmt(
                    logical(
                        "&&",
                        ident("a"),
                        logical("||", ident("b"), ident("c")),
                    ),
                    block(),
                ),
            ),
            3,
        ],
        [
            "nullish coalescing is ignored",
            block(ifStmt(logical("??", ident("a"), ident("b")), block())),
            1,
        ],
        [
            "optional chaining is ignored",
            block(
                ifStmt(
                    { ...member(ident("a"), ident("b")), optional: true },
                    block(),
                ),
            ),
            1,
        ],
        [
            "if inside else block",
            block(
                ifStmt(ident("a"), block(), block(ifStmt(ident("b"), block()))),
            ),
            4,
        ],
        [
            "if inside a switch case",
            block({
                type: "SwitchStatement",
                discriminant: ident("a"),
                cases: [
                    {
                        type: "SwitchCase",
                        test: literal(1),
                        consequent: [ifStmt(ident("b"), block())],
                    },
                ],
            }),
            3,
        ],
    ];

    for (const [label, body, expected] of rows) {
        // Act
        const actual = scoreOf(fnDecl("subject", body), "subject");

        // Assert
        assert.equal(actual, expected, label);
    }
});

test("a logical run counts in a return and in an ordinary expression", () => {
    // Arrange
    const fn = fnDecl(
        "subject",
        block(
            ret(logical("&&", ident("a"), ident("b"))),
            expr(logical("||", ident("c"), ident("d"))),
        ),
    );

    // Act
    const actual = scoreOf(fn, "subject");

    // Assert
    assert.equal(actual, 2);
});

test("direct recursion is one fundamental increment", () => {
    // Arrange
    const fn = fnDecl(
        "walk",
        block(ifStmt(ident("a"), block(ret(call(ident("walk")))))),
    );

    // Act
    const actual = scoreOf(fn, "walk");

    // Assert
    assert.equal(actual, 2);
});

test("a quoted object key names the function", () => {
    // Arrange
    const method = {
        type: "Property",
        key: literal("save"),
        computed: false,
        value: arrow(block(ret(literal(1)))),
        method: true,
        shorthand: false,
        kind: "init",
    };
    const model = {
        type: "VariableDeclaration",
        kind: "const",
        declarations: [
            {
                type: "VariableDeclarator",
                id: ident("model"),
                init: { type: "ObjectExpression", properties: [method] },
            },
        ],
    };

    // Act
    const scores = cognitiveComplexities(program(model));

    // Assert
    assert.deepEqual(
        scores.map(({ name }) => name),
        ["save"],
    );
});

test("an assigned function expression takes its target's name", () => {
    // Arrange
    const assignment = {
        type: "AssignmentExpression",
        operator: "=",
        left: ident("walk"),
        right: arrow(block(ifStmt(ident("a"), block()))),
    };

    // Act
    const scores = cognitiveComplexities(program(expr(assignment)));

    // Assert
    assert.deepEqual(
        scores.map(({ name, score }) => [name, score]),
        [["walk", 1]],
    );
});

test("a private method is named and its this-call counts as recursion", () => {
    // Arrange
    const method = {
        type: "MethodDefinition",
        key: { type: "PrivateIdentifier", name: "walk" },
        value: {
            type: "FunctionExpression",
            id: null,
            params: [],
            body: block(
                ret(
                    call(
                        member(
                            { type: "ThisExpression" },
                            { type: "PrivateIdentifier", name: "walk" },
                        ),
                    ),
                ),
            ),
            generator: false,
            async: false,
        },
        kind: "method",
        computed: false,
        static: false,
    };

    // Act
    const actual = cognitiveComplexities(
        program({
            type: "ClassDeclaration",
            id: ident("C"),
            body: { type: "ClassBody", body: [method] },
        }),
    ).find((entry) => entry.name === "#walk")?.score;

    // Assert
    assert.equal(actual, 1);
});

test("an anonymous unit is named and never treated as recursive", () => {
    // Arrange
    const anonymous = {
        type: "FunctionExpression",
        id: null,
        params: [],
        body: block(ret(literal(1))),
        generator: false,
        async: false,
    };

    // Act
    const scores = cognitiveComplexities(
        program({ type: "ExportDefaultDeclaration", declaration: anonymous }),
    );

    // Assert
    assert.deepEqual(
        scores.map(({ name, score }) => [name, score]),
        [["<anonymous>", 0]],
    );
});

test("a call from a nested function is not the outer unit's recursion", () => {
    // Arrange — inner calls outer, but outer does not call inner: no cycle.
    const inner = fnDecl("inner", block(ret(call(ident("outer")))));
    const outer = fnDecl("outer", block(inner));

    // Act
    const scores = cognitiveComplexities(program(outer));

    // Assert
    assert.deepEqual(
        scores.map(({ name, score }) => [name, score]),
        [
            ["inner", 0],
            ["outer", 0],
        ],
    );
});

test("a method calling itself through this is recursion", () => {
    // Arrange
    const method = {
        type: "MethodDefinition",
        key: ident("walk"),
        value: {
            type: "FunctionExpression",
            id: null,
            params: [],
            body: block(
                ret(call(member({ type: "ThisExpression" }, ident("walk")))),
            ),
            generator: false,
            async: false,
        },
        kind: "method",
        computed: false,
        static: false,
    };

    // Act
    const actual = cognitiveComplexities(
        program({
            type: "ClassDeclaration",
            id: ident("C"),
            body: { type: "ClassBody", body: [method] },
        }),
    ).find((entry) => entry.name === "walk")?.score;

    // Assert
    assert.equal(actual, 1);
});

test("a lambda joins the enclosing unit and raises its nesting level", () => {
    // Arrange
    const outer = fnDecl(
        "outer",
        block(declare("inner", arrow(block(ifStmt(ident("b"), block()))))),
    );

    // Act
    const scores = cognitiveComplexities(program(outer));

    // Assert
    assert.deepEqual(
        scores.map(({ name, score }) => [name, score]),
        [["outer", 2]],
    );
});

test("a function declaration nested in a unit is its own unit", () => {
    // Arrange
    const inner = fnDecl("inner", block(ifStmt(ident("b"), block())));
    const outer = fnDecl("outer", block(inner));

    // Act
    const scores = cognitiveComplexities(program(outer));

    // Assert
    assert.deepEqual(
        scores.map(({ name, score }) => [name, score]),
        [
            ["inner", 2],
            ["outer", 0],
        ],
    );
});

test("a top-level function expression is a unit of its own", () => {
    // Arrange
    const subject = arrow(block(ifStmt(ident("a"), block())));

    // Act
    const scores = cognitiveComplexities(program(declare("subject", subject)));

    // Assert
    assert.deepEqual(
        scores.map(({ name, score }) => [name, score]),
        [["subject", 1]],
    );
});

test("flow nesting and lambda nesting compound", () => {
    // Arrange
    const outer = fnDecl(
        "outer",
        block(
            ifStmt(
                ident("a"),
                block(
                    declare("inner", arrow(block(ifStmt(ident("b"), block())))),
                ),
            ),
        ),
    );

    // Act
    const scores = cognitiveComplexities(program(outer));

    // Assert
    assert.deepEqual(
        scores.map(({ name, score }) => [name, score]),
        [["outer", 4]],
    );
});

/** `depth` nested ifs, outermost first: the paper's weights score it triangularly. */
function nestedIfs(depth: number): Node {
    let body: Node = block();
    for (let level = depth; level >= 1; level -= 1) {
        body = block(ifStmt(ident(`c${level}`), body));
    }
    return body;
}

/** Drive the rule's `Program` visitor over one program, collecting reports. */
function ruleReports(programNode: Node): CognitiveReportDescriptor[] {
    const reports: CognitiveReportDescriptor[] = [];
    cognitiveComplexityRule
        .create({
            options: [],
            report: (descriptor) => reports.push(descriptor),
        })
        .Program(programNode);
    return reports;
}

test("the rule's default maximum is ten, inclusive", () => {
    // Arrange — ten is four nested ifs; eleven adds an else to the outermost.
    const ten = fnDecl("subject", nestedIfs(4));
    const eleven = fnDecl(
        "subject",
        block(ifStmt(ident("a"), nestedIfs(3), block())),
    );

    // Act
    const [atTen, atEleven] = [
        ruleReports(program(ten)),
        ruleReports(program(eleven)),
    ];

    // Assert
    assert.deepEqual(atTen, [], "ten sits on the documented default");
    assert.equal(atEleven.length, 1, "eleven is one past it");
});

test("the rule reports on the function node, named and scored", () => {
    // Arrange — the report drives the editor annotation, so its node matters.
    const fn = fnDecl(
        "subject",
        block(ifStmt(ident("a"), nestedIfs(3), block())),
    );

    // Act
    const [report] = ruleReports(program(fn));

    // Assert
    assert.ok(report, "eleven reports at the default maximum");
    assert.equal(report.node, fn, "the finding is attached to the function");
    assert.deepEqual(report.data, {
        name: "subject",
        score: "11",
        max: "10",
    });
});

test("a non-string literal key names nothing, so the unit is anonymous", () => {
    // Arrange — `{ 1: () => {} }` has a literal key a reader cannot name.
    const method = {
        type: "Property",
        key: literal(1),
        computed: false,
        value: arrow(block(ret(literal(1)))),
        method: true,
        shorthand: false,
        kind: "init",
    };

    // Act
    const scores = cognitiveComplexities(
        program(
            declare("model", {
                type: "ObjectExpression",
                properties: [method],
            }),
        ),
    );

    // Assert
    assert.deepEqual(
        scores.map(({ name }) => name),
        ["<anonymous>"],
    );
});

test("the rule message names extracting ternaries and note-building into helpers", () => {
    // Act
    const message = cognitiveComplexityRule.meta.messages.tooComplex;

    // Assert
    assert.equal(
        message,
        '"{{name}}" has cognitive complexity {{score}} (max {{max}}). Flatten the nesting, extract the deep branch, or move branch-heavy ternaries and note-building decisions into named helpers; a guard clause is usually cheaper than an else.',
    );
});

test("position metadata keys are not walked as AST children", () => {
    // Arrange — each skipped key holds a node-shaped object that would score
    // as a second unit if the walker treated it as a child.
    const ghost = fnDecl("ghost", block(ret(literal(1))));
    const fn = {
        ...fnDecl("real", block(ret(literal(1)))),
        loc: ghost,
        range: ghost,
        start: ghost,
        end: ghost,
    };

    // Act
    const names = cognitiveComplexities(program(fn)).map(({ name }) => name);

    // Assert
    assert.deepEqual(names, ["real"]);
});

test("non-node child values are ignored by the walker", () => {
    // Arrange — junk in a child array and on a child property.
    const fn = {
        ...fnDecl("real", block(ret(literal(1)))),
        extra: [null, 1, "text", { notAType: true }],
        metadata: { type: 42 },
    };

    // Act
    const names = cognitiveComplexities(program(fn)).map(({ name }) => name);

    // Assert
    assert.deepEqual(names, ["real"]);
});
