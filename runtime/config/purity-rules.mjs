// purity-rules.mjs — the baked rules behind the opt-in purity step.
//
// Plain ESM, loaded by runtime/config/purity.config.mjs inside the image. It
// imports only Node built-ins and receives everything else from ESLint's
// context, so the step never imports a consumer module or executes source.
//
// Seven rules share one policy object (repo-relative paths resolved by
// core/purity.mts):
//   defined/pure-module     — a declared pure module may not take a runtime
//                             dependency (built-in import/re-export, dynamic
//                             import, require, import-equals), read the
//                             enumerated ambient effects, or mutate a parameter.
//   defined/effect-adapter  — a frontier file uses no effect its allow entry
//                             does not name, and loads nothing dynamically
//                             unless its enclosing statement carries a
//                             `Why use dynamic-import here:` note.
//   defined/adapter-surface — every function of a frontier file, exported and
//                             private top-level alike, reaches one of that
//                             file's declared effects, or carries a
//                             `Why use adapter-surface here:` note.
//   defined/import-boundary — a file may not import a module its boundary rule
//                             denies it.
//   defined/cqs-command     — a declared command may not return a value.
//   defined/cqs-query       — a declared query may not write a parameter or a
//                             captured/ambient binding.
//   defined/cqs-targets     — a declared symbol must resolve to a supported,
//                             implemented top-level declaration.
//
// AST-only: no type information, no data flow, no proof of purity. The limits
// are documented in standards/node-purity.md and restated in each message's
// remedy.

import { isBuiltin } from "node:module";
import { posix, relative } from "node:path";

const AMBIENT_GLOBALS = new Set([
    "process",
    "console",
    "fetch",
    "performance",
    "setTimeout",
    "setInterval",
    "setImmediate",
]);

const TIMERS = new Set(["setTimeout", "setInterval", "setImmediate"]);

/** The Atomics members that wait on or wake a timer-like blocking operation. */
const TIMER_ATOMICS = new Set(["wait", "waitAsync", "notify"]);

/** The random members of the ambient `crypto` global; the rest is a digest. */
const RANDOM_MEMBERS = new Set([
    "getRandomValues",
    "randomBytes",
    "randomFill",
    "randomFillSync",
    "randomInt",
    "randomUUID",
]);

const POLICY_OPTIONS = [
    {
        type: "object",
        properties: { policy: { type: "object" } },
        required: ["policy"],
        additionalProperties: false,
    },
];

/** True when a callee is the ambient `Date` constructor or call. */
function isAmbientDate(callee, ambient) {
    return callee?.name === "Date" && ambient(callee);
}

/** Resolve a node through the TypeScript wrapper expressions that keep a value. */
function unwrap(node) {
    let current = node;
    for (;;) {
        if (
            current !== undefined &&
            current !== null &&
            (current.type === "TSAsExpression" ||
                current.type === "TSTypeAssertion" ||
                current.type === "TSNonNullExpression" ||
                current.type === "TSSatisfiesExpression" ||
                current.type === "TSInstantiationExpression" ||
                current.type === "ChainExpression")
        ) {
            current = current.expression;
            continue;
        }
        return current;
    }
}

/** True when a declaration is erased by TypeScript: `import type` or all-type specifiers. */
export function isTypeOnlyImport(node) {
    if (node.importKind === "type") {
        return true;
    }
    return (
        node.specifiers.length > 0 &&
        node.specifiers.every((specifier) => specifier.importKind === "type")
    );
}

/** True when a named export-from is erased: `export type` or all-type specifiers. */
export function isTypeOnlyExportNamed(node) {
    if (node.exportKind === "type") {
        return true;
    }
    return (
        node.specifiers.length > 0 &&
        node.specifiers.every((specifier) => specifier.exportKind === "type")
    );
}

/** True when `export *`/`export * as ns` is an erased type-only export. */
export function isTypeOnlyExportAll(node) {
    return node.exportKind === "type";
}

/** True when a specifier names a Node built-in, bare or under `node:`. */
export function isBuiltinSpecifier(specifier) {
    return specifier.startsWith("node:") || isBuiltin(specifier);
}

// The built-ins that reach outside the process, keyed by first path segment.
// Every other built-in the runtime ships (`path`, `url`, `util`, `assert`, …)
// is deterministic here and needs no declaration: that is the documented
// default, not a proof about every built-in. A module that gains an effect
// upstream is a table update in the gate.
const EFFECT_BUILTINS = new Map([
    ["child_process", "subprocess"],
    ["cluster", "subprocess"],
    ["console", "console"],
    ["dgram", "network"],
    ["dns", "network"],
    ["fs", "fs"],
    ["http", "network"],
    ["http2", "network"],
    ["https", "network"],
    ["net", "network"],
    ["os", "env"],
    ["perf_hooks", "clock"],
    ["process", "process"],
    ["sqlite", "fs"],
    ["timers", "timer"],
    ["tls", "network"],
    ["worker_threads", "subprocess"],
]);

/**
 * The effect a runtime import of `specifier` exercises, or null when the
 * module is deterministic (or not a built-in at all).
 *
 * `fs/promises` and any other subpath resolve by their first segment, so a
 * new entry point to a known effect family is classified without a table
 * change.
 */
export function builtinEffect(specifier) {
    if (!isBuiltinSpecifier(specifier)) {
        return null;
    }
    const name = specifier.startsWith("node:") ? specifier.slice("node:".length) : specifier;
    return EFFECT_BUILTINS.get(name.split("/")[0]) ?? null;
}

/** The timer effect of an Atomics wait/wake member, else null. */
function atomicsEffect(name, keys) {
    if (name !== "Atomics" || !TIMER_ATOMICS.has(keys[0])) {
        return null;
    }
    return "timer";
}

/**
 * The effect an ambient global exercises, keyed by the dotted member path
 * from the root identifier (`process.env` → `env`). A bare `process` is
 * `process`; `process.kill` is `process`; only `.env` is separately nameable,
 * because environment reads are the ones worth declaring apart from the rest.
 */
export function ambientEffect(name, keys) {
    if (name === "process") {
        return keys[0] === "env" ? "env" : "process";
    }
    if (name === "console") {
        return "console";
    }
    if (name === "fetch") {
        return "fetch";
    }
    if (TIMERS.has(name)) {
        return "timer";
    }
    if (name === "performance") {
        return "clock";
    }
    if (name === "crypto") {
        return RANDOM_MEMBERS.has(keys[0]) ? "random" : null;
    }
    return atomicsEffect(name, keys);
}

/** The literal key of a member expression (`a.b` or `a["b"]`), else null. */
export function staticMemberKey(member) {
    if (!member.computed) {
        return member.property?.type === "Identifier" ? member.property.name : null;
    }
    return member.property?.type === "Literal" && typeof member.property.value === "string"
        ? member.property.value
        : null;
}

/**
 * The dotted path of nested static member expressions, with the base
 * identifier: `globalThis["Math"].random` → `{ base: globalThis id,
 * keys: ["Math", "random"] }`. Null when any link is dynamic.
 */
export function memberPath(node) {
    const keys = [];
    let current = node;
    while (current?.type === "MemberExpression") {
        const key = staticMemberKey(current);
        if (key === null) {
            return null;
        }
        keys.unshift(key);
        current = current.object;
    }
    if (current?.type !== "Identifier") {
        return null;
    }
    return { base: current, keys };
}

/**
 * True when `node` is an `import.meta` member chain whose first key is `env`.
 * A dynamic key after `env` keeps the static segment; `import.meta.url` and a
 * dynamic key before `env` are not env reads.
 *
 * @param node A member expression candidate.
 * @returns Whether the chain reads `import.meta.env`.
 */
