// regex-density.mjs — the in-house regex-density rule.
//
// Plain ESM with no imports: the house config loads it inside the image, and a
// consumer that seeds `eslintConfig` runs the installed copy beside this file,
// so it may never reach for a package (see standards/node-eslint.md).
//
// The existing `regexp/*` floor catches catastrophic backtracking. This rule
// catches the other survivor family: a single literal carrying so many
// alternatives, optional groups and character classes that the grammar is the
// behaviour. Each occurrence scores one; a literal over the budget (default 6)
// reports, so the alternatives move to a named list or the match splits into
// two decisions.
//
// A dense literal bound to a named constant (or a class property) is already a
// grammar home: the reader can find it, name it in a review and test it per
// alternative. The rule reports only an **inline** dense literal, where the
// grammar is buried in the decision that consumes it. That is the one-grammar-
// home rule, not a line-count preference.
//
// Only a regex literal is read. A string passed to `new RegExp(...)` is a
// runtime expression, not source a reader can see at the call site, and is
// left to review.

/** Alternation, optional-quantifier and character-class point values. */
const POINT = 1;

/**
 * Score one regex pattern: alternations outside a class, optional
 * quantifiers (not lazy, not a group prefix) and character classes.
 *
 * @param pattern The regex source between the slashes.
 * @returns The three counts and their total.
 */
export function regexDensity(pattern) {
    const counts = { alternations: 0, optional: 0, classes: 0 };
    const state = { inClass: false, escaped: false };
    for (let index = 0; index < pattern.length; index += 1) {
        scanCharacter({ pattern, index, counts, state });
    }
    return {
        ...counts,
        total: counts.alternations + counts.optional + counts.classes,
    };
}

/** Score one character, updating the class/escape state. */
function scanCharacter({ pattern, index, counts, state }) {
    const character = pattern[index];
    if (state.escaped) {
        state.escaped = false;
        return;
    }
    if (character === "\\") {
        state.escaped = true;
        return;
    }
    if (state.inClass) {
        state.inClass = character !== "]";
        return;
    }
    if (character === "[") {
        state.inClass = true;
        counts.classes += POINT;
        return;
    }
    if (character === "|") {
        counts.alternations += POINT;
        return;
    }
    if (character === "?" && isOptionalQuantifier(pattern, index)) {
        counts.optional += POINT;
    }
}

/** True when the `?` at `index` is an optional quantifier, not lazy or a prefix. */
function isOptionalQuantifier(pattern, index) {
    const previous = pattern[index - 1];
    if (
        previous === "*" ||
        previous === "+" ||
        previous === "?" ||
        previous === "}"
    ) {
        return false;
    }
    const next = pattern[index + 1];
    return next !== ":" && next !== "=" && next !== "!" && next !== "<";
}

/** The default budget: one alternation pair, one optional and a class or two. */
export const DEFAULT_REGEX_DENSITY_MAX = 6;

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

/** Visit a node and every child, skipping metadata fields. */
function visit(node, onNode, parent = null) {
    if (!isNode(node)) {
        return;
    }
    onNode(node, parent);
    for (const key of Object.keys(node)) {
        if (SKIPPED_KEYS.has(key)) {
            continue;
        }
        for (const child of nodesOf(node[key])) {
            visit(child, onNode, node);
        }
    }
}

/** True when the literal initialises a named declaration. */
function isInitializer(node, parent) {
    return parent?.type === "VariableDeclarator" && parent.init === node;
}

/** True when the literal is the value of a class or object property. */
function isPropertyValue(node, parent) {
    return (
        (parent?.type === "PropertyDefinition" ||
            parent?.type === "Property") &&
        parent.value === node &&
        parent.computed !== true
    );
}

/** True when the literal is bound to a named constant, property or table. */
function isNamedHome(node, parent) {
    return (
        isInitializer(node, parent) ||
        parent?.type === "ArrayExpression" ||
        isPropertyValue(node, parent)
    );
}

/** One regex literal's finding. */
function densityFinding(node, parent, max) {
    const pattern = node.regex?.pattern;
    if (typeof pattern !== "string" || isNamedHome(node, parent)) {
        return undefined;
    }
    const density = regexDensity(pattern);
    return density.total > max
        ? {
              node,
              density,
              detail: `${density.alternations} alternatives, ${density.optional} optional, ${density.classes} classes`,
          }
        : undefined;
}

/** The house rule: report every regex literal over `max` (default 6). */
export const regexDensityRule = {
    meta: {
        type: "suggestion",
        docs: {
            description:
                "One regex literal stays under the density budget; alternatives belong in a named list and matches split by decision.",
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
            tooDense:
                "inline regex literal has density {{score}} ({{detail}}), max {{max}} — bind it to a named constant or split the match by decision.",
        },
    },
    /** Build the rule visitor; ESLint calls it once per file. */
    create(context) {
        const max = context.options[0]?.max ?? DEFAULT_REGEX_DENSITY_MAX;
        return {
            // ESLint's visitor contract spells this key `Program`; it is an API
            // name, not an identifier this repo styles.
            // eslint-disable-next-line @typescript-eslint/naming-convention -- visitor API key
            Program(program) {
                visit(program, (node, parent) => {
                    const finding = densityFinding(node, parent, max);
                    if (finding !== undefined) {
                        context.report({
                            node: finding.node,
                            messageId: "tooDense",
                            data: {
                                score: String(finding.density.total),
                                max: String(max),
                                detail: finding.detail,
                            },
                        });
                    }
                });
            },
        };
    },
};
