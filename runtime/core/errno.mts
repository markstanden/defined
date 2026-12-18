// core/errno.mts — the error-code predicate adapters share.
//
// Pure and total: any thrown value may arrive in a catch, so a null or a
// primitive is simply "no matching code" rather than a second throw.

/**
 * True when a thrown value carries the given Node errno code.
 *
 * @param err The caught value; anything other than an object carrying `code`
 *   is false.
 * @param code The errno code to match, such as `"ENOENT"` or `"EEXIST"`.
 * @returns True when `err.code === code`.
 */
export function isErrno(err: unknown, code: string): boolean {
    return (err as { code?: string } | null)?.code === code;
}