export function isImportMetaEnv(node) {
    let current = unwrap(node);
    const parts = [];
    while (current?.type === "MemberExpression") {
        parts.unshift(staticMemberKey(current));
        current = unwrap(current.object);
    }
    if (
        current?.type !== "MetaProperty" ||
        current.meta?.name !== "import" ||
        current.property?.name !== "meta"
    ) {
        return false;
    }
    return parts[0] === "env";
}

/** The root identifier of a member chain (`a.b.c` → `a`), else null. */
export function rootIdentifier(node) {
    let current = unwrap(node);
    while (current?.type === "MemberExpression") {
        current = unwrap(current.object);
    }
    return current?.type === "Identifier" ? current : null;
}

/** True for a `void <expr>` expression, which always yields undefined. */
export function isVoidExpression(node) {
    const inner = unwrap(node);
    return inner?.type === "UnaryExpression" && inner.operator === "void";
}

/** True for a bare `undefined` reference (caller decides whether it is shadowed). */
export function isUndefinedIdentifier(node) {
    const inner = unwrap(node);
    return inner?.type === "Identifier" && inner.name === "undefined";
}

/** Index every scope reference by its identifier, for binding-aware checks. */
function referenceIndex(sourceCode) {
    const byIdentifier = new Map();
    for (const scope of sourceCode.scopeManager.scopes) {
        for (const reference of scope.references) {
            byIdentifier.set(reference.identifier, reference);
        }
    }
    return byIdentifier;
}

/**
 * True when a value reference is ambient: unresolved, or a global declared by
 * the parser's lib with no local definition. A shadowing binding resolves to a
 * non-global scope (or has a definition) and is therefore not ambient.
 */
function isAmbientReference(reference) {
    if (reference === undefined || reference.isValueReference !== true) {
        return false;
    }
    if (reference.resolved === null) {
        return true;
    }
    return reference.resolved.scope?.type === "global" && reference.resolved.defs.length === 0;
}

/** The repo-relative path of the file being linted, with forward slashes. */
function repoFile(context) {
    const filename = context.filename ?? context.getFilename();
    const cwd = context.cwd ?? process.cwd();
    return relative(cwd, filename).split("\\").join("/");
}

/**
 * True when `node` sits inside a `typeof` type query, which TypeScript erases:
 * `typeof process` is a type reference, not a runtime read.
 */
function isInTypeQuery(sourceCode, node) {
    const ancestors = sourceCode.getAncestors(node);
    for (let index = ancestors.length - 1; index >= 0; index -= 1) {
        const type = ancestors[index].type;
        if (type === "MemberExpression" || type === "TSQualifiedName") {
            continue;
        }
        return type === "TSTypeQuery";
    }
    return false;
}

/** True for `globalThis.<key>` where `globalThis` is the ambient global. */
function isGlobalThisMember(callee, key, ambient) {
    const path = memberPath(callee);
    return (
        path !== null &&
        path.base.name === "globalThis" &&
        ambient(path.base) &&
        path.keys.length === 1 &&
        path.keys[0] === key
    );
}

/** The per-file CQS entry from a policy, or null. */
function cqsEntry(policy, file) {
    return policy?.cqs?.[file] ?? null;
}

/** Policy options as the rule receives them. */
function policyOf(context) {
    return context.options[0]?.policy;
}

/** Every top-level declaration that could name a CQS target. */
function declaredItems(program) {
    const items = [];
    function addDeclaration(declaration) {
        if (declaration === null || declaration === undefined) {
            return;
        }
        if (addFunctionDeclaration(declaration, items)) {
            return;
        }
        addVariableDeclaration(declaration, items);
    }
    for (const statement of program.body) {
        if (
            statement.type === "ExportNamedDeclaration" ||
            statement.type === "ExportDefaultDeclaration"
        ) {
            addDeclaration(statement.declaration);
        } else {
            addDeclaration(statement);
        }
    }
    return items;
}

/** Record a function declaration or an overload signature. */
function addFunctionDeclaration(declaration, items) {
    if (declaration.type !== "FunctionDeclaration" && declaration.type !== "TSDeclareFunction") {
        return false;
    }
    items.push({
        name: declaration.id?.name,
        kind: "function",
        node: declaration,
        implemented: declaration.type === "FunctionDeclaration" && declaration.body !== null,
    });
    return true;
}

/** Record each top-level const/let/var declaration as a possible target. */
function addVariableDeclaration(declaration, items) {
    if (declaration.type !== "VariableDeclaration") {
        return;
    }
    for (const declarator of declaration.declarations) {
        if (declarator.id?.type !== "Identifier") {
            continue;
        }
        const init = unwrap(declarator.init);
        const callable =
            init?.type === "ArrowFunctionExpression" || init?.type === "FunctionExpression";
        items.push({
            name: declarator.id.name,
            kind: callable ? "const-function" : "other",
            bindingKind: declaration.kind,
            node: callable ? init : declaration,
            implemented: callable,
        });
    }
}

const UNSUPPORTED_FORM =
    "v1 supports top-level function declarations and const-bound arrow/function expressions (no methods, generators, or let/var bindings)";

/**
 * Resolve one declared target name to its implementation.
 *
 * Returns `{ fn }` for a supported implementation, else `{ error, node }`.
 * A declaration without an implemented body never resolves — overload
 * signatures alone are reported, never silently checked.
 */
function resolveTarget(items, name) {
    const matches = items.filter((item) => item.name === name);
    if (matches.length === 0) {
        return {
            error:
                `"${name}" is declared in .defined.json purity but is not a top-level function declaration ` +
                "or const-bound arrow/function expression in this file",
            node: null,
        };
    }
    const other = matches.find((item) => item.kind === "other");
    if (other !== undefined) {
        return {
            error: `"${name}" is a ${other.bindingKind}-bound value that is not an arrow or function expression; ${UNSUPPORTED_FORM}`,
            node: other.node,
        };
    }
    const implementations = matches.filter((item) => item.implemented);
    if (implementations.length === 0) {
        return {
            error:
                `"${name}" has no implemented body (overload signatures alone do not count); ` +
                "a declaration is never counted as checked",
            node: matches[0].node,
        };
    }
    if (implementations.length > 1) {
        return {
            error: `"${name}" has more than one implementation in this file; ${UNSUPPORTED_FORM}`,
            node: implementations[1].node,
        };
    }
    const target = implementations[0];
    if (target.bindingKind !== undefined && target.bindingKind !== "const") {
        return {
            error: `"${name}" is a ${target.bindingKind}-bound value; ${UNSUPPORTED_FORM}`,
            node: target.node,
        };
    }
    if (target.node.generator === true) {
        return {
            error: `"${name}" is a generator; ${UNSUPPORTED_FORM}`,
            node: target.node,
        };
    }
    return { fn: target.node, node: target.node };
}

/** True when `variable` is declared at or inside the function's own scope. */
function isDeclaredWithin(variable, fnScope) {
    let scope = variable.scope;
    while (scope !== null && scope !== undefined) {
        if (scope === fnScope) {
            return true;
        }
        scope = scope.upper;
    }
    return false;
}

/** True when the resolved binding is a function parameter. */
function isParameter(variable) {
    return variable.defs.some((def) => def.type === "Parameter");
}

