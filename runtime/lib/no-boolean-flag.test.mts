// Tests for standards/no-boolean-flag.mjs: a boolean parameter that selects
// behaviour is two decisions behind one name.
// Run: node --test runtime/lib/no-boolean-flag.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import {
    booleanFlags,
    noBooleanFlagRule,
    type BooleanFlag,
} from "../../standards/no-boolean-flag.mjs";

interface Node {
    type: string;
    [key: string]: unknown;
}

const ident = (name: string): Node => ({ type: "Identifier", name });
const booleanType = (): Node => ({
    type: "TSTypeAnnotation",
    typeAnnotation: { type: "TSBooleanKeyword" },
});
const booleanParam = (name: string, annotation = true): Node => ({
    ...ident(name),
    ...(annotation ? { typeAnnotation: booleanType() } : {}),
});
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
const unary = (operator: string, argument: Node): Node => ({
    type: "UnaryExpression",
    operator,
    argument,
    prefix: true,
});
const assign = (left: Node, right: Node): Node => ({
    type: "AssignmentExpression",
    operator: "=",
    left,
    right,
});
const fnDecl = (name: string, params: Node[], body: Node): Node => ({
    type: "FunctionDeclaration",
    id: ident(name),
    params,
    body,
    generator: false,
    async: false,
});
const arrow = (params: Node[], body: Node): Node => ({
    type: "ArrowFunctionExpression",
    id: null,
    params,
    body,
    expression: false,
    async: false,
});
const fnExpr = (params: Node[], body: Node): Node => ({
    type: "FunctionExpression",
    id: null,
    params,
    body,
    generator: false,
    async: false,
});
const method = (
    keyName: string,
    kind: string,
    params: Node[],
    body: Node,
): Node => ({
    type: "MethodDefinition",
    key: ident(keyName),
    kind,
    computed: false,
    static: false,
    value: fnExpr(params, body),
});
const klass = (name: string, ...methods: Node[]): Node => ({
    type: "ClassDeclaration",
    id: ident(name),
    body: { type: "ClassBody", body: methods },
});
const program = (...body: Node[]): Node => ({
    type: "Program",
    body,
    sourceType: "module",
});

function flagsIn(root: Node): BooleanFlag[] {
    return booleanFlags(root);
}

test("an exported function's boolean parameter used in an if reports", () => {
    // Arrange
    const fn = fnDecl(
        "parse",
        [ident("input"), booleanParam("strict")],
        block(
            ifStmt(
                ident("strict"),
                block(ret(call(ident("strictParse"), [ident("input")]))),
            ),
        ),
    );

    // Act
    const flags = flagsIn(program(fn));

    // Assert
    assert.deepEqual(
        flags.map((flag) => [flag.fnName, flag.name]),
        [["parse", "strict"]],
    );
});

test("an unexported helper flag reports", () => {
    // Arrange
    const fn = fnDecl(
        "read",
        [booleanParam("quiet")],
        block(ifStmt(ident("quiet"), block())),
    );

    // Act
    const flags = flagsIn(program(fn));

    // Assert
    assert.equal(flags.length, 1);
    assert.equal(flags[0]?.name, "quiet");
});

test("a boolean only stored as data is silent", () => {
    // Arrange
    const body = block(
        expr(
            assign(
                member({ type: "ThisExpression" }, ident("visible")),
                ident("flag"),
            ),
        ),
    );
    const methodNode = method(
        "setVisible",
        "method",
        [booleanParam("flag")],
        body,
    );
    const root = program(
        fnDecl("set", [booleanParam("flag")], body),
        klass("View", methodNode),
    );

    // Act
    const flags = flagsIn(root);

    // Assert
    assert.deepEqual(flags, []);
});

test("a boolean defaulting to a literal and used in a ternary reports", () => {
    // Arrange
    const param: Node = {
        type: "AssignmentPattern",
        left: booleanParam("compact", false),
        right: literal(false),
    };
    const fn = fnDecl(
        "render",
        [param],
        block(ret(ternary(ident("compact"), literal("a"), literal("b")))),
    );

    // Act
    const flags = flagsIn(program(fn));

    // Assert
    assert.deepEqual(
        flags.map((flag) => flag.name),
        ["compact"],
    );
});

