// cognitive-complexity.mjs — the in-house cognitive-complexity rule.
//
// Plain ESM with no imports: the house config loads it inside the image, and a
// consumer that seeds `eslintConfig` runs the installed copy beside this file,
// so it may never reach for a package (see standards/node-eslint.md).
//
// The metric is G. Ann Campbell's published specification, "Cognitive
// Complexity — a new way of measuring understandability" v1.7, Appendix B.
// The paper's Appendix C worked examples are the corpus contract
// (runtime/core/cognitive-corpus.mts). Deliberately dominance over parity with
// Sonar: this implementation never scores a unit lower than the reference, so
// passing at a threshold can never hide a Sonar finding above it.
//
// The increments, per the paper:
//   structural (+1 + nesting level): if, ternary, switch, for/for-in/for-of,
//     while, do-while, catch;
//   hybrid (+1, raises nesting, no nesting increment): else, else-if;
//   fundamental (+1, no nesting): a run of like binary logical operators,
//     labeled break/continue, direct recursion.
// try/finally, plain break/continue, nullish coalescing (`??`), optional
// chaining and plain calls never increment. `switch` cases never increment.
//
// Unit boundaries follow the paper's worked examples: a named method (function
// declaration, class/object method) is its own unit; a lambda or callback is
// part of the enclosing unit and raises its nesting level, exactly as the YUI
// and myMethod2 examples score it. A top-level function expression with no
// enclosing unit is a unit of its own.

/** Function nodes that can hold flow. */
const FUNCTIONS = new Set([
    "FunctionDeclaration",
    "FunctionExpression",
    "ArrowFunctionExpression",
]);

/** Parents whose function value is a named, method-like unit. */
const METHOD_PARENTS = new Set([
    "Property",
    "MethodDefinition",
    "PropertyDefinition",
    "TSAbstractMethodDefinition",
]);

/** Node fields that are never AST children. */
const SKIPPED_KEYS = new Set(["parent", "loc", "range", "start", "end"]);

const ANONYMOUS = "<anonymous>";

/** True for an AST node, false for a token, array, null or primitive. */
function isNode(value) {
    return (
        value !== null &&
        typeof value === "object" &&
        typeof value.type === "string"
    );
}

/** The node children carried by one field, whether the field is a list or not. */
function nodesOf(value) {
    if (Array.isArray(value)) {
        return value.filter(isNode);
    }
    return isNode(value) ? [value] : [];
}

/** Every AST child of a node, arrays flattened. */
function childNodes(node) {
    const children = [];
    for (const key of Object.keys(node)) {
        if (!SKIPPED_KEYS.has(key)) {
            children.push(...nodesOf(node[key]));
        }
    }
    return children;
}

/** The static literal key of a method-like parent's key, or undefined. */
function literalKey(key) {
    return key?.type === "Literal" && typeof key.value === "string"
        ? key.value
        : undefined;
}

/** The static method/property key of a method-like parent, or undefined. */
function parentKey(parent) {
    if (!METHOD_PARENTS.has(parent?.type) || parent.computed) {
        return undefined;
    }
    const key = parent.key;
    if (key?.type === "Identifier") {
        return key.name;
    }
    if (key?.type === "PrivateIdentifier") {
        return `#${key.name}`;
    }
    return literalKey(key);
}

/** The binding name a function expression or arrow is attached to. */
function bindingName(parent) {
    const key = parentKey(parent);
    if (key !== undefined) {
        return key;
    }
    if (
        parent?.type === "VariableDeclarator" &&
        parent.id?.type === "Identifier"
    ) {
        return parent.id.name;
    }
    if (
        parent?.type === "AssignmentExpression" &&
        parent.left?.type === "Identifier"
    ) {
        return parent.left.name;
    }
    return undefined;
}

/** The name a reader would use for a function-like node. */
function functionName(node, parent) {
    if (node.id?.type === "Identifier") {
        return node.id.name;
    }
    return bindingName(parent) ?? ANONYMOUS;
}

/** A member key as written: `walk`, or `#walk` for a private member. */
function memberName(property) {
    return property?.type === "PrivateIdentifier"
        ? `#${property.name}`
        : property?.name;
}

/** True when a call target names the function itself (`walk()` or `this.walk()`). */
function isSelfCall({ callee, name }) {
    if (callee?.type === "Identifier") {
        return callee.name === name;
    }
    return (
        callee?.type === "MemberExpression" &&
        callee.object?.type === "ThisExpression" &&
        callee.computed === false &&
        memberName(callee.property) === name
    );
}

/** Visit nodes without descending into nested functions. */
function walkUnit(node, visit) {
    if (!isNode(node)) {
        return;
    }
    visit(node);
    if (FUNCTIONS.has(node.type)) {
        return;
    }
    for (const child of childNodes(node)) {
        walkUnit(child, visit);
    }
}

/** True when the unit's own body calls the unit (direct recursion). */
function isRecursive({ node, name }) {
    if (name === ANONYMOUS || node.body === undefined) {
        return false;
    }
    let found = false;
    walkUnit(node.body, (child) => {
        if (
            child.type === "CallExpression" &&
            isSelfCall({ callee: child.callee, name })
        ) {
            found = true;
        }
    });
    return found;
}

