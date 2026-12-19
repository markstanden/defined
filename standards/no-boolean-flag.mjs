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
// The same flag reaches a condition through a property: `this.recursive =
// recursive` in a constructor and `if (!this.recursive)` in a later method of
// the same class reports through "this.recursive". A literal assignment
// (`this.stopped = true`) is lifecycle data and stays silent, as does a
// property with no parameter behind it. The property read is same-class only,
// non-computed (`this["x"]` is unread), and does not follow an alias or a
// nested class.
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

import { childNodes, isNode } from "./ast-walk.mjs";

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

/** True when any child sits in a condition matching `reads`. */
function childCondition(node, reads, shadowed, skip) {
    return childNodes(node).some((child) =>
        usedInCondition(child, reads, shadowed, skip),
    );
}

/** True when the node itself is a condition holding a match for `reads`. */
function conditionMatches(node, reads) {
    if (CONDITION_TESTS.has(node.type)) {
        return reads(node.test);
    }
    if (node.type === "UnaryExpression") {
        return node.operator === "!" && reads(node.argument);
    }
    if (node.type === "LogicalExpression") {
        return (
            (node.operator === "&&" || node.operator === "||") && reads(node)
        );
    }
    return false;
}

/**
 * True when a condition under `body` holds a match for `reads`. A nested
 * function matching `shadowed` is a different scope and is not entered; a
 * node matching `skip` (a nested class) is opaque.
 */
function usedInCondition(
    body,
    reads,
    shadowed = () => false,
    skip = () => false,
) {
    if (!isNode(body) || skip(body)) {
        return false;
    }
    if (FUNCTIONS.has(body.type)) {
        return (
            !shadowed(body) && usedInCondition(body.body, reads, shadowed, skip)
        );
    }
    if (conditionMatches(body, reads)) {
        return true;
    }
    return childCondition(body, reads, shadowed, skip);
}

/** True when the parameter `name` is read inside a condition under `body`. */
function parameterInCondition(body, name) {
    return usedInCondition(
        body,
        (node) => referencesName(node, name),
        (fn) => bindsName(fn, name),
    );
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
            .filter((binding) => parameterInCondition(node.body, binding.name))
            .map((binding) => ({
                node: binding.node,
                name: binding.name,
                fnName,
            })),
    );
}

/** True for a class node: a nested class's `this` is a different object. */
function isClassNode(node) {
    return (
        node.type === "ClassBody" ||
        node.type === "ClassDeclaration" ||
        node.type === "ClassExpression"
    );
}

/** The `this.<prop>` name a member expression reads, or undefined. */
function thisPropertyName(node) {
    if (
        node?.type !== "MemberExpression" ||
        node.object?.type !== "ThisExpression" ||
        node.computed === true
    ) {
        return undefined;
    }
    const name = nameOfKey(node.property);
    return name === undefined ? undefined : `this.${name}`;
}

/** True when the tree under `node` reads `this.<property>`. */
function readsThisProperty(node, property) {
    if (!isNode(node)) {
        return false;
    }
    if (thisPropertyName(node) === property) {
        return true;
    }
    return childNodes(node).some((child) => readsThisProperty(child, property));
}

/** The boolean bindings a function declares, keyed by parameter name. */
function bindingNodes(fn) {
    return new Map(
        (fn.params ?? [])
            .flatMap((param) => booleanBindings(param))
            .map((binding) => [binding.name, binding.node]),
    );
}

/** The `this.<prop> = <boolean param>` assignment a node makes, if any. */
function propertyAssignment(node, bindings) {
    if (node.type !== "AssignmentExpression" || node.operator !== "=") {
        return undefined;
    }
    const property = thisPropertyName(node.left);
    const name =
        node.right?.type === "Identifier" ? node.right.name : undefined;
    if (property === undefined || name === undefined || !bindings.has(name)) {
        return undefined;
    }
    return { property, name, node: bindings.get(name) };
}

/** The `this.<prop> = <boolean param>` assignments a function body makes. */
function propertyAssignments(fn) {
    const bindings = bindingNodes(fn);
    if (bindings.size === 0) {
        return [];
    }
    const found = [];
    const visit = (node) => {
        if (!isNode(node) || isClassNode(node)) {
            return;
        }
        const assignment = propertyAssignment(node, bindings);
        if (assignment !== undefined) {
            found.push(assignment);
        }
        for (const child of childNodes(node)) {
            visit(child);
        }
    };
    visit(fn.body);
    return found;
}

/** The functions one class body declares directly, with their reader-facing names. */
function classMethods(classBody) {
    return (classBody.body ?? []).flatMap((entry) => {
        const fn = entry?.value;
        if (!isNode(fn) || !FUNCTIONS.has(fn.type)) {
            return [];
        }
        return [{ fn, fnName: keyName(entry) ?? "<anonymous>" }];
    });
}

/**
 * Flags whose parameter is stored on `this` in one method and read in a
 * condition in the same class: `this.recursive = recursive`, later
 * `if (!this.recursive)`. A literal assignment (`this.stopped = true`) is
 * lifecycle data and stays silent; nested classes are unread.
 */
function classPropertyFlags(classBody) {
    const methods = classMethods(classBody);
    const assignments = methods.flatMap(({ fn, fnName }) =>
        propertyAssignments(fn).map((assignment) => ({
            ...assignment,
            fnName,
        })),
    );
    if (assignments.length === 0) {
        return [];
    }
    const properties = new Set(
        assignments.map((assignment) => assignment.property),
    );
    const read = new Set();
    for (const { fn } of methods) {
        for (const property of properties) {
            if (read.has(property)) {
                continue;
            }
            if (
                usedInCondition(
                    fn.body,
                    (node) => readsThisProperty(node, property),
                    () => false,
                    isClassNode,
                )
            ) {
                read.add(property);
            }
        }
    }
    return assignments
        .filter((assignment) => read.has(assignment.property))
        .map(({ node, name, fnName, property }) => ({
            node,
            name,
            fnName,
            property,
        }));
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
        if (node.type === "ClassBody") {
            flags.push(...classPropertyFlags(node));
        }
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
                "A boolean parameter never selects behaviour; use a caller branch or two named functions, or translate a whole-document shape or options object at the boundary.",
        },
        schema: [],
        messages: {
            booleanFlag:
                'boolean parameter "{{name}}" in "{{fn}}" selects behaviour — use a caller branch or two named functions; translate a whole-document shape or options object at the boundary rather than threading a flag.',
            booleanProperty:
                'boolean parameter "{{name}}" in "{{fn}}" selects behaviour through "{{property}}" — use a caller branch or two named functions; translate a whole-document shape or options object at the boundary rather than threading a flag.',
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
                        messageId:
                            flag.property === undefined
                                ? "booleanFlag"
                                : "booleanProperty",
                        data: {
                            name: flag.name,
                            fn: flag.fnName,
                            ...(flag.property === undefined
                                ? {}
                                : { property: flag.property }),
                        },
                    });
                }
            },
        };
    },
};