/** Collect write roots from an assignment target, carrying property-ness. */
function collectWrites(pattern, propertyRooted, out) {
    const node = unwrap(pattern);
    if (node === null || node === undefined) {
        return out;
    }
    switch (node.type) {
        case "Identifier":
            out.push({ id: node, property: propertyRooted });
            return out;
        case "MemberExpression": {
            const root = rootIdentifier(node);
            if (root !== null) {
                out.push({ id: root, property: true });
            }
            return out;
        }
        case "ObjectPattern":
            return collectObjectPattern(node, propertyRooted, out);
        case "ArrayPattern":
            return collectArrayPattern(node, propertyRooted, out);
        case "AssignmentPattern":
            return collectWrites(node.left, propertyRooted, out);
        case "RestElement":
            return collectWrites(node.argument, propertyRooted, out);
        default:
            return out;
    }
}

/** Collect write roots from an object destructuring pattern. */
function collectObjectPattern(node, propertyRooted, out) {
    for (const property of node.properties) {
        if (property.type === "Property") {
            collectWrites(property.value, propertyRooted, out);
        } else if (property.type === "RestElement") {
            collectWrites(property.argument, propertyRooted, out);
        }
    }
    return out;
}

/** Collect write roots from an array destructuring pattern. */
function collectArrayPattern(node, propertyRooted, out) {
    for (const element of node.elements) {
        if (element !== null) {
            collectWrites(element, propertyRooted, out);
        }
    }
    return out;
}

/** Message for an ambient read in a pure module. */
function ambientMessage(name) {
    if (TIMERS.has(name)) {
        return `schedules work with "${name}". Scheduling is an effect — move it to the caller.`;
    }
    if (name === "console") {
        return "writes to the ambient console. Move logging to the caller and pass the result in.";
    }
    return `reads the ambient global "${name}". Pass the value in as a parameter, or move the effect to the caller.`;
}

function clockMessage(kind) {
    if (kind === "Date()") {
        return "reads the ambient clock via Date(). Take the instant as a parameter; new Date(0) and an explicit instant are fine.";
    }
    if (kind === "new Date()") {
        return "reads the ambient clock via new Date(). Take the instant as a parameter; new Date(instant) is fine.";
    }
    return "reads the ambient clock via Date.now(). Take the instant as a parameter.";
}

/** One rule that vetoes runtime edges, ambient effects and parameter writes. */
export const pureModuleRule = {
    meta: {
        type: "problem",
        docs: {
            description:
                "A declared pure module takes no runtime dependency, reads no enumerated ambient effect and mutates no parameter.",
        },
        schema: POLICY_OPTIONS,
    },
    /** Build the rule visitor for one file. */
    create(context) {
        const policy = policyOf(context);
        const file = repoFile(context);
        if (!Array.isArray(policy?.pure) || !policy.pure.includes(file)) {
            return {};
        }
        const sourceCode = context.sourceCode;
        const references = referenceIndex(sourceCode);
        const ambient = (identifier) => isAmbientReference(references.get(identifier));

        function report(node, message) {
            context.report({ node, message });
        }

        function reportClockMember(node, path) {
            const dotted = path.keys.join(".");
            if (path.base.name === "Date" && dotted === "now") {
                report(node, clockMessage("Date.now()"));
                return true;
            }
            if (path.base.name === "Math" && dotted === "random") {
                report(
                    node,
                    "uses Math.random(). Take the random value as a parameter; deterministic Math helpers are fine.",
                );
                return true;
            }
            return false;
        }

        // Only the member itself reports: a longer chain such as
        // `Atomics.wait.bind(...)` is one expression and reports on this link
        // alone, exactly as `Date.now` does.
        function reportAtomicsMember(node, path) {
            if (path.base.name !== "Atomics" || path.keys.length !== 1) {
                return false;
            }
            const capability = ambientEffect("Atomics", path.keys);
            if (capability === null) {
                return false;
            }
            report(
                node,
                `uses Atomics.${path.keys.join(".")}() (${capability}). Move the blocking or waking operation to the caller.`,
            );
            return true;
        }

        function reportGlobalThisMember(node, path) {
            const dotted = path.keys.join(".");
            if (path.keys.length === 1 && AMBIENT_GLOBALS.has(path.keys[0])) {
                report(node, ambientMessage(path.keys[0]));
                return;
            }
            if (
                path.keys.length === 2 &&
                path.keys[0] === "Atomics" &&
                ambientEffect("Atomics", path.keys.slice(1)) !== null
            ) {
                report(
                    node,
                    `uses globalThis.Atomics.${path.keys.slice(1).join(".")}() (timer). Move the blocking or waking operation to the caller.`,
                );
                return;
            }
            if (dotted === "Date.now") {
                report(node, clockMessage("Date.now()"));
                return;
            }
            if (dotted === "Math.random") {
                report(
                    node,
                    "uses Math.random(). Take the random value as a parameter; deterministic Math helpers are fine.",
                );
            }
        }

        function checkGlobalPath(node) {
            const path = memberPath(node);
            if (path === null || !ambient(path.base)) {
                return;
            }
            if (reportClockMember(node, path) || reportAtomicsMember(node, path)) {
                return;
            }
            if (path.base.name === "globalThis") {
                reportGlobalThisMember(node, path);
            }
        }

        function checkClockCall(node) {
            const callee = unwrap(node.callee);
            if (callee?.type === "Identifier") {
                if (isAmbientDate(callee, ambient)) {
                    report(node, clockMessage("Date()"));
                }
                return;
            }
            if (isGlobalThisMember(callee, "Date", ambient)) {
                report(node, clockMessage("Date()"));
            }
        }

        function checkParameterWrite(pattern) {
            for (const write of collectWrites(pattern, false, [])) {
                if (!write.property) {
                    continue;
                }
                const variable = references.get(write.id)?.resolved;
                if (variable !== null && variable !== undefined && isParameter(variable)) {
                    report(
                        write.id,
                        `mutates parameter "${write.id.name}". Treat inputs as read-only and build a new value instead.`,
                    );
                }
            }
        }

        return {
            ["ImportDeclaration"]: (node) => {
                if (isTypeOnlyImport(node)) {
                    return;
                }
                if (!isBuiltinSpecifier(node.source.value)) {
                    return;
                }
                report(
                    node,
                    `imports "${node.source.value}". Move the Node built-in use to the caller and pass its contents or result into the calculation.`,
                );
            },
            ["ExportNamedDeclaration"]: (node) => {
                if (node.source === null || node.source === undefined) {
                    return;
                }
                if (isTypeOnlyExportNamed(node) || !isBuiltinSpecifier(node.source.value)) {
                    return;
                }
                report(
                    node,
                    `re-exports "${node.source.value}" at runtime. A pure module cannot pull in Node built-ins; move the dependency to the caller.`,
                );
            },
            ["ExportAllDeclaration"]: (node) => {
                if (isTypeOnlyExportAll(node) || !isBuiltinSpecifier(node.source.value)) {
                    return;
                }
                report(
                    node,
                    `re-exports all of "${node.source.value}" at runtime. A pure module cannot pull in Node built-ins; move the dependency to the caller.`,
                );
            },
            ["ImportExpression"]: (node) => {
                report(
                    node,
                    "uses dynamic import(). Load the dependency in the caller and pass the loaded value in; computed and literal specifiers are both rejected here.",
                );
            },
            ["TSImportEqualsDeclaration"]: (node) => {
                if (node.importKind === "type") {
                    return;
                }
                report(
                    node,
                    "uses a runtime import-equals loader. Move the dependency to the caller; use a type-only import if the reference is erased.",
                );
            },
            ["CallExpression"]: (node) => {
                checkClockCall(node);
                const callee = unwrap(node.callee);
                if (callee?.type === "Identifier" && callee.name === "require" && ambient(callee)) {
                    report(
                        node,
                        "uses the ambient CommonJS require() loader. Load the dependency in the caller and pass the value in.",
                    );
                }
            },
            ["NewExpression"]: (node) => {
                if (node.arguments.length !== 0) {
                    return;
                }
                const callee = unwrap(node.callee);
                if (callee?.type === "Identifier") {
                    if (isAmbientDate(callee, ambient)) {
                        report(node, clockMessage("new Date()"));
                    }
                    return;
                }
                if (isGlobalThisMember(callee, "Date", ambient)) {
                    report(node, clockMessage("new Date()"));
                }
            },
            ["Identifier"]: (node) => {
                if (isInTypeQuery(sourceCode, node)) {
                    return;
                }
                if (!AMBIENT_GLOBALS.has(node.name) || !ambient(node)) {
                    return;
                }
                report(node, ambientMessage(node.name));
            },
            ["MemberExpression"]: (node) => {
                if (isInTypeQuery(sourceCode, node)) {
                    return;
                }
                if (!isMemberLink(node) && isImportMetaEnv(node)) {
                    report(
                        node,
                        "reads import.meta.env. Pass the environment value in as a parameter and keep the module pure.",
                    );
                    return;
                }
                checkGlobalPath(node);
            },
            ["AssignmentExpression"]: (node) => {
                checkParameterWrite(node.left);
            },
            ["UpdateExpression"]: (node) => {
                checkParameterWrite(node.argument);
            },
            ["UnaryExpression"]: (node) => {
                if (node.operator === "delete") {
                    checkParameterWrite(node.argument);
                }
            },
            ["ForOfStatement"]: (node) => {
                if (node.left.type !== "VariableDeclaration") {
                    checkParameterWrite(node.left);
                }
            },
            ["ForInStatement"]: (node) => {
                if (node.left.type !== "VariableDeclaration") {
                    checkParameterWrite(node.left);
                }
            },
        };
    },
};

