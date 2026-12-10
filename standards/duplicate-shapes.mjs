// duplicate-shapes.mjs — two in-house rules for a decision written twice.
//
// Plain ESM with no imports: the house config loads it inside the image, and a
// consumer that seeds `eslintConfig` runs the installed copy beside this file,
// so it may never reach for a package (see standards/node-eslint.md).
//
// `house/duplicate-conditionals` hashes the source text of every conditional
// test in a file (if, ternary, loop tests) with whitespace and outer
// parentheses removed. A **composite** condition — one carrying `&&` or `||` —
// that appears three or more times reports from the second occurrence, naming
// the first line: the same question asked that often is a named predicate (or
// a decision table) waiting to be extracted. A simple guard (`x === undefined`)
// repeated across independent functions is ordinary code, and a literal test
// such as `while (true)` is a loop idiom; both stay silent.
//
// `house/optional-spread-duplication` reads the spread shape
// `...(x !== undefined ? { x } : {})`. One is a local idiom; two or more in a
// file are the same helper written repeatedly, so each occurrence from the
// second reports. The consequent must be a single shorthand object for the
// tested name and the alternate an empty object; anything else is some other
// expression and stays silent.
//
// Deliberate ceiling (ponytail): the condition key is textual, not semantic.
// `a && b` and `b && a` are different keys, and a computed alias is not
// followed. A false positive is a rule defect to fix, never a migration.

/** Nodes whose `test` is a decision a file can repeat. */
const CONDITION_NODES = new Set([
    "IfStatement",
    "ConditionalExpression",
    "WhileStatement",
    "DoWhileStatement",
    "ForStatement",
]);

/** Node fields that are never AST children. */
const SKIPPED_KEYS = new Set([
    "parent",
    "loc",
    "range",
    "start",
    "end",
    "tokens",
    "comments",
]);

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

/** Visit every node under `root` in field order. */
function walk(root, visit) {
    if (!isNode(root)) {
        return;
    }
    visit(root);
    for (const key of Object.keys(root)) {
        if (SKIPPED_KEYS.has(key)) {
            continue;
        }
        for (const child of nodesOf(root[key])) {
            walk(child, visit);
        }
    }
}

/** A condition's text with whitespace and outer parentheses removed. */
function normalise(text) {
    let value = text.replace(/\s+/gu, "");
    while (value.startsWith("(") && value.endsWith(")")) {
        value = value.slice(1, -1);
    }
    return value;
}

/** A literal test (`while (true)`) is an idiom, not a repeated decision. */
function isLiteralTest(node) {
    return node.type === "Literal";
}

/** A repeated decision must carry a logical operator: a guard is not a table. */
function isComposite(condition) {
    return condition.includes("&&") || condition.includes("||");
}

/** How often one condition must occur before it is a repeated decision. */
const REPEAT_THRESHOLD = 3;

/**
 * Every repeated composite conditional test in a file, from the second
 * occurrence, when the condition occurs at least three times.
 *
 * @param input The AST root and a source-text reader.
 * @param input.root The Program (or any node) to read.
 * @param input.text The source text of one node.
 * @returns The duplicate test nodes, their normalised text and first line.
 */
export function duplicateConditionals({ root, text }) {
    const groups = new Map();
    walk(root, (node) => {
        if (!isRepeatedDecision(node)) {
            return;
        }
        const condition = normalise(text(node.test));
        if (!isComposite(condition)) {
            return;
        }
        const occurrences = groups.get(condition) ?? [];
        occurrences.push({
            node: node.test,
            line: node.loc?.start?.line ?? node.test.loc?.start?.line ?? 0,
        });
        groups.set(condition, occurrences);
    });
    return [...groups.entries()].flatMap(([condition, occurrences]) =>
        duplicateFindings({ condition, occurrences }),
    );
}

/** True when a node is a conditional test worth counting. */
function isRepeatedDecision(node) {
    return (
        CONDITION_NODES.has(node.type) &&
        isNode(node.test) &&
        !isLiteralTest(node.test)
    );
}

/** The duplicate findings for one collected condition. */
function duplicateFindings({ condition, occurrences }) {
    if (occurrences.length < REPEAT_THRESHOLD) {
        return [];
    }
    const firstLine = occurrences[0]?.line ?? 0;
    return occurrences.slice(1).map((occurrence) => ({
        node: occurrence.node,
        condition,
        firstLine,
    }));
}

