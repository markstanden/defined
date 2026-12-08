// Type declarations for the baked cognitive-complexity rule.
//
// The rule runs inside the image's ESLint config and is plain JS; this file
// gives the gate's own TypeScript test suite a faithful shape without turning
// the module into TypeScript. Parameters are `unknown` because the callers
// (tests and the .mjs config) pass ESTree-shaped plain objects.

/** One function's measured unit: the node, its name, and its score. */
export interface CognitiveFunction {
    /** The function AST node the rule reports on. */
    node: unknown;
    /** The reader-facing name, or `<anonymous>` when nothing names it. */
    name: string;
    /** The function's cognitive-complexity score. */
    score: number;
}

/** Every function under an AST root with its cognitive-complexity score. */
export function cognitiveComplexities(root: unknown): CognitiveFunction[];

/** The ESLint rule object for the cognitive-complexity floor. */
export const cognitiveComplexityRule: unknown;