test("a boolean forwarded to another call is silent", () => {
    // Arrange
    const fn = fnDecl(
        "run",
        [booleanParam("verbose")],
        block(ret(call(ident("inner"), [ident("verbose")]))),
    );

    // Act
    const flags = flagsIn(program(fn));

    // Assert
    assert.deepEqual(flags, []);
});

test("an inline callback argument whose signature a library fixes is exempt", () => {
    // Arrange — the flag selects behaviour, but the caller's library owns the
    // signature, so there is no caller-side branch to name.
    const callback = arrow(
        [ident("item"), booleanParam("isLast")],
        block(ret(ternary(ident("isLast"), literal("end"), literal("next")))),
    );
    const fn = fnDecl(
        "render",
        [],
        block(expr(call(member(ident("items"), ident("map")), [callback]))),
    );

    // Act
    const flags = flagsIn(program(fn));

    // Assert
    assert.deepEqual(flags, []);
});

test("class methods and constructors report", () => {
    // Arrange
    const methodFn = method(
        "render",
        "method",
        [booleanParam("expanded")],
        block(ifStmt(ident("expanded"), block())),
    );
    const constructorFn = method(
        "constructor",
        "constructor",
        [booleanParam("enabled")],
        block(ifStmt(ident("enabled"), block())),
    );

    // Act
    const flags = flagsIn(program(klass("Panel", constructorFn, methodFn)));

    // Assert
    assert.deepEqual(
        flags.map((flag) => [flag.fnName, flag.name]),
        [
            ["constructor", "enabled"],
            ["render", "expanded"],
        ],
    );
});

test("negation, logical operators and loop tests all select behaviour", () => {
    // Arrange
    const fn = fnDecl(
        "scan",
        [booleanParam("dry"), booleanParam("strict"), booleanParam("cached")],
        block(
            ifStmt(unary("!", ident("dry")), block()),
            ifStmt(logical("&&", ident("strict"), ident("cached")), block()),
            {
                type: "WhileStatement",
                test: ident("cached"),
                body: block(),
            },
        ),
    );

    // Act
    const flags = flagsIn(program(fn));

    // Assert
    assert.deepEqual(
        flags.map((flag) => flag.name),
        ["dry", "strict", "cached"],
    );
});

test("a member property sharing the parameter's name is not a reference", () => {
    // Arrange
    const fn = fnDecl(
        "read",
        [booleanParam("flag")],
        block(ifStmt(member(ident("options"), ident("flag")), block())),
    );

    // Act
    const flags = flagsIn(program(fn));

    // Assert
    assert.deepEqual(flags, []);
});

test("a nested function that shadows the name is not the parameter's use", () => {
    // Arrange
    const inner = arrow(
        [booleanParam("flag")],
        block(ret(ternary(ident("flag"), literal(1), literal(2)))),
    );
    const fn = fnDecl(
        "outer",
        [booleanParam("flag")],
        block(expr(call(ident("run"), [inner])), ret(literal(0))),
    );

    // Act
    const flags = flagsIn(program(fn));

    // Assert — the inner flag is an inline callback argument (exempt) and the
    // outer flag is never used in a condition.
    assert.deepEqual(flags, []);
});

test("a destructured object boolean used in a condition reports", () => {
    // Arrange
    const param: Node = {
        type: "ObjectPattern",
        properties: [
            {
                type: "Property",
                key: ident("compact"),
                value: booleanParam("compact"),
                kind: "init",
                computed: false,
                shorthand: false,
            },
        ],
    };
    const fn = fnDecl(
        "render",
        [param],
        block(ret(ternary(ident("compact"), literal("a"), literal("b")))),
    );

    // Act
    const flags = flagsIn(program(fn));

    // Assert
    assert.deepEqual(
        flags.map((flag) => flag.name),
        ["compact"],
    );
});