/** The query rule: no parameter property writes and no captured/global writes. */
export const cqsQueryRule = {
    meta: {
        type: "problem",
        docs: {
            description:
                "A declared query does not write parameters, captured bindings or ambient globals.",
        },
        schema: POLICY_OPTIONS,
    },
    /** Build the rule visitor for one file. */
    create(context) {
        const policy = policyOf(context);
        const file = repoFile(context);
        const entry = cqsEntry(policy, file);
        if (entry === null || (entry.queries ?? []).length === 0) {
            return {};
        }
        const sourceCode = context.sourceCode;
        const references = referenceIndex(sourceCode);
        const items = declaredItems(sourceCode.ast);
        const targets = new Map();
        for (const name of entry.queries) {
            const resolved = resolveTarget(items, name);
            if (resolved.fn !== undefined) {
                targets.set(resolved.fn, name);
            }
        }
        if (targets.size === 0) {
            return {};
        }
        const fnStack = [];

        function activeTarget() {
            for (let index = fnStack.length - 1; index >= 0; index -= 1) {
                const name = targets.get(fnStack[index]);
                if (name !== undefined) {
                    return { fn: fnStack[index], name };
                }
            }
            return null;
        }

        function reportGlobalWrite(write) {
            context.report({
                node: write.id,
                message: `writes the global "${write.id.name}". A query must not change observable state; move the write into a command.`,
            });
        }

        function reportParameterWrite(write) {
            if (!write.property) {
                return;
            }
            context.report({
                node: write.id,
                message: `mutates parameter "${write.id.name}". A query must not change its inputs; copy the value first, or move the mutation into a command.`,
            });
        }

        function reportOuterWrite(write) {
            context.report({
                node: write.id,
                message: `writes "${write.id.name}", which is declared outside the query. A query must not change observable state; move the write into a command or copy the value locally.`,
            });
        }

        function reportWrite(write, fnScope) {
            const variable = references.get(write.id)?.resolved;
            if (variable === null || variable === undefined) {
                reportGlobalWrite(write);
                return;
            }
            if (isParameter(variable) && variable.scope === fnScope) {
                reportParameterWrite(write);
                return;
            }
            if (!isDeclaredWithin(variable, fnScope)) {
                reportOuterWrite(write);
            }
        }

        function checkWrite(pattern) {
            const target = activeTarget();
            if (target === null) {
                return;
            }
            const fnScope = sourceCode.getScope(target.fn);
            for (const write of collectWrites(pattern, false, [])) {
                reportWrite(write, fnScope);
            }
        }

        function enter(node) {
            fnStack.push(node);
        }

        function exit() {
            fnStack.pop();
        }

        return {
            FunctionDeclaration: enter,
            FunctionExpression: enter,
            ArrowFunctionExpression: enter,
            "FunctionDeclaration:exit": exit,
            "FunctionExpression:exit": exit,
            "ArrowFunctionExpression:exit": exit,
            ["AssignmentExpression"]: (node) => {
                checkWrite(node.left);
            },
            ["UpdateExpression"]: (node) => {
                checkWrite(node.argument);
            },
            ["UnaryExpression"]: (node) => {
                if (node.operator === "delete") {
                    checkWrite(node.argument);
                }
            },
            ["ForOfStatement"]: (node) => {
                if (node.left.type !== "VariableDeclaration") {
                    checkWrite(node.left);
                }
            },
            ["ForInStatement"]: (node) => {
                if (node.left.type !== "VariableDeclaration") {
                    checkWrite(node.left);
                }
            },
        };
    },
};

/** The command rule: no value-bearing return in the declared implementation. */
export const cqsCommandRule = {
    meta: {
        type: "problem",
        docs: {
            description:
                "A declared command returns no value; it falls through, returns bare, or returns undefined/void.",
        },
        schema: POLICY_OPTIONS,
    },
    /** Build the rule visitor for one file. */
    create(context) {
        const policy = policyOf(context);
        const file = repoFile(context);
        const entry = cqsEntry(policy, file);
        if (entry === null || (entry.commands ?? []).length === 0) {
            return {};
        }
        const sourceCode = context.sourceCode;
        const references = referenceIndex(sourceCode);
        const items = declaredItems(sourceCode.ast);
        const targets = new Set();
        for (const name of entry.commands) {
            const resolved = resolveTarget(items, name);
            if (resolved.fn !== undefined) {
                targets.add(resolved.fn);
            }
        }
        if (targets.size === 0) {
            return {};
        }
        const fnStack = [];

        function noValue(node) {
            if (isVoidExpression(node)) {
                return true;
            }
            if (!isUndefinedIdentifier(node)) {
                return false;
            }
            return isAmbientReference(references.get(unwrap(node)));
        }

        function report(node, implicit) {
            context.report({
                node,
                message: implicit
                    ? "implicitly returns a value from an expression body. A command must not return data — use a block body and return nothing (or void); expose results through a query."
                    : "returns a value. A command must not return data — return nothing (or void); expose results through a query.",
            });
        }

        function enter(node) {
            fnStack.push(node);
            if (!targets.has(node)) {
                return;
            }
            if (
                node.type === "ArrowFunctionExpression" &&
                node.body.type !== "BlockStatement" &&
                !noValue(node.body)
            ) {
                report(node.body, true);
            }
        }

        function exit() {
            fnStack.pop();
        }

        return {
            FunctionDeclaration: enter,
            FunctionExpression: enter,
            ArrowFunctionExpression: enter,
            "FunctionDeclaration:exit": exit,
            "FunctionExpression:exit": exit,
            "ArrowFunctionExpression:exit": exit,
            ["ReturnStatement"]: (node) => {
                const fn = fnStack[fnStack.length - 1];
                if (fn === undefined || !targets.has(fn)) {
                    return;
                }
                if (node.argument === null || noValue(node.argument)) {
                    return;
                }
                report(node.argument, false);
            },
        };
    },
};

