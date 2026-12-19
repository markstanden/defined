// Type declarations for the baked cognitive-complexity rule.
//
// The rule runs inside the image's ESLint config and is plain JS; this file
// gives the gate's own TypeScript test suite a faithful shape without turning
// the module into TypeScript. Parameters are `unknown` where the callers
// (tests and the .mjs config) pass ESTree-shaped plain objects; the ESLint
// surfaces the tests drive are named.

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

/** One `context.report` call, as the rule makes it. */
export interface CognitiveReportDescriptor {
    /** The function node the finding is attached to. */
    node: unknown;
    /** The `meta.messages` key. */
    messageId: string;
    /** The message placeholders. */
    data: { name: string; score: string; max: string };
}

/** The slice of ESLint's `context` the rule reads. */
export interface CognitiveRuleContext {
    /** The rule options; the house config always passes `{ max }`. */
    options: ReadonlyArray<{ max?: number }>;
    /** ESLint's reporter. */
    report(descriptor: CognitiveReportDescriptor): void;
}

/** The visitor the rule builds; ESLint calls `Program` once per file. */
export interface CognitiveRuleVisitors {
    /** Measure every unit in the file and report those above `max`. */
    // eslint-disable-next-line @typescript-eslint/naming-convention -- visitor API key
    Program(program: unknown): void;
}

/** The ESLint rule object for the cognitive-complexity floor. */
export const cognitiveComplexityRule: {
    /** Rule metadata; `messages.tooComplex` is the reported message template. */
    meta: {
        type: string;
        docs: { description: string };
        schema: ReadonlyArray<unknown>;
        messages: { tooComplex: string };
    };
    create(context: CognitiveRuleContext): CognitiveRuleVisitors;
};