test("the rule reports the parameter with the house message", () => {
    // Arrange
    const fn = fnDecl(
        "parse",
        [booleanParam("strict")],
        block(ifStmt(ident("strict"), block())),
    );
    const reports: Array<{ node: unknown; data: unknown }> = [];
    const context = {
        options: [],
        report: (descriptor: { node: unknown; data: unknown }) =>
            reports.push(descriptor),
    };

    const rule = noBooleanFlagRule.create(context) as {
        // eslint-disable-next-line @typescript-eslint/naming-convention -- visitor API key
        Program: (root: Node) => void;
    };

    // Act
    rule.Program(program(fn));

    // Assert
    assert.equal(reports.length, 1);
    assert.deepEqual(reports[0]?.data, { name: "strict", fn: "parse" });
});

// --- helper branches -------------------------------------------------------

test("an assignment pattern whose left is not an identifier is ignored", () => {
    // Arrange
    const param: Node = {
        type: "AssignmentPattern",
        left: { type: "ObjectPattern", properties: [] },
        right: literal(true),
    };
    const fn = fnDecl("run", [param], block(ifStmt(ident("flag"), block())));

    // Act
    const flags = flagsIn(program(fn));

    // Assert
    assert.deepEqual(flags, []);
});

test("a destructured property with a boolean default reports", () => {
    // Arrange
    const param: Node = {
        type: "ObjectPattern",
        properties: [
            {
                type: "Property",
                key: ident("compact"),
                value: {
                    type: "AssignmentPattern",
                    left: ident("compact"),
                    right: literal(false),
                },
                kind: "init",
                computed: false,
                shorthand: false,
            },
        ],
    };
    const fn = fnDecl(
        "render",
        [param],
        block(ret(ternary(ident("compact"), literal("a"), literal("b")))),
    );

    // Act
    const flags = flagsIn(program(fn));

    // Assert
    assert.deepEqual(
        flags.map((flag) => flag.name),
        ["compact"],
    );
});

test("a computed member read and a computed property key both select", () => {
    // Arrange
    const memberFn = fnDecl(
        "lookup",
        [booleanParam("flag")],
        block(ifStmt(member(ident("options"), ident("flag"), true), block())),
    );
    const propertyFn = fnDecl(
        "render",
        [booleanParam("flag")],
        block(
            ifStmt(
                call(ident("render"), [
                    {
                        type: "ObjectExpression",
                        properties: [
                            {
                                type: "Property",
                                key: ident("flag"),
                                value: literal(1),
                                kind: "init",
                                computed: true,
                                shorthand: false,
                            },
                        ],
                    },
                ]),
                block(),
            ),
        ),
    );

    // Act
    const flags = flagsIn(program(memberFn, propertyFn));

    // Assert
    assert.deepEqual(
        flags.map((flag) => flag.name),
        ["flag", "flag"],
    );
});

test("a nested callback inside a condition selects behaviour", () => {
    // Arrange
    const callback = arrow(
        [],
        block(ret(ternary(ident("flag"), literal(true), literal(false)))),
    );
    const fn = fnDecl(
        "scan",
        [booleanParam("flag")],
        block(
            ifStmt(
                call(member(ident("items"), ident("some")), [callback]),
                block(),
            ),
        ),
    );

    // Act
    const flags = flagsIn(program(fn));

    // Assert
    assert.equal(flags.length, 1);
});

test("a nested declaration inside a condition reads the parameter", () => {
    // Arrange
    const callback = arrow(
        [],
        block({
            type: "VariableDeclaration",
            kind: "const",
            declarations: [
                {
                    type: "VariableDeclarator",
                    id: ident("local"),
                    init: ident("flag"),
                },
            ],
        }),
    );
    const fn = fnDecl(
        "scan",
        [booleanParam("flag")],
        block(ifStmt(call(ident("check"), [callback]), block())),
    );

    // Act
    const flags = flagsIn(program(fn));

    // Assert
    assert.equal(flags.length, 1);
});