/**
 * Every named unit in a program with its cognitive-complexity score, in
 * completion order (a nested unit before its parent). `root` is an ESTree or
 * typescript-eslint node — a Program in practice.
 */
export function cognitiveComplexities(root) {
    const results = [];
    const frames = [];
    let nesting = 0;

    const current = () => frames.at(-1);
    const add = (increment) => {
        const frame = current();
        if (frame !== undefined) {
            frame.score += increment;
        }
    };
    const deeper = (visit) => {
        nesting += 1;
        try {
            visit();
        } finally {
            nesting -= 1;
        }
    };

    function walkChildren(node) {
        for (const child of childNodes(node)) {
            walkNode(child, node);
        }
    }

    /** A named unit is reported; a lambda joins the enclosing unit. */
    function walkFunction(node, parent) {
        const unit =
            frames.length === 0 ||
            node.type === "FunctionDeclaration" ||
            METHOD_PARENTS.has(parent?.type);
        if (!unit) {
            deeper(() => walkChildren(node));
            return;
        }
        const frame = { node, name: functionName(node, parent), score: 0 };
        frames.push(frame);
        const isNested = frames.length > 1;
        if (isNested) {
            nesting += 1;
        }
        if (isRecursive({ node, name: frame.name })) {
            frame.score += 1;
        }
        walkChildren(node);
        if (isNested) {
            nesting -= 1;
        }
        frames.pop();
        results.push(frame);
    }

    function walkIf(node) {
        add(1 + nesting);
        walkNode(node.test, node);
        deeper(() => walkNode(node.consequent, node));
        walkAlternate(node.alternate, node);
    }

    function walkAlternate(alternate, parent) {
        if (alternate === null || alternate === undefined) {
            return;
        }
        if (alternate.type === "IfStatement") {
            add(1);
            walkNode(alternate.test, alternate);
            deeper(() => walkNode(alternate.consequent, alternate));
            walkAlternate(alternate.alternate, alternate);
            return;
        }
        add(1);
        deeper(() => walkNode(alternate, parent));
    }

    function walkConditional(node) {
        add(1 + nesting);
        walkNode(node.test, node);
        deeper(() => {
            walkNode(node.consequent, node);
            walkNode(node.alternate, node);
        });
    }

    function walkSwitch(node) {
        add(1 + nesting);
        walkNode(node.discriminant, node);
        deeper(() => {
            for (const switchCase of node.cases) {
                walkNode(switchCase, node);
            }
        });
    }

    function walkNestingStructure(node) {
        add(1 + nesting);
        deeper(() => walkChildren(node));
    }

    function walkLogical(node, parent) {
        const parentOperator =
            parent?.type === "LogicalExpression" ? parent.operator : undefined;
        if (
            (node.operator === "&&" || node.operator === "||") &&
            parentOperator !== node.operator
        ) {
            add(1);
        }
        walkChildren(node);
    }

    function walkJump(node) {
        if (node.label !== null && node.label !== undefined) {
            add(1);
        }
    }

    function walkNode(node, parent) {
        if (!isNode(node)) {
            return;
        }
        if (FUNCTIONS.has(node.type)) {
            walkFunction(node, parent);
            return;
        }
        const handler = handlers.get(node.type);
        if (handler === undefined) {
            walkChildren(node);
            return;
        }
        handler(node, parent);
    }

    /** One handler per flow-breaking shape; everything else walks children. */
    const handlers = new Map([
        ["IfStatement", walkIf],
        ["ConditionalExpression", walkConditional],
        ["SwitchStatement", walkSwitch],
        ["ForStatement", walkNestingStructure],
        ["ForInStatement", walkNestingStructure],
        ["ForOfStatement", walkNestingStructure],
        ["WhileStatement", walkNestingStructure],
        ["DoWhileStatement", walkNestingStructure],
        ["CatchClause", walkNestingStructure],
        ["LogicalExpression", walkLogical],
        ["BreakStatement", walkJump],
        ["ContinueStatement", walkJump],
    ]);

    walkNode(root, null);
    return results;
}

/** The house rule: report every unit above `max` (default 10). */
export const cognitiveComplexityRule = {
    meta: {
        type: "suggestion",
        docs: {
            description:
                "A function's cognitive complexity stays at or below the configured maximum (G. Ann Campbell v1.7).",
        },
        schema: [
            {
                type: "object",
                properties: {
                    max: { type: "integer", minimum: 1 },
                },
                additionalProperties: false,
            },
        ],
        messages: {
            tooComplex:
                '"{{name}}" has cognitive complexity {{score}} (max {{max}}). Flatten the nesting, extract the deep branch, or move branch-heavy ternaries and note-building decisions into named helpers; a guard clause is usually cheaper than an else.',
        },
    },
    /** Build the rule visitor; ESLint calls it once per file. */
    create(context) {
        const max = context.options[0]?.max ?? 10;
        return {
            // ESLint's visitor contract spells this key `Program`; it is an API
            // name, not an identifier this repo styles.
            // eslint-disable-next-line @typescript-eslint/naming-convention -- visitor API key
            Program(program) {
                for (const { node, name, score } of cognitiveComplexities(
                    program,
                )) {
                    if (score > max) {
                        context.report({
                            node,
                            messageId: "tooComplex",
                            data: {
                                name,
                                score: String(score),
                                max: String(max),
                            },
                        });
                    }
                }
            },
        };
    },
};