/** The target rule: stale, unimplemented and unsupported declarations report. */
export const cqsTargetsRule = {
    meta: {
        type: "problem",
        docs: {
            description:
                "Every declared command/query resolves to a supported, implemented top-level declaration.",
        },
        schema: POLICY_OPTIONS,
    },
    /** Build the rule visitor for one file. */
    create(context) {
        const policy = policyOf(context);
        const file = repoFile(context);
        const entry = cqsEntry(policy, file);
        if (entry === null) {
            return {};
        }
        const items = declaredItems(context.sourceCode.ast);
        return {
            ["Program"]: (node) => {
                for (const name of [...(entry.commands ?? []), ...(entry.queries ?? [])]) {
                    const resolved = resolveTarget(items, name);
                    if (resolved.error !== undefined) {
                        context.report({
                            node: resolved.node ?? node,
                            message: resolved.error,
                        });
                    }
                }
            },
        };
    },
};

/**
 * Classify the effect one AST node carries.
 *
 * One grammar home: the adapter rule asks "is this file's effect declared?",
 * and any rule that asks "does this code reach an effect?" reads the same
 * answer instead of growing a second detector. `capability` is a policy
 * capability name, or `"loader"` for a dynamic loader, which no declaration
 * permits.
 *
 * @param root0 the classifier's inputs
 * @param root0.sourceCode ESLint's source accessor for the file
 * @param root0.references Identifier references, so an ambient global can be
 *   told from a parameter of the same name
 * @returns A function from a node to `{ capability, detail }`, or null when
 *   the node carries no effect
 */
function effectClassifier({ sourceCode, references }) {
    const ambient = (identifier) => isAmbientReference(references.get(identifier));
    const effect = (capability, detail) => ({ capability, detail });
    const literalSpecifier = (node) =>
        node?.type === "Literal" && typeof node.value === "string" ? node.value : undefined;
    const specifierEffect = (specifier) => {
        if (typeof specifier !== "string") {
            return null;
        }
        const capability = builtinEffect(specifier);
        return capability === null ? null : effect(capability, `imports "${specifier}"`);
    };
    const loader = (detail, specifier) => ({
        capability: "loader",
        detail,
        effect: specifierEffect(specifier),
    });

    /**
     * The static key prefix above `node`, and whether the chain then
     * continues through a computed link. A fully static chain belongs to
     * `memberEffect`, which reports once at its outermost link; a dynamic
     * one would otherwise be invisible, so the root is reported with the
     * prefix it does carry (`process.env[name]` → `env`).
     */
    function staticMemberPrefix(node) {
        const keys = [];
        let current = node;
        while (current.parent?.type === "MemberExpression" && current.parent.object === current) {
            const key = staticMemberKey(current.parent);
            if (key === null) {
                return { keys, dynamic: true };
            }
            keys.push(key);
            current = current.parent;
        }
        return { keys, dynamic: false };
    }

    /**
     * The keys a computed member chain contributes, or null when the chain
     * is fully static and belongs to `memberEffect`.
     */
    function dynamicPrefixKeys(node) {
        if (node.parent?.type !== "MemberExpression" || node.parent.object !== node) {
            return [];
        }
        const prefix = staticMemberPrefix(node);
        return prefix.dynamic ? prefix.keys : null;
    }

    function importEffect(node) {
        if (isTypeOnlyImport(node)) {
            return null;
        }
        return specifierEffect(node.source.value);
    }

    function importExpressionEffect(node) {
        return loader("uses dynamic import()", literalSpecifier(node.source));
    }

    function importEqualsEffect(node) {
        if (node.importKind === "type") {
            return null;
        }
        const reference = node.moduleReference;
        const expression =
            reference?.type === "TSExternalModuleReference" ? reference.expression : undefined;
        return loader("uses a runtime import-equals loader", literalSpecifier(expression));
    }

    function exportNamedEffect(node) {
        if (node.source === null || node.source === undefined || isTypeOnlyExportNamed(node)) {
            return null;
        }
        const capability = builtinEffect(node.source.value);
        return capability === null ? null : effect(capability, `re-exports "${node.source.value}"`);
    }

    function exportAllEffect(node) {
        if (isTypeOnlyExportAll(node)) {
            return null;
        }
        const capability = builtinEffect(node.source.value);
        return capability === null
            ? null
            : effect(capability, `re-exports all of "${node.source.value}"`);
    }

    /** The clock read a bare `Date` callee names, when it is ambient. */
    function ambientDateCallEffect(callee) {
        return isAmbientDate(callee, ambient) ? effect("clock", "calls Date()") : null;
    }

    function callEffect(node) {
        const callee = unwrap(node.callee);
        if (callee?.type === "Identifier") {
            if (callee.name === "require" && ambient(callee)) {
                return loader(
                    "uses the ambient require() loader",
                    literalSpecifier(node.arguments[0]),
                );
            }
            return ambientDateCallEffect(callee);
        }
        if (isGlobalThisMember(callee, "Date", ambient)) {
            return effect("clock", "calls globalThis.Date()");
        }
        return null;
    }

    function newEffect(node) {
        if (node.arguments.length !== 0) {
            return null;
        }
        const callee = unwrap(node.callee);
        if (callee?.type === "Identifier" && callee.name === "Date" && ambient(callee)) {
            return effect("clock", "reads the clock via new Date()");
        }
        if (isGlobalThisMember(callee, "Date", ambient)) {
            return effect("clock", "reads the clock via new globalThis.Date()");
        }
        return null;
    }

    function identifierEffect(node) {
        if (isInTypeQuery(sourceCode, node)) {
            return null;
        }
        const keys = dynamicPrefixKeys(node);
        if (keys === null) {
            return null;
        }
        const capability = ambientEffect(node.name, keys);
        if (capability === null || !ambient(node)) {
            return null;
        }
        return effect(capability, `reads "${node.name}"`);
    }

    function globalThisEffect(node, keys) {
        const inner = keys[0];
        if (inner === undefined) {
            return null;
        }
        const rest = keys.slice(1);
        if (inner === "Date" && rest.join(".") === "now") {
            return effect("clock", "reads globalThis.Date.now()");
        }
        if (inner === "Math" && rest.join(".") === "random") {
            return effect("random", "calls globalThis.Math.random()");
        }
        const capability = ambientEffect(inner, rest);
        return capability === null ? null : effect(capability, `reads "globalThis.${inner}"`);
    }

    function namedMemberEffect(base, keys) {
        const dotted = keys.join(".");
        if (base.name === "Date" && dotted === "now") {
            return effect("clock", "reads Date.now()");
        }
        if (base.name === "Math" && dotted === "random") {
            return effect("random", "calls Math.random()");
        }
        const capability = ambientEffect(base.name, keys);
        return capability === null ? null : effect(capability, `reads "${base.name}"`);
    }

    function memberEffect(node) {
        if (isMemberLink(node) || isInTypeQuery(sourceCode, node)) {
            return null;
        }
        if (isImportMetaEnv(node)) {
            return effect("env", "reads import.meta.env");
        }
        const path = memberPath(node);
        if (path === null || !ambient(path.base)) {
            return null;
        }
        if (path.base.name === "globalThis") {
            return globalThisEffect(node, path.keys);
        }
        return namedMemberEffect(path.base, path.keys);
    }

    const BY_NODE_TYPE = new Map([
        ["ImportDeclaration", importEffect],
        ["ExportNamedDeclaration", exportNamedEffect],
        ["ExportAllDeclaration", exportAllEffect],
        ["ImportExpression", importExpressionEffect],
        ["TSImportEqualsDeclaration", importEqualsEffect],
        ["CallExpression", callEffect],
        ["NewExpression", newEffect],
        ["Identifier", identifierEffect],
        ["MemberExpression", memberEffect],
    ]);

    return function effectAt(node) {
        const classify = BY_NODE_TYPE.get(node.type);
        return classify === undefined ? null : classify(node);
    };
}