test("a constructor parameter property flag reports", () => {
    // Arrange
    const parameterProperty: Node = {
        type: "TSParameterProperty",
        parameter: booleanParam("enabled"),
    };
    const constructorFn = method(
        "constructor",
        "constructor",
        [parameterProperty],
        block(ifStmt(ident("enabled"), block())),
    );

    // Act
    const flags = flagsIn(program(klass("Panel", constructorFn)));

    // Assert
    assert.deepEqual(
        flags.map((flag) => [flag.fnName, flag.name]),
        [["constructor", "enabled"]],
    );
});

test("a private class method flag reports", () => {
    // Arrange
    const body = block(ifStmt(ident("expanded"), block()));
    const methodNode: Node = {
        type: "MethodDefinition",
        key: { type: "PrivateIdentifier", name: "render" },
        kind: "method",
        computed: false,
        static: false,
        value: fnExpr([booleanParam("expanded")], body),
    };

    // Act
    const flags = flagsIn(program(klass("Panel", methodNode)));

    // Assert
    assert.deepEqual(
        flags.map((flag) => [flag.fnName, flag.name]),
        [["#render", "expanded"]],
    );
});

test("a variable-bound function reports with the variable's name", () => {
    // Arrange
    const fn = {
        type: "VariableDeclarator",
        id: ident("pick"),
        init: arrow(
            [booleanParam("left")],
            block(ret(ternary(ident("left"), literal(1), literal(2)))),
        ),
    };

    // Act
    const flags = flagsIn(
        program({
            type: "VariableDeclaration",
            kind: "const",
            declarations: [fn],
        }),
    );

    // Assert
    assert.deepEqual(
        flags.map((flag) => flag.fnName),
        ["pick"],
    );
});

test("a NewExpression callback is exempt like a call argument", () => {
    // Arrange
    const callback = arrow(
        [ident("resolve"), booleanParam("immediate")],
        block(ifStmt(ident("immediate"), block())),
    );
    const fn = fnDecl(
        "run",
        [],
        block({
            type: "ExpressionStatement",
            expression: {
                type: "NewExpression",
                callee: ident("Promise"),
                arguments: [callback],
            },
        }),
    );

    // Act
    const flags = flagsIn(program(fn));

    // Assert
    assert.deepEqual(flags, []);
});

test("a non-node root is safe", () => {
    // Act
    const flags = flagsIn({ type: "Program", body: [null, undefined] });

    // Assert
    assert.deepEqual(flags, []);
});

test("destructured non-boolean properties and rest elements are ignored", () => {
    // Arrange
    const param: Node = {
        type: "ObjectPattern",
        properties: [
            { type: "RestElement", argument: ident("rest") },
            {
                type: "Property",
                key: ident("computed"),
                value: ident("computed"),
                kind: "init",
                computed: true,
                shorthand: false,
            },
            {
                type: "Property",
                key: ident("plain"),
                value: ident("plain"),
                kind: "init",
                computed: false,
                shorthand: true,
            },
        ],
    };
    const fn = fnDecl(
        "render",
        [param, null as unknown as Node],
        block(ifStmt(ident("plain"), block())),
    );

    // Act
    const flags = flagsIn(program(fn));

    // Assert
    assert.deepEqual(flags, []);
});

test("a property value inside a condition selects behaviour", () => {
    // Arrange
    const fn = fnDecl(
        "render",
        [booleanParam("flag")],
        block(
            ifStmt(
                call(ident("render"), [
                    {
                        type: "ObjectExpression",
                        properties: [
                            {
                                type: "Property",
                                key: ident("other"),
                                value: ident("flag"),
                                kind: "init",
                                computed: true,
                                shorthand: false,
                            },
                        ],
                    },
                ]),
                block(),
            ),
        ),
    );

    // Act
    const flags = flagsIn(program(fn));

    // Assert
    assert.equal(flags.length, 1);
});

test("a for loop with no test and an inner condition reports", () => {
    // Arrange
    const fn = fnDecl(
        "scan",
        [booleanParam("flag")],
        block({
            type: "ForStatement",
            init: null,
            test: null,
            update: null,
            body: block(ifStmt(ident("flag"), block())),
        }),
    );

    // Act
    const flags = flagsIn(program(fn));

    // Assert
    assert.equal(flags.length, 1);
});

