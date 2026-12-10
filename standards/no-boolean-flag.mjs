// no-boolean-flag.mjs — the in-house boolean-flag parameter rule.
//
// Plain ESM with no imports: the house config loads it inside the image, and a
// consumer that seeds `eslintConfig` runs the installed copy beside this file,
// so it may never reach for a package (see standards/node-eslint.md).
//
// A boolean parameter is two decisions behind one name: the caller writes
// `render(true)` and the test matrix doubles at every call site. The rule flags
// a shipping-code parameter typed `boolean` (or defaulting to a boolean
// literal) when the parameter is read in a condition — an `if`/ternary test, a
// `!`, a `&&`/`||` operand, or a loop test. A boolean that is only stored or
// forwarded is data, not a selector, and stays silent.
//
// Exempt by shape: an inline callback passed as a call argument, because the
// library owns that signature and there is no caller-side branch to name.
// Test and fixture files are exempt in the config, not here: a test helper's
// flag has no production caller to confuse.
//
// Deliberate ceiling (ponytail): the reference read is lexical and
// scope-aware only for a nested function that rebinds the same name. An alias
// (`const on = flag; if (on)`) is not followed; if that turns up for real,
// upgrade to one binding walk shared with the condition reader.

/** Function nodes that own parameters. */
const FUNCTIONS = new Set([
    "FunctionDeclaration",
    "FunctionExpression",
    "ArrowFunctionExpression",
]);