/**
 * True when a comment carries the deliberate dynamic-import seam note.
 *
 * @param comments Comments preceding a statement or import expression.
 * @returns Whether one records `Why use dynamic-import here:`.
 */
export function hasDynamicImportNote(comments) {
    return comments.some((comment) => /Why use dynamic-import here:/u.test(comment.value ?? ""));
}

/** True when this member is the object of a longer chain. */
function isMemberLink(node) {
    const parent = node.parent;
    return parent?.type === "MemberExpression" && parent.object === node;
}

/**
 * The adapter rule: a file inside the effect frontier uses no effect that its
 * `purity.effects.allow` entry does not name. Any other effect, and any dynamic
 * loader absent the deliberate seam note, is a finding; a declared effect the
 * file never exercises is dead policy and is reported too.
 *
 * Deterministic built-ins (`node:path`, `node:url`, `node:crypto`) and static
 * relative helpers are never effects, so an adapter keeps them without a
 * declaration; that is what keeps this contract distinct from the pure module's
 * total ban on runtime built-ins. Parameter writes are not effects and stay
 * `defined/pure-module`'s concern.
 */
export const effectAdapterRule = {
    meta: {
        type: "problem",
        docs: {
            description:
                "A frontier file is pure apart from the effects declared for it; an unlisted frontier file may use none.",
        },
        schema: POLICY_OPTIONS,
    },
    /** Build the rule visitor for one file. */
    create(context) {
        const policy = policyOf(context);
        const file = repoFile(context);
        const effects = policy?.effects;
        if (effects === undefined || !(effects.scope ?? []).includes(file)) {
            return {};
        }
        const declared = new Set(effects.allow?.[file] ?? []);
        const used = new Set();
        const sourceCode = context.sourceCode;
        const references = referenceIndex(sourceCode);
        const effectAt = effectClassifier({ sourceCode, references });

        function reportEffect(node, capability, detail) {
            used.add(capability);
            if (declared.has(capability)) {
                return;
            }
            context.report({
                node,
                message: `uses the "${capability}" effect (${detail}) without declaring it — add "${capability}" to purity.effects.allow["${file}"], or move the use into the file that declares it`,
            });
        }

        function reportLoader(node, detail) {
            context.report({
                node,
                message: `${detail}. An effect adapter loads nothing dynamically without a seam note: import it statically and pass the value in, or record "Why use dynamic-import here:" above the enclosing statement.`,
            });
        }

        /** True when the loader sits under a statement carrying the seam note. */
        function loadNoted(node) {
            let statement = node;
            while (
                statement.parent &&
                statement.parent.type !== "Program" &&
                statement.parent.type !== "BlockStatement"
            ) {
                statement = statement.parent;
            }
            return [node, statement].some((candidate) =>
                hasDynamicImportNote(sourceCode.getCommentsBefore(candidate)),
            );
        }

        /** Record or report the literal effect a loader's specifier carries. */
        function visitLoaderEffect(node, loaderEffect, noted) {
            if (noted) {
                reportEffect(node, loaderEffect.capability, loaderEffect.detail);
                return;
            }
            used.add(loaderEffect.capability);
        }

        /** Report a dynamic loader and any literal effect its specifier names. */
        function visitLoader(node, site) {
            const noted = loadNoted(node);
            if (site.effect !== null) {
                visitLoaderEffect(node, site.effect, noted);
            }
            if (!noted) {
                reportLoader(node, site.detail);
            }
        }

        /** Report the effect a node carries, if any; the loader has its own text. */
        function visit(node) {
            const site = effectAt(node);
            if (site === null) {
                return;
            }
            if (site.capability === "loader") {
                visitLoader(node, site);
                return;
            }
            reportEffect(node, site.capability, site.detail);
        }

        function reportUnused() {
            for (const capability of declared) {
                if (used.has(capability)) {
                    continue;
                }
                context.report({
                    node: sourceCode.ast,
                    message: `declares "${capability}" for this file in purity.effects.allow but never uses it — remove the declaration`,
                });
            }
        }
        return {
            ["ImportDeclaration"]: visit,
            ["ExportNamedDeclaration"]: visit,
            ["ExportAllDeclaration"]: visit,
            ["ImportExpression"]: visit,
            ["TSImportEqualsDeclaration"]: visit,
            ["CallExpression"]: visit,
            ["NewExpression"]: visit,
            ["Identifier"]: visit,
            ["MemberExpression"]: visit,
            ["Program:exit"]: reportUnused,
        };
    },
};

/** AST keys a structural walk never descends: back-edges and location data. */
const WALK_SKIPPED = new Set([
    "parent",
    "loc",
    "range",
    "tokens",
    "comments",
    "leadingComments",
    "trailingComments",
]);

/** True for a parsed node rather than a token or a location. */
function isAstNode(value) {
    return value !== null && typeof value === "object" && typeof value.type === "string";
}

/** Every direct child node of `node`, in field order. */
function astChildren(node) {
    return Object.entries(node)
        .filter(([key]) => !WALK_SKIPPED.has(key))
        .flatMap(([, value]) => (Array.isArray(value) ? value : [value]))
        .filter(isAstNode);
}

/** Visit `root` and every node under it, depth first. */
function walkAst(root, visit) {
    visit(root);
    for (const child of astChildren(root)) {
        walkAst(child, visit);
    }
}

/** The function a declarator's initialiser holds, when it is one. */
function initialiserFunction(init) {
    const value = unwrap(init);
    if (value?.type === "ArrowFunctionExpression" || value?.type === "FunctionExpression") {
        return value;
    }
    return null;
}

/** The named function a declaration node binds, when it binds one. */
function functionBinding(node) {
    if (node.type === "FunctionDeclaration" && node.id?.type === "Identifier") {
        return { name: node.id.name, fn: node };
    }
    if (node.type !== "VariableDeclarator" || node.id?.type !== "Identifier") {
        return null;
    }
    const fn = initialiserFunction(node.init);
    return fn === null ? null : { name: node.id.name, fn };
}

/** Every effect site and every named function in one program. */
function inventoryOf(program, effectAt, effectNames) {
    const effects = new Set();
    const functions = new Map();
    walkAst(program, (node) => {
        if (effectAt(node) !== null) {
            effects.add(node);
        }
        const binding = functionBinding(node);
        if (binding !== null) {
            functions.set(binding.name, binding.fn);
        }
    });
    return { effects, functions, effectNames };
}

/**
 * Local names whose use reaches an effect without an effect node of their own:
 * a binding from an effect built-in (`readFile` from `node:fs/promises`), or
 * one imported from another declared adapter, which forwards to wiring that
 * file owns.
 */
/** The runtime local names an import declaration binds; type-only ones bind nothing. */
function runtimeBindings(node) {
    return node.specifiers
        .filter((binding) => binding.importKind !== "type")
        .map((binding) => binding.local.name);
}

/** A local name reaches an effect when it is bound to an effect built-in or to
 * another declared adapter, which forwards to wiring that file owns. */
function effectNamesOf(program, file, adapterFiles) {
    const names = new Set();
    walkAst(program, (node) => {
        if (node.type !== "ImportDeclaration" || isTypeOnlyImport(node)) {
            return;
        }
        const specifier = node.source.value;
        const target = boundaryTargets({ file, specifier });
        const candidates =
            target === null
                ? []
                : [target.base, target.source].filter((candidate) => candidate !== null);
        const reachesAdapter = candidates.some((candidate) => adapterFiles.has(candidate));
        if (!reachesAdapter && builtinEffect(specifier) === null) {
            return;
        }
        for (const name of runtimeBindings(node)) {
            names.add(name);
        }
    });
    return names;
}

