/** Whether a subscription with `expiresAt` has expired at the injected instant. */
export function isExpired({
    expiresAt,
    now,
}: {
    expiresAt: Date;
    now: Date;
}): boolean {
    return expiresAt.getTime() <= now.getTime();
}
