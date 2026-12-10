// ast-walk.mjs — the tiny AST helpers the in-house rules share.
//
// Plain ESM with no imports: the house config loads it inside the image, and a
// consumer that seeds `eslintConfig` runs the installed copy beside the config,
// so it may never reach for a package (see standards/node-eslint.md). The seed
// token installs it with the rule modules that import it.
//
// The rules read ESTree/typescript-eslint nodes as plain objects: every node
// has a string `type`, a node child sits under one field, and a list child is
// an array. Metadata fields are never walked, so a rule cannot loop on `parent`
// or re-read the token stream.

/** Node fields that are never AST children. */
export const SKIPPED_KEYS = new Set([
    "parent",
    "loc",
    "range",
    "start",
    "end",
    "tokens",
    "comments",
]);

/**
 * True for an AST node, false for a token, array, null or primitive.
 *
 * @param value The value to classify.
 * @returns True when the value is a node object.
 */
export function isNode(value) {
    return (
        value !== null &&
        typeof value === "object" &&
        typeof value.type === "string"
    );
}

/**
 * The node children carried by one field, whether the field is a list or not.
 *
 * @param value One field's value.
 * @returns The node children, with non-nodes dropped.
 */
export function nodesOf(value) {
    if (Array.isArray(value)) {
        return value.filter(isNode);
    }
    return isNode(value) ? [value] : [];
}

/**
 * Every AST child of a node, metadata fields excluded.
 *
 * @param node The parent node.
 * @returns The node children, flattened across fields.
 */
export function childNodes(node) {
    return Object.keys(node)
        .filter((key) => !SKIPPED_KEYS.has(key))
        .flatMap((key) => nodesOf(node[key]));
}