/** The local functions a body calls by name, or passes as a call argument
 * (`mounts.flatMap(mountEntryProblems)`): a local handed to a call is reached
 * through it, so its effects count. A bare reference (`return local`) is not a
 * call and does not forward, and a parameter that shadows a local name is a
 * different binding, so it is not followed. */
function calledLocals(fn, functions) {
    const called = new Set();
    const shadowed = parameterNames(fn);
    const follow = (node) => {
        if (node?.type !== "Identifier" || shadowed.has(node.name)) {
            return;
        }
        const next = functions.get(node.name);
        if (next !== undefined) {
            called.add(next);
        }
    };
    walkAst(fn, (node) => {
        if (node.type !== "CallExpression") {
            return;
        }
        follow(node.callee);
        for (const argument of node.arguments ?? []) {
            follow(argument);
        }
    });
    return [...called];
}

/** The names a function's own parameters bind, which shadow module locals. */
function parameterNames(fn) {
    const names = new Set();
    for (const parameter of fn.params ?? []) {
        recordBindingNames(parameter, names);
    }
    return names;
}

/** Every identifier a parameter binding names, including a default's left side. */
function recordBindingNames(node, names) {
    if (node?.type === "Identifier") {
        names.add(node.name);
        return;
    }
    if (node?.type === "AssignmentPattern") {
        recordBindingNames(node.left, names);
        return;
    }
    if (node?.type === "RestElement") {
        recordBindingNames(node.argument, names);
        return;
    }
    for (const child of patternChildren(node)) {
        recordBindingNames(child, names);
    }
}

/** The bindings an object or array pattern holds; anything else binds none. */
function patternChildren(node) {
    if (node?.type === "ObjectPattern") {
        return (node.properties ?? []).map((property) =>
            property.type === "Property" ? property.value : property,
        );
    }
    if (node?.type === "ArrayPattern") {
        return node.elements ?? [];
    }
    return [];
}

/**
 * True when a function itself reaches an effect: an effect site anywhere in it
 * (a parameter default included), or a name bound to an effect.
 */
function bodyHoldsEffect(fn, { effects, effectNames }) {
    let found = false;
    walkAst(fn, (node) => {
        found = found || effects.has(node);
        if (node.type === "Identifier" && effectNames.has(node.name)) {
            found = true;
        }
        if (
            node.type === "MemberExpression" &&
            node.object?.type === "Identifier" &&
            effectNames.has(node.object.name)
        ) {
            found = true;
        }
    });
    return found;
}

/**
 * True when a function reaches an effect directly, or through a local function
 * it calls, transitively within the file.
 */
function effectReached(fn, inventory) {
    const seen = new Set();
    const queue = [fn];
    while (queue.length > 0) {
        const current = queue.pop();
        if (seen.has(current)) {
            continue;
        }
        seen.add(current);
        if (bodyHoldsEffect(current, inventory)) {
            return true;
        }
        queue.push(...calledLocals(current, inventory.functions).filter((next) => !seen.has(next)));
    }
    return false;
}

/** The public methods of an exported class, constructor excluded. */
function classExports(declaration, anchor) {
    return (declaration.body?.body ?? [])
        .filter(
            (member) =>
                member.type === "MethodDefinition" &&
                member.kind !== "constructor" &&
                member.computed !== true,
        )
        .flatMap((member) => {
            const name = staticMemberKey(member);
            return name === null ? [] : [{ name, fn: member.value, anchor }];
        });
}

/** The exported functions a variable declaration binds. */
function declaratorExports(declaration, anchor) {
    return declaration.declarations.flatMap((declarator) => {
        const fn = initialiserFunction(declarator.init);
        if (fn === null || declarator.id?.type !== "Identifier") {
            return [];
        }
        return [{ name: declarator.id.name, fn, anchor }];
    });
}

/** The exported functions a declaration node carries. */
function declarationExports(declaration, anchor) {
    if (declaration.type === "FunctionDeclaration") {
        return [
            {
                name: declaration.id?.name ?? "<default>",
                fn: declaration,
                anchor,
            },
        ];
    }
    if (declaration.type === "ClassDeclaration") {
        return classExports(declaration, anchor);
    }
    if (declaration.type === "VariableDeclaration") {
        return declaratorExports(declaration, anchor);
    }
    return [];
}

/** The exported functions one export statement carries. */
function exportFunctions(node, functions) {
    if (node.declaration !== null && node.declaration !== undefined) {
        const declared = declarationExports(node.declaration, node);
        if (declared.length > 0) {
            return declared;
        }
    }
    if (node.declaration?.type === "Identifier") {
        const fn = functions.get(node.declaration.name);
        return fn === undefined ? [] : [{ name: node.declaration.name, fn, anchor: node }];
    }
    return (node.specifiers ?? []).flatMap((specifier) => {
        const fn = functions.get(specifier.local?.name);
        return fn === undefined
            ? []
            : [
                  {
                      name: specifier.exported?.name ?? specifier.local?.name,
                      fn,
                      anchor: node,
                  },
              ];
    });
}

/** Every function a program exports, with the node that carries its export. */
function exportedFunctions(program, functions) {
    const exports = [];
    walkAst(program, (node) => {
        if (node.type === "ExportNamedDeclaration" || node.type === "ExportDefaultDeclaration") {
            exports.push(...exportFunctions(node, functions));
        }
    });
    return exports;
}

/**
 * The private functions a top-level statement declares: an unexported function
 * declaration, or an unexported binding whose initialiser is a function. The
 * statement carries the anchor so a `Why use adapter-surface here:` note above
 * it silences every binding it declares.
 *
 * A binding is not private when an export names it — directly, by specifier or
 * as the default: the export is judged, with its own name and label.
 */
function topLevelPrivateFunctions(program, exportedFns) {
    const exported = new Set(exportedFns.map((entry) => entry.fn));
    return program.body.flatMap((node) =>
        topLevelBindings(node)
            .filter((binding) => !exported.has(binding.fn))
            .map((binding) => ({ ...binding, anchor: node })),
    );
}

/** The function bindings one top-level statement holds, when it holds any. */
function topLevelBindings(node) {
    if (node.type === "FunctionDeclaration") {
        // An overload signature carries no body, so it is not behaviour.
        const binding = node.body === null ? null : functionBinding(node);
        return binding === null ? [] : [binding];
    }
    if (node.type !== "VariableDeclaration") {
        return [];
    }
    return node.declarations.flatMap((declarator) => {
        const binding = functionBinding(declarator);
        return binding === null ? [] : [binding];
    });
}

/**
 * The functions the module's own top level binds, by name. An export resolves
 * in module scope, so a nested closure that rebinds a name never changes which
 * function an export names.
 */
function topLevelFunctions(program) {
    const functions = new Map();
    for (const node of program.body) {
        for (const binding of topLevelBindings(node)) {
            functions.set(binding.name, binding.fn);
        }
    }
    return functions;
}

/**
 * The adapter-surface rule: an effect adapter is wiring, so every export of a
 * `purity.effects.allow` file must reach one of that file's capabilities —
 * directly, or through a local function it calls. A pure export inside an
 * adapter is behaviour escaping the per-file coverage floor; the remedy is a
 * move, not a comment.
 *
 * A private top-level function is judged the same way: a pure helper in an
 * adapter hides behind the same floor whether or not it is exported. A nested
 * closure lives inside a function body, not at the top level, so it is not a
 * second finding.
 *
 * Exported constants and types are not behaviour and are exempt. A deliberate
 * test seam carries `Why use adapter-surface here:` above the export.
 *
 * Deliberate ceilings: a call through a variable, a property or a cross-file
 * function is unread, and a class export judges only its methods.
 */
