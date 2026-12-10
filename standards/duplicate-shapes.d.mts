// Type declarations for the baked duplicate-shape rules.
//
// The rules run inside the image's ESLint config and are plain JS; this file
// gives the gate's own TypeScript test suite a faithful shape.

/** One repeated conditional test. */
export interface DuplicateConditional {
    /** The test node the rule reports on. */
    node: unknown;
    /** Its normalised source text. */
    condition: string;
    /** The first occurrence's 1-based line, or 0 when the AST carries none. */
    firstLine: number;
}

/** One repeated optional spread. */
export interface DuplicateOptionalSpread {
    /** The spread node the rule reports on. */
    node: unknown;
    /** The property name the spread guards. */
    name: string;
    /** How many optional spreads the file holds. */
    count: number;
}

/** Every repeated conditional test, from the second occurrence. */
export function duplicateConditionals(input: {
    root: unknown;
    text: (node: unknown) => string;
}): DuplicateConditional[];

/** Every optional spread from the second occurrence. */
export function optionalSpreadDuplications(input: {
    root: unknown;
}): DuplicateOptionalSpread[];

/** The slice of ESLint's `context` the rules read. */
export interface DuplicateRuleContext {
    /** ESLint 10's source-code accessor. */
    sourceCode?: { getText(node: unknown): string };
    /** Pre-10 accessor, kept for the unit tests' fake context. */
    getSourceCode?: () => { getText(node: unknown): string };
    /** ESLint's reporter. */
    report(descriptor: {
        node: unknown;
        messageId: string;
        data: Record<string, string>;
    }): void;
}

/** The visitor either rule builds. */
export interface DuplicateRuleVisitors {
    /** Visit the file once and report every duplicate shape. */
    // eslint-disable-next-line @typescript-eslint/naming-convention -- visitor API key
    Program(program: unknown): void;
}

/** The duplicate-conditional rule object. */
export const duplicateConditionalsRule: {
    create(context: DuplicateRuleContext): DuplicateRuleVisitors;
};

/** The optional-spread duplication rule object. */
export const optionalSpreadDuplicationRule: {
    create(context: DuplicateRuleContext): DuplicateRuleVisitors;
};