/** Nodes whose `test` is a condition a parameter can select. */
const CONDITION_TESTS = new Set([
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

/** Every AST child of a node, metadata fields excluded. */
function childNodes(node) {
    return Object.keys(node)
        .filter((key) => !SKIPPED_KEYS.has(key))
        .flatMap((key) => nodesOf(node[key]));
}

/** True when the identifier carries a `boolean` type annotation. */
function isBooleanType(node) {
    return node?.typeAnnotation?.typeAnnotation?.type === "TSBooleanKeyword";
}

/** True for a `true`/`false` literal default. */
function isBooleanLiteral(node) {
    return node?.type === "Literal" && typeof node.value === "boolean";
}

/** A boolean binding an `Identifier` declares, if it is one. */
function identifierBinding(node) {
    return isNode(node) && node.type === "Identifier" && isBooleanType(node)
        ? { node, name: node.name }
        : undefined;
}

/** The boolean binding an `AssignmentPattern` declares, if any. */
function assignmentBinding(param) {
    const left = param.left;
    if (left?.type !== "Identifier") {
        return [];
    }
    return isBooleanType(left) || isBooleanLiteral(param.right)
        ? [{ node: left, name: left.name }]
        : [];
}

/** The boolean binding one destructured object property declares, if any. */
function propertyBinding(property) {
    if (
        property?.type !== "Property" ||
        property.computed === true ||
        property.value?.type !== "AssignmentPattern"
    ) {
        return [];
    }
    const left = property.value.left;
    return left?.type === "Identifier" &&
        (isBooleanType(left) || isBooleanLiteral(property.value.right))
        ? [{ node: left, name: left.name }]
        : [];
}

/** The boolean bindings a destructured object parameter declares. */
function objectBindings(param) {
    return (param.properties ?? []).flatMap((property) => {
        const binding = identifierBinding(property?.value);
        return binding === undefined ? propertyBinding(property) : [binding];
    });
}

/** Every boolean binding one parameter declares. */
function booleanBindings(param) {
    if (!isNode(param)) {
        return [];
    }
    if (param.type === "TSParameterProperty") {
        return booleanBindings(param.parameter);
    }
    if (param.type === "AssignmentPattern") {
        return assignmentBinding(param);
    }
    if (param.type === "ObjectPattern") {
        return objectBindings(param);
    }
    const binding = identifierBinding(param);
    return binding === undefined ? [] : [binding];
}

/** True when a function rebinds `name` as one of its own parameters. */
function bindsName(node, name) {
    return (node.params ?? []).some((param) =>
        booleanBindings(param).some((binding) => binding.name === name),
    );
}

/** True when a member expression reads the named binding. */
function memberReferences(node, name) {
    return (
        referencesName(node.object, name) ||
        (node.computed === true && referencesName(node.property, name))
    );
}

/** True when an object property reads the named binding. */
function propertyReferences(node, name) {
    return (
        (node.computed === true && referencesName(node.key, name)) ||
        referencesName(node.value, name)
    );
}

/** True when any child reads the named binding. */
function childReferences(node, name) {
    return childNodes(node).some((child) => referencesName(child, name));
}

/**
 * True when `name` is read somewhere under `node`. Scope-aware: a nested
 * function that rebinds the name is a different variable. Non-reference
 * positions (a member's property, a declaration's id) are skipped.
 */
function referencesName(node, name) {
    if (!isNode(node)) {
        return false;
    }
    if (node.type === "Identifier") {
        return node.name === name;
    }
    if (FUNCTIONS.has(node.type)) {
        return !bindsName(node, name) && referencesName(node.body, name);
    }
    if (node.type === "MemberExpression") {
        return memberReferences(node, name);
    }
    if (node.type === "Property") {
        return propertyReferences(node, name);
    }
    if (node.type === "VariableDeclarator") {
        return referencesName(node.init, name);
    }
    return childReferences(node, name);
}

/** True when a node is a negated reference to the parameter. */
function negatedReference(node, name) {
    return (
        node.type === "UnaryExpression" &&
        node.operator === "!" &&
        referencesName(node.argument, name)
    );
}

/** True when a node is a `&&`/`||` expression reading the parameter. */
function logicalReference(node, name) {
    return (
        node.type === "LogicalExpression" &&
        (node.operator === "&&" || node.operator === "||") &&
        referencesName(node, name)
    );
}

/** True when any child sits in a condition reading the parameter. */
function childCondition(node, name) {
    return childNodes(node).some((child) => usedInCondition(child, name));
}

/** True when the parameter `name` is read inside a condition under `body`. */
function usedInCondition(body, name) {
    if (!isNode(body)) {
        return false;
    }
    if (FUNCTIONS.has(body.type) && bindsName(body, name)) {
        return false;
    }
    if (CONDITION_TESTS.has(body.type) && referencesName(body.test, name)) {
        return true;
    }
    if (negatedReference(body, name) || logicalReference(body, name)) {
        return true;
    }
    if (FUNCTIONS.has(body.type)) {
        return usedInCondition(body.body, name);
    }
    return childCondition(body, name);
}

/** The static name carried by a key node, or undefined. */
function nameOfKey(key) {
    if (key?.type === "Identifier") {
        return key.name;
    }
    if (key?.type === "PrivateIdentifier") {
        return `#${key.name}`;
    }
    return typeof key?.value === "string" || typeof key?.value === "number"
        ? String(key.value)
        : undefined;
}

/** The static key of a class method or object-literal function, or undefined. */
function keyName(parent) {
    return parent?.computed === true ? undefined : nameOfKey(parent?.key);
}

/** The reader-facing name of a function-like node. */
function functionName(node, parent) {
    if (node.id?.type === "Identifier") {
        return node.id.name;
    }
    return keyName(parent) ?? variableName(parent) ?? "<anonymous>";
}

/** The name a function expression is bound to, or undefined. */
function variableName(parent) {
    return parent?.type === "VariableDeclarator" &&
        parent.id?.type === "Identifier"
        ? parent.id.name
        : undefined;
}

/** True when the function is an argument whose signature a library fixes. */
function isCallArgument(node, parent) {
    return (
        (parent?.type === "CallExpression" ||
            parent?.type === "NewExpression") &&
        (parent.arguments ?? []).includes(node)
    );
}

/** The flags one function declares, if it is a judged function at all. */
function functionFlags(node, parent) {
    if (!FUNCTIONS.has(node.type) || isCallArgument(node, parent)) {
        return [];
    }
    const fnName = functionName(node, parent);
    return (node.params ?? []).flatMap((param) =>
        booleanBindings(param)
            .filter((binding) => usedInCondition(node.body, binding.name))
            .map((binding) => ({
                node: binding.node,
                name: binding.name,
                fnName,
            })),
    );
}

/**
 * Every boolean parameter that selects behaviour, in source order.
 *
 * @param root An ESTree or typescript-eslint node — a Program in practice.
 * @returns The reporting node, the parameter name and its function's name.
 */
export function booleanFlags(root) {
    const flags = [];
    const visit = (node, parent) => {
        if (!isNode(node)) {
            return;
        }
        flags.push(...functionFlags(node, parent));
        for (const child of childNodes(node)) {
            visit(child, node);
        }
    };
    visit(root, null);
    return flags;
}

/** The house rule: report every boolean parameter read in a condition. */
export const noBooleanFlagRule = {
    meta: {
        type: "suggestion",
        docs: {
            description:
                "A boolean parameter never selects behaviour; use a caller branch or two named functions.",
        },
        schema: [],
        messages: {
            booleanFlag:
                'boolean parameter "{{name}}" in "{{fn}}" selects behaviour — use a caller branch or two named functions.',
        },
    },
    /** Build the rule visitor; ESLint calls it once per file. */
    create(context) {
        return {
            // ESLint's visitor contract spells this key `Program`; it is an API
            // name, not an identifier this repo styles.
            // eslint-disable-next-line @typescript-eslint/naming-convention -- visitor API key
            Program(program) {
                for (const flag of booleanFlags(program)) {
                    context.report({
                        node: flag.node,
                        messageId: "booleanFlag",
                        data: { name: flag.name, fn: flag.fnName },
                    });
                }
            },
        };
    },
};