test("a disjunction selects behaviour", () => {
    // Arrange
    const fn = fnDecl(
        "scan",
        [booleanParam("flag")],
        block(ifStmt(logical("||", ident("flag"), ident("other")), block())),
    );

    // Act
    const flags = flagsIn(program(fn));

    // Assert
    assert.equal(flags.length, 1);
});

test("a non-node root is safe", () => {
    // Act
    const flags = flagsIn(null as unknown as Node);

    // Assert
    assert.deepEqual(flags, []);
});

test("a non-boolean assignment default is ignored", () => {
    // Arrange
    const param: Node = {
        type: "AssignmentPattern",
        left: ident("count"),
        right: literal(3),
    };
    const fn = fnDecl("run", [param], block());

    // Act
    const flags = flagsIn(program(fn));

    // Assert
    assert.deepEqual(flags, []);
});

test("a non-boolean destructured assignment is ignored", () => {
    // Arrange
    const param: Node = {
        type: "ObjectPattern",
        properties: [
            {
                type: "Property",
                key: ident("count"),
                value: {
                    type: "AssignmentPattern",
                    left: ident("count"),
                    right: literal(3),
                },
                kind: "init",
                computed: false,
                shorthand: false,
            },
        ],
    };
    const fn = fnDecl("run", [param], block());

    // Act
    const flags = flagsIn(program(fn));

    // Assert
    assert.deepEqual(flags, []);
});

test("a nullish coalescing condition still reads the flag", () => {
    // Arrange
    const fn = fnDecl(
        "run",
        [booleanParam("flag")],
        block(ifStmt(logical("??", ident("flag"), ident("other")), block())),
    );

    // Act
    const flags = flagsIn(program(fn));

    // Assert
    assert.equal(flags.length, 1);
});

test("a function with no body or params is safe", () => {
    // Arrange
    const fn: Node = {
        type: "FunctionDeclaration",
        id: ident("empty"),
        params: undefined,
        body: null,
    };

    // Act
    const flags = flagsIn(program(fn));

    // Assert
    assert.deepEqual(flags, []);
});

test("a call condition with no direct reference is silent", () => {
    // Arrange
    const fn = fnDecl(
        "run",
        [booleanParam("flag")],
        block(ifStmt(call(ident("other")), block()), ret(ident("flag"))),
    );

    // Act
    const flags = flagsIn(program(fn));

    // Assert
    assert.deepEqual(flags, []);
});

test("an IIFE callee is judged and an argument callback is exempt", () => {
    // Arrange
    const iife = fnExpr(
        [booleanParam("flag")],
        block(ifStmt(ident("flag"), block())),
    );
    const callback = fnExpr(
        [booleanParam("immediate")],
        block(ifStmt(ident("immediate"), block())),
    );
    const root = program(
        expr(call(iife, [])),
        expr(call(ident("invoke"), [callback])),
    );

    // Act
    const flags = flagsIn(root);

    // Assert
    assert.deepEqual(
        flags.map((flag) => flag.name),
        ["flag"],
    );
});

test("numeric and computed method keys name their functions", () => {
    // Arrange
    const numeric: Node = {
        type: "MethodDefinition",
        key: literal(1),
        kind: "method",
        computed: false,
        static: false,
        value: fnExpr(
            [booleanParam("flag")],
            block(ifStmt(ident("flag"), block())),
        ),
    };
    const computed: Node = {
        type: "MethodDefinition",
        key: ident("name"),
        kind: "method",
        computed: true,
        static: false,
        value: fnExpr(
            [booleanParam("other")],
            block(ifStmt(ident("other"), block())),
        ),
    };

    // Act
    const flags = flagsIn(program(klass("Panel", numeric, computed)));

    // Assert
    assert.deepEqual(
        flags.map((flag) => flag.fnName),
        ["1", "<anonymous>"],
    );
});