export const adapterSurfaceRule = {
    meta: {
        type: "problem",
        docs: {
            description:
                "Every top-level function of an effect adapter reaches one of the capabilities that file declares; a pure helper belongs in its own module.",
        },
        schema: POLICY_OPTIONS,
    },
    /** Build the rule visitor for one file. */
    create(context) {
        const policy = policyOf(context);
        const file = repoFile(context);
        const effects = policy?.effects;
        const declared = effects?.allow?.[file];
        if (effects === undefined || declared === undefined) {
            return {};
        }
        const sourceCode = context.sourceCode;
        const references = referenceIndex(sourceCode);
        const effectAt = effectClassifier({ sourceCode, references });

        /** True when a `Why use adapter-surface here:` note sits above a node. */
        function noted(entry) {
            return [entry.anchor, entry.fn].some((node) =>
                sourceCode
                    .getCommentsBefore(node)
                    .some((comment) => /Why use adapter-surface here:/u.test(comment.value)),
            );
        }

        function reportProgram() {
            const program = sourceCode.ast;
            const adapterFiles = new Set(Object.keys(effects.allow ?? {}));
            const inventory = inventoryOf(
                program,
                effectAt,
                effectNamesOf(program, file, adapterFiles),
            );
            const exported = exportedFunctions(
                program,
                new Map([...inventory.functions, ...topLevelFunctions(program)]),
            );
            const judgement = [
                ...exported.map((entry) => ({ ...entry, what: "export" })),
                ...topLevelPrivateFunctions(program, exported).map((entry) => ({
                    ...entry,
                    what: "private function",
                })),
            ];
            for (const entry of judgement) {
                if (noted(entry) || effectReached(entry.fn, inventory)) {
                    continue;
                }
                context.report({
                    node: entry.fn,
                    message: `${entry.what} "${entry.name}" reaches none of the effects declared for this adapter (${declared.join(", ")}): move a pure helper into its own module, or record "Why use adapter-surface here:" above it`,
                });
            }
        }

        return { ["Program:exit"]: reportProgram };
    },
};

/** The source module a compiled specifier names: `./a.mjs` → `./a.mts`. */
const SOURCE_SPELLINGS = new Map([
    [".cjs", ".cts"],
    [".js", ".ts"],
    [".jsx", ".tsx"],
    [".mjs", ".mts"],
]);

/**
 * The repo paths a relative `specifier` in `file` may name, or null when the
 * specifier is not a relative edge. A source file is importable under the
 * extension it carries and the one it compiles to, so both spellings are
 * returned: `../store.mjs` names `store.mts` in an emitting repository, and a
 * package or built-in has no direction to hold.
 */
export function boundaryTargets({ file, specifier }) {
    if (typeof specifier !== "string" || !specifier.startsWith(".")) {
        return null;
    }
    const base = posix.normalize(posix.join(posix.dirname(file), specifier)).replace(/\/$/u, "");
    if (base.startsWith("..")) {
        return null;
    }
    const extension = posix.extname(base);
    const source = SOURCE_SPELLINGS.get(extension);
    return {
        base,
        source: source === undefined ? null : `${base.slice(0, -extension.length)}${source}`,
    };
}

/** The extensions a directory's index module may carry. */
const INDEX_EXTENSIONS = [".cjs", ".cts", ".js", ".jsx", ".mjs", ".mts", ".ts", ".tsx"];

/**
 * The boundary rule: a file matched by a `purity.boundaries` rule may not import
 * a file its `deny` list names. The policy arrives flattened to exact repo
 * paths, so this rule compares one resolved specifier against a set and never
 * carries the selector dialect.
 *
 * Only relative specifiers are parents in the graph; a bare name is a package
 * or a built-in and has no direction to hold. Type-only imports and re-exports
 * erase at runtime, so they cross freely.
 */
export const importBoundaryRule = {
    meta: {
        type: "problem",
        docs: {
            description: "A file may not import a module that purity.boundaries denies it.",
        },
        schema: POLICY_OPTIONS,
    },
    /** Build the rule visitor for one file. */
    create(context) {
        const policy = policyOf(context);
        const file = repoFile(context);
        const denied = policy?.boundaries?.[file];
        if (denied === undefined || denied.length === 0) {
            return {};
        }
        const denySet = new Set(denied);
        const references = referenceIndex(context.sourceCode);

        /**
         * The denied index module a directory import resolves to, or null. Only
         * that directory's own index counts: an ancestor which merely contains
         * a denied file is not a breach, because importing it loads its own
         * index and nothing below.
         */
        function deniedIndex(target) {
            const candidates = INDEX_EXTENSIONS.map((extension) => `${target}/index${extension}`);
            return candidates.find((candidate) => denySet.has(candidate)) ?? null;
        }

        /**
         * The denied path a specifier reaches, or null. A directory import
         * (`../infra`) resolves through the directory's index, so a denied one
         * is a breach of the same direction.
         */
        function deniedFor(specifier) {
            const targets = boundaryTargets({ file, specifier });
            if (targets === null) {
                return null;
            }
            if (denySet.has(targets.base)) {
                return { target: targets.base, directory: false };
            }
            if (targets.source !== null && denySet.has(targets.source)) {
                return { target: targets.source, directory: false };
            }
            if (posix.extname(targets.base) === "" && deniedIndex(targets.base) !== null) {
                return { target: targets.base, directory: true };
            }
            return null;
        }

        function check(node, specifier) {
            const deniedTarget = deniedFor(specifier);
            if (deniedTarget === null) {
                return;
            }
            const what = deniedTarget.directory
                ? `the directory "${deniedTarget.target}"`
                : `"${deniedTarget.target}"`;
            context.report({
                node,
                message: `imports ${what}, which purity.boundaries forbids from this file — move the shared piece down, or take it as a parameter`,
            });
        }

        function checkImport(node) {
            if (isTypeOnlyImport(node)) {
                return;
            }
            check(node, node.source.value);
        }

        function checkExportNamed(node) {
            if (isTypeOnlyExportNamed(node)) {
                return;
            }
            check(node, node.source?.value);
        }

        function checkExportAll(node) {
            if (isTypeOnlyExportAll(node)) {
                return;
            }
            check(node, node.source.value);
        }

        function checkDynamic(node) {
            const source = node.source;
            if (source?.type === "Literal") {
                check(node, source.value);
            }
        }

        function checkRequire(node) {
            const callee = unwrap(node.callee);
            if (
                callee?.type !== "Identifier" ||
                callee.name !== "require" ||
                !isAmbientReference(references.get(callee))
            ) {
                return;
            }
            const argument = node.arguments[0];
            if (argument?.type === "Literal") {
                check(node, argument.value);
            }
        }

        function checkImportEquals(node) {
            if (node.importKind === "type") {
                return;
            }
            const reference = node.moduleReference;
            if (reference?.type !== "TSExternalModuleReference") {
                return;
            }
            const expression = reference.expression;
            if (expression?.type === "Literal") {
                check(node, expression.value);
            }
        }

        return {
            ["ImportDeclaration"]: checkImport,
            ["ExportNamedDeclaration"]: checkExportNamed,
            ["ExportAllDeclaration"]: checkExportAll,
            ["ImportExpression"]: checkDynamic,
            ["TSImportEqualsDeclaration"]: checkImportEquals,
            ["CallExpression"]: checkRequire,
        };
    },
};
