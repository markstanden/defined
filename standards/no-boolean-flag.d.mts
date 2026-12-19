// Type declarations for the baked no-boolean-flag rule.
//
// The rule runs inside the image's ESLint config and is plain JS; this file
// gives the gate's own TypeScript test suite a faithful shape without turning
// the module into TypeScript.

/** One boolean parameter that selects behaviour. */
export interface BooleanFlag {
    /** The parameter binding node the rule reports on. */
    node: unknown;
    /** The parameter's local name. */
    name: string;
    /** The reader-facing function name, or `<anonymous>`. */
    fnName: string;
    /** The `this.<prop>` the flag selects through, when it is stored on `this`. */
    property?: string;
}

/** Every boolean parameter read in a condition, in source order. */
export function booleanFlags(root: unknown): BooleanFlag[];

/** One `context.report` call, as the rule makes it. */
export interface BooleanFlagReportDescriptor {
    /** The parameter node the finding is attached to. */
    node: unknown;
    /** The `meta.messages` key. */
    messageId: string;
    /** The message placeholders; `property` only for a stored flag. */
    data: { name: string; fn: string; property?: string };
}

/** The slice of ESLint's `context` the rule reads. */
export interface BooleanFlagRuleContext {
    /** The rule options; the house config passes none. */
    options: ReadonlyArray<unknown>;
    /** ESLint's reporter. */
    report(descriptor: BooleanFlagReportDescriptor): void;
}

/** The visitor the rule builds; ESLint calls `Program` once per file. */
export interface BooleanFlagRuleVisitors {
    /** Report every boolean parameter read in a condition. */
    // eslint-disable-next-line @typescript-eslint/naming-convention -- visitor API key
    Program(program: unknown): void;
}

/** The ESLint rule object for the boolean-flag floor. */
export const noBooleanFlagRule: {
    /** Rule metadata; the message templates are reported message ids. */
    meta: {
        type: string;
        docs: { description: string };
        schema: ReadonlyArray<unknown>;
        messages: { booleanFlag: string; booleanProperty: string };
    };
    create(context: BooleanFlagRuleContext): BooleanFlagRuleVisitors;
};
