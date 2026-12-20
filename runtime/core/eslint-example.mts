// core/eslint-example.mts — pure exclusion-line edits for the ESLint sidecar.
//
// The shell reads and writes `.git/info/exclude` through the fs adapter; these
// functions decide whether the sidecar entry is already present, how to append
// it with the right separator, and how to prune only its line.

import { ESLINT_EXAMPLE_NAME } from "./eslint-config.mts";

/** The next text for an exclusion file, and whether it differs from the current text. */
export interface ExclusionChange {
    /** True when the text changed and the shell must write it. */
    changed: boolean;
    /** The next exclusion file contents. */
    text: string;
}

/**
 * Add the sidecar entry to `.git/info/exclude` text: a no-op when a line already
 * names it, otherwise appended after a newline separator when needed and
 * newline-terminated.
 *
 * @param input The current exclusion text and the entry name.
 * @param input.current Current `.git/info/exclude` text ("" when absent).
 * @returns The next text and whether it changed.
 */
export function addExclusion({
    current,
}: {
    current: string;
}): ExclusionChange {
    if (current.split("\n").includes(ESLINT_EXAMPLE_NAME)) {
        return { changed: false, text: current };
    }
    const separator = current === "" || current.endsWith("\n") ? "" : "\n";
    return {
        changed: true,
        text: `${current}${separator}${ESLINT_EXAMPLE_NAME}\n`,
    };
}

/**
 * Remove the sidecar's line from `.git/info/exclude` text, leaving every other
 * line untouched.
 *
 * @param input The current exclusion text.
 * @param input.current Current `.git/info/exclude` text.
 * @returns The next text and whether it changed.
 */
export function pruneExclusion({
    current,
}: {
    current: string;
}): ExclusionChange {
    const text = current
        .split("\n")
        .filter((line) => line !== ESLINT_EXAMPLE_NAME)
        .join("\n");
    return { changed: text !== current, text };
}