test("an anonymous function and an assignment-bound function are judged", () => {
    // Arrange
    const anonymous = fnExpr(
        [booleanParam("flag")],
        block(ifStmt(ident("flag"), block())),
    );
    const assigned: Node = {
        type: "AssignmentExpression",
        operator: "=",
        left: member(ident("obj"), ident("pick")),
        right: fnExpr(
            [booleanParam("chosen")],
            block(ifStmt(ident("chosen"), block())),
        ),
    };
    const root = program(expr(anonymous), expr(assigned));

    // Act
    const flags = flagsIn(root);

    // Assert
    assert.deepEqual(
        flags.map((flag) => flag.fnName),
        ["<anonymous>", "<anonymous>"],
    );
});

test("a boolean parameter with no function body is safe", () => {
    // Arrange
    const fn: Node = {
        type: "FunctionDeclaration",
        id: ident("empty"),
        params: [booleanParam("flag")],
        body: null,
    };

    // Act
    const flags = flagsIn(program(fn));

    // Assert
    assert.deepEqual(flags, []);
});

// --- parameter-derived properties -------------------------------------------

const thisExpr = (): Node => ({ type: "ThisExpression" });
const thisMember = (name: string): Node => member(thisExpr(), ident(name));
const thisAssignment = (name: string, right: Node): Node =>
    expr(assign(thisMember(name), right));

test("a parameter stored on this and read in another method's condition reports", () => {
    // Arrange — the constructor stores the flag, a later method branches on it.
    const constructor = method(
        "constructor",
        "constructor",
        [booleanParam("recursive")],
        block(thisAssignment("recursive", ident("recursive"))),
    );
    const walk = method(
        "walk",
        "method",
        [],
        block(ifStmt(unary("!", thisMember("recursive")), block())),
    );

    // A plain field is not a method and must not disturb the scan.
    const field: Node = {
        type: "PropertyDefinition",
        key: ident("visited"),
        value: literal(0),
        computed: false,
        static: false,
    };

    // Act
    const flags = flagsIn(program(klass("Walker", constructor, field, walk)));

    // Assert
    assert.deepEqual(
        flags.map((flag) => [flag.fnName, flag.name, flag.property]),
        [["constructor", "recursive", "this.recursive"]],
    );
});

test("the assignment and its condition in one method report", () => {
    // Arrange
    const fn = method(
        "configure",
        "method",
        [booleanParam("strict")],
        block(
            thisAssignment("strict", ident("strict")),
            ifStmt(thisMember("strict"), block()),
        ),
    );

    // Act
    const flags = flagsIn(program(klass("Options", fn)));

    // Assert
    assert.deepEqual(
        flags.map((flag) => flag.property),
        ["this.strict"],
    );
});

test("a literal lifecycle property stays silent", () => {
    // Arrange — `this.stopped = true` is data, not a parameter-derived flag.
    const stop = method(
        "stop",
        "method",
        [booleanParam("force")],
        block(thisAssignment("stopped", literal(true))),
    );
    const tick = method(
        "tick",
        "method",
        [],
        block(ifStmt(thisMember("stopped"), block())),
    );

    // Act
    const flags = flagsIn(program(klass("Walker", stop, tick)));

    // Assert
    assert.deepEqual(flags, []);
});

test("a property read with no parameter assignment stays silent", () => {
    // Arrange
    const walk = method(
        "walk",
        "method",
        [],
        block(ifStmt(thisMember("recursive"), block())),
    );

    // Act
    const flags = flagsIn(program(klass("Walker", walk)));

    // Assert
    assert.deepEqual(flags, []);
});

test("a non-boolean parameter stored on this stays silent", () => {
    // Arrange
    const constructor = method(
        "constructor",
        "constructor",
        [
            {
                ...ident("count"),
                typeAnnotation: {
                    type: "TSTypeAnnotation",
                    typeAnnotation: { type: "TSNumberKeyword" },
                },
            },
        ],
        block(thisAssignment("count", ident("count"))),
    );
    const read = method(
        "read",
        "method",
        [],
        block(ifStmt(thisMember("count"), block())),
    );

    // Act
    const flags = flagsIn(program(klass("Counter", constructor, read)));

    // Assert
    assert.deepEqual(flags, []);
});