/** True for an identifier named `undefined`. */
function isUndefined(node) {
    return node?.type === "Identifier" && node.name === "undefined";
}

/** True for the non-strict or strict inequality operator. */
function isInequality(operator) {
    return operator === "!==" || operator === "!=";
}

/** The identifier beside `undefined`, or undefined. */
function identifierBesideUndefined(candidate, other) {
    return isUndefined(other) && candidate?.type === "Identifier"
        ? candidate.name
        : undefined;
}

/** True for `x !== undefined` / `x != undefined`, either side. */
function optionalTestName(node) {
    if (node?.type !== "BinaryExpression" || !isInequality(node.operator)) {
        return undefined;
    }
    return (
        identifierBesideUndefined(node.left, node.right) ??
        identifierBesideUndefined(node.right, node.left)
    );
}

/** True for an empty object literal. */
function isEmptyObject(node) {
    return node?.type === "ObjectExpression" && node.properties.length === 0;
}

/** True for one shorthand property naming `name`. */
function isShorthandProperty(property, name) {
    return (
        property?.type === "Property" &&
        property.computed !== true &&
        property.key?.type === "Identifier" &&
        property.key.name === name &&
        property.value?.type === "Identifier" &&
        property.value.name === name
    );
}

/** True for `{ x }` where `x` is the tested name. */
function isShorthandObject(node, name) {
    return (
        node?.type === "ObjectExpression" &&
        node.properties.length === 1 &&
        isShorthandProperty(node.properties[0], name)
    );
}

/** The tested name when a spread is the optional-spread shape. */
function optionalSpreadName(node) {
    if (node?.type !== "SpreadElement") {
        return undefined;
    }
    const argument = node.argument;
    if (argument?.type !== "ConditionalExpression") {
        return undefined;
    }
    const name = optionalTestName(argument.test);
    if (name === undefined) {
        return undefined;
    }
    return isShorthandObject(argument.consequent, name) &&
        isEmptyObject(argument.alternate)
        ? name
        : undefined;
}

/**
 * Every optional-spread occurrence from the second in a file.
 *
 * @param input The AST root.
 * @param input.root The Program (or any node) to read.
 * @returns The spread nodes, their property name and the file's total count.
 */
export function optionalSpreadDuplications({ root }) {
    const spreads = [];
    walk(root, (node) => {
        const name = optionalSpreadName(node);
        if (name !== undefined) {
            spreads.push({ node, name });
        }
    });
    if (spreads.length < 2) {
        return [];
    }
    return spreads
        .slice(1)
        .map(({ node, name }) => ({ node, name, count: spreads.length }));
}

/** The duplicate-conditional rule. */
export const duplicateConditionalsRule = {
    meta: {
        type: "suggestion",
        docs: {
            description:
                "A conditional test appears once in a file; a repeat is a named predicate or a decision table.",
        },
        schema: [],
        messages: {
            duplicate:
                'condition "{{condition}}" already appears at line {{firstLine}} — extract a named predicate or a decision table.',
        },
    },
    /** Build the rule visitor; ESLint calls it once per file. */
    create(context) {
        const source = context.sourceCode ?? context.getSourceCode();
        return {
            // ESLint's visitor contract spells this key `Program`; it is an API
            // name, not an identifier this repo styles.
            // eslint-disable-next-line @typescript-eslint/naming-convention -- visitor API key
            Program(program) {
                for (const finding of duplicateConditionals({
                    root: program,
                    text: (node) => source.getText(node),
                })) {
                    context.report({
                        node: finding.node,
                        messageId: "duplicate",
                        data: {
                            condition: finding.condition,
                            firstLine: String(finding.firstLine),
                        },
                    });
                }
            },
        };
    },
};

/** The optional-spread duplication rule. */
export const optionalSpreadDuplicationRule = {
    meta: {
        type: "suggestion",
        docs: {
            description:
                "One optional-spread helper serves a file; the shape is never written twice.",
        },
        schema: [],
        messages: {
            duplicate:
                "{{count}} optional spreads repeat the same shape — use one optional-field helper.",
        },
    },
    /** Build the rule visitor; ESLint calls it once per file. */
    create(context) {
        return {
            // eslint-disable-next-line @typescript-eslint/naming-convention -- visitor API key
            Program(program) {
                for (const finding of optionalSpreadDuplications({
                    root: program,
                })) {
                    context.report({
                        node: finding.node,
                        messageId: "duplicate",
                        data: { count: String(finding.count) },
                    });
                }
            },
        };
    },
};
