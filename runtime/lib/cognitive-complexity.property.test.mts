// Property laws for the cognitive-complexity metric (standards/cognitive-
// complexity.mjs): nesting grows quadratically, logical runs count once per
// like-operator sequence, and nested functions raise the nesting level. The
// hand-built examples stay in cognitive-complexity.test.mts.
// Run: node --test runtime/lib/cognitive-complexity.property.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import { PROPERTY_SEED } from "./property-seed.mts";
import { cognitiveComplexities } from "../../standards/cognitive-complexity.mjs";

interface Node {
    type: string;
    [key: string]: unknown;
}

const ident = (name: string): Node => ({ type: "Identifier", name });
const block = (...body: Node[]): Node => ({ type: "BlockStatement", body });
const ifStmt = (test: Node, consequent: Node): Node => ({
    type: "IfStatement",
    test,
    consequent,
    alternate: null,
});
const fnDecl = (name: string, body: Node): Node => ({
    type: "FunctionDeclaration",
    id: ident(name),
    params: [],
    body,
    generator: false,
    async: false,
});
const logical = (operator: string, left: Node, right: Node): Node => ({
    type: "LogicalExpression",
    operator,
    left,
    right,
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
const program = (...body: Node[]): Node => ({
    type: "Program",
    body,
    sourceType: "module",
});

/** The documented nesting-depth domain: one to ten nested ifs. */
const nestingDepth = fc.integer({ min: 1, max: 10 });

/** The documented operator domain: one to eight `&&`/`||` operators. */
const logicalOperators = fc.array(fc.constantFrom("&&", "||"), {
    minLength: 1,
    maxLength: 8,
});

/** The documented arrow-depth domain: one to six nested arrows. */
const arrowDepth = fc.integer({ min: 1, max: 6 });

/** The score of the only top-level function named `subject`. */
function score(body: Node): number {
    const entry = cognitiveComplexities(program(fnDecl("subject", body))).find(
        (candidate) => candidate.name === "subject",
    );
    assert.ok(entry, "the subject function is measured");
    return entry.score;
}

/** `depth` nested ifs, innermost last. */
function nestedIfs(depth: number): Node {
    let body: Node = block();
    for (let level = depth; level >= 1; level -= 1) {
        body = block(ifStmt(ident(`c${level}`), body));
    }
    return body;
}

/** A left-associative chain of the given logical operators. */
function logicalChain(operators: string[]): Node {
    let expression: Node = ident("a");
    operators.forEach((operator, index) => {
        expression = logical(operator, expression, ident(`b${index}`));
    });
    return expression;
}

/** How many like-operator runs the operators form. */
function runs(operators: string[]): number {
    return (
        1 +
        operators.filter(
            (operator, index) => index > 0 && operator !== operators[index - 1],
        ).length
    );
}

/** `depth` arrows nested inside a function, innermost holding one if. */
function nestedArrows(depth: number): Node {
    let body: Node = block(ifStmt(ident("a"), block()));
    for (let level = 0; level < depth; level += 1) {
        body = block(declare(`inner${level}`, arrow(body)));
    }
    return body;
}

/** Whether a nested-if score is the triangular number the paper implies. */
function isTriangular({
    depth,
    actual,
}: {
    depth: number;
    actual: number;
}): boolean {
    return actual === (depth * (depth + 1)) / 2;
}

/** Whether a logical chain scored once per like-operator run. */
function hasOnePerRun({
    operators,
    actual,
}: {
    operators: string[];
    actual: number;
}): boolean {
    return actual === 1 + runs(operators);
}

/** Whether the enclosing unit's score names the innermost if's nesting. */
function isRaisingByNesting({
    depth,
    outer,
}: {
    depth: number;
    outer: number | undefined;
}): boolean {
    return outer === 1 + depth;
}

/** One row of a canary matrix. */
interface MutationCase {
    readonly because: string;
    readonly expected: boolean;
    readonly judge: () => boolean;
}

/** Nesting at depth n costs n * (n + 1) / 2, for the documented depths. */
test("nestedIfs_AtDepthN_ScoreTriangularNumber", () => {
    // Act & Assert
    fc.assert(
        fc.property(nestingDepth, (depth) => {
            return isTriangular({ depth, actual: score(nestedIfs(depth)) });
        }),
        { seed: PROPERTY_SEED },
    );
});

/** A chain of `&&`/`||` scores one per like-operator run, plus its if. */
test("logicalChain_ScoresOnePerLikeOperatorRun", () => {
    // Act & Assert
    fc.assert(
        fc.property(logicalOperators, (operators) => {
            return hasOnePerRun({
                operators,
                actual: score(block(ifStmt(logicalChain(operators), block()))),
            });
        }),
        { seed: PROPERTY_SEED },
    );
});

/** Each nested arrow adds one to the enclosing unit's score. */
test("nestedArrows_RaiseTheEnclosingUnitsScore", () => {
    // Act & Assert
    fc.assert(
        fc.property(arrowDepth, (depth) => {
            const outer = cognitiveComplexities(
                program(fnDecl("outer", nestedArrows(depth))),
            ).find((entry) => entry.name === "outer");
            return isRaisingByNesting({ depth, outer: outer?.score });
        }),
        { seed: PROPERTY_SEED },
    );
});

/** A sample of every generator's documented domain, for the edge check. */
function edgeSamples(): {
    depths: number[];
    operators: string[][];
    arrows: number[];
} {
    const sample = <T,>(generator: fc.Arbitrary<T>): T[] =>
        fc.sample(generator, { seed: PROPERTY_SEED, numRuns: 200 });
    return {
        depths: sample(nestingDepth),
        operators: sample(logicalOperators),
        arrows: sample(arrowDepth),
    };
}

test("nestingDepth_reachesTheDocumentedEdges", () => {
    // Act
    const { depths, operators, arrows } = edgeSamples();

    // Assert
    assert.equal(Math.min(...depths), 1);
    assert.equal(Math.max(...depths), 10);
    assert.equal(Math.min(...operators.map((run) => run.length)), 1);
    assert.equal(Math.max(...operators.map((run) => run.length)), 8);
    assert.deepEqual(
        [...new Set(operators.flat())].sort(),
        ["&&", "||"],
        "both operators are reached",
    );
    assert.equal(Math.min(...arrows), 1);
    assert.equal(Math.max(...arrows), 6);
});

test("nestedIfs_WhenTheImplementationIsMutated_IsFalsified", () => {
    // Arrange — a flat count is the defect this floor exists to catch.
    const depth = 4;
    const flat = ({ depth: nested }: { depth: number }): number => nested;
    const mutations: MutationCase[] = [
        {
            because: "control: the real metric is triangular",
            expected: true,
            judge: () =>
                isTriangular({ depth, actual: score(nestedIfs(depth)) }),
        },
        {
            because: "counting each if once must be caught",
            expected: false,
            judge: () => isTriangular({ depth, actual: flat({ depth }) }),
        },
    ];

    // Act
    const failed = mutations
        .filter(({ expected, judge }) => judge() !== expected)
        .map(({ because }) => because);

    // Assert
    assert.deepEqual(failed, []);
});

test("logicalChain_WhenTheImplementationIsMutated_IsFalsified", () => {
    // Arrange — counting every operator, not every run, is the defect.
    const operators = ["&&", "&&", "&&", "||"];
    const everyOperator = ({
        operators: chain,
    }: {
        operators: string[];
    }): number => chain.length;
    const mutations: MutationCase[] = [
        {
            because: "control: the real metric counts runs",
            expected: true,
            judge: () =>
                hasOnePerRun({
                    operators,
                    actual: score(
                        block(ifStmt(logicalChain(operators), block())),
                    ),
                }),
        },
        {
            because: "counting every operator must be caught",
            expected: false,
            judge: () =>
                hasOnePerRun({
                    operators,
                    actual: everyOperator({ operators }),
                }),
        },
    ];

    // Act
    const failed = mutations
        .filter(({ expected, judge }) => judge() !== expected)
        .map(({ because }) => because);

    // Assert
    assert.deepEqual(failed, []);
});

test("nestedArrows_WhenTheImplementationIsMutated_IsFalsified", () => {
    // Arrange — a nested function that does not raise nesting is the defect.
    const depth = 3;
    const flat = ({ depth: nested }: { depth: number }): number => nested;
    const outer = cognitiveComplexities(
        program(fnDecl("outer", nestedArrows(depth))),
    ).find((entry) => entry.name === "outer");
    const mutations: MutationCase[] = [
        {
            because: "control: the real metric raises each nested level",
            expected: true,
            judge: () => isRaisingByNesting({ depth, outer: outer?.score }),
        },
        {
            because: "a flat nesting weight must be caught",
            expected: false,
            judge: () => isRaisingByNesting({ depth, outer: flat({ depth }) }),
        },
    ];

    // Act
    const failed = mutations
        .filter(({ expected, judge }) => judge() !== expected)
        .map(({ because }) => because);

    // Assert
    assert.deepEqual(failed, []);
});

test("a linear body with no flow break scores zero", () => {
    // Arrange
    const body = block({
        type: "ReturnStatement",
        argument: { type: "Literal", value: 1 },
    });

    // Act
    const actual = score(body);

    // Assert
    assert.equal(actual, 0);
});