test("the rule names the property in the house message", () => {
    // Arrange
    const constructor = method(
        "constructor",
        "constructor",
        [booleanParam("recursive")],
        block(thisAssignment("recursive", ident("recursive"))),
    );
    const walk = method(
        "walk",
        "method",
        [],
        block(ifStmt(thisMember("recursive"), block())),
    );
    const reports: Array<{ node: unknown; messageId: string; data: unknown }> =
        [];
    const context = {
        options: [],
        report: (descriptor: {
            node: unknown;
            messageId: string;
            data: unknown;
        }) => reports.push(descriptor),
    };
    const rule = noBooleanFlagRule.create(context) as {
        // eslint-disable-next-line @typescript-eslint/naming-convention -- visitor API key
        Program: (root: Node) => void;
    };

    // Act
    rule.Program(program(klass("Walker", constructor, walk)));

    // Assert
    assert.deepEqual(reports[0]?.data, {
        name: "recursive",
        fn: "constructor",
        property: "this.recursive",
    });
    assert.equal(reports[0]?.messageId, "booleanProperty");
});

test("both rule messages name boundary translation of a whole-document shape or options object", () => {
    // Act
    const messages = noBooleanFlagRule.meta.messages;

    // Assert
    assert.equal(
        messages.booleanFlag,
        'boolean parameter "{{name}}" in "{{fn}}" selects behaviour — use a caller branch or two named functions; translate a whole-document shape or options object at the boundary rather than threading a flag.',
    );
    assert.equal(
        messages.booleanProperty,
        'boolean parameter "{{name}}" in "{{fn}}" selects behaviour through "{{property}}" — use a caller branch or two named functions; translate a whole-document shape or options object at the boundary rather than threading a flag.',
    );
});

test("a short-circuit expression statement selects behaviour", () => {
    // Arrange — `flag && run()` outside an if still branches on the parameter.
    const fn = fnDecl(
        "scan",
        [booleanParam("verbose")],
        block(expr(logical("&&", ident("verbose"), call(ident("log"))))),
    );

    // Act
    const flags = flagsIn(program(fn));

    // Assert
    assert.equal(flags.length, 1);
});

test("a read from a nested class is unread", () => {
    // Arrange — the nested class's `this` is a different object.
    const nested: Node = {
        type: "ClassExpression",
        id: null,
        superClass: null,
        body: {
            type: "ClassBody",
            body: [
                method(
                    "check",
                    "method",
                    [],
                    block(ifStmt(thisMember("recursive"), block())),
                ),
            ],
        },
    };
    const constructor = method(
        "constructor",
        "constructor",
        [booleanParam("recursive")],
        block(thisAssignment("recursive", ident("recursive"))),
    );
    const scan = method("scan", "method", [], block(expr(nested)));

    // Act
    const flags = flagsIn(program(klass("Walker", constructor, scan)));

    // Assert
    assert.deepEqual(flags, []);
});

test("a property read in a sibling class stays silent", () => {
    // Arrange — the storing class is not the reading class.
    const storing = klass(
        "Storing",
        method(
            "constructor",
            "constructor",
            [booleanParam("recursive")],
            block(thisAssignment("recursive", ident("recursive"))),
        ),
    );
    const reading = klass(
        "Reading",
        method(
            "walk",
            "method",
            [],
            block(ifStmt(thisMember("recursive"), block())),
        ),
    );

    // Act
    const flags = flagsIn(program(storing, reading));

    // Assert
    assert.deepEqual(flags, []);
});

test("a computed property read stays silent", () => {
    // Arrange — `this["recursive"]` is not a static property read.
    const constructor = method(
        "constructor",
        "constructor",
        [booleanParam("recursive")],
        block(thisAssignment("recursive", ident("recursive"))),
    );
    const walk = method(
        "walk",
        "method",
        [],
        block(
            ifStmt(
                { ...member(thisExpr(), literal("recursive")), computed: true },
                block(),
            ),
        ),
    );

    // Act
    const flags = flagsIn(program(klass("Walker", constructor, walk)));

    // Assert
    assert.deepEqual(flags, []);
});
