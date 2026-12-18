// core/node-lockfile.mts — pure npm lockfile freshness comparison.
//
// Paired with node-packages.mts, which owns the file reads; this module owns
// the lockfile shape and comparison so the effect adapter stays wiring.

type NpmPackageIdentity = {
    version: unknown;
    integrity: unknown;
    optional: boolean;
};

/** Parse an npm lockfile's `packages` map, skipping the root package entry. */
function parsePackages(
    packages: unknown,
): Map<string, NpmPackageIdentity> | undefined {
    if (
        packages === null ||
        typeof packages !== "object" ||
        Array.isArray(packages)
    ) {
        return undefined;
    }
    const identities = new Map<string, NpmPackageIdentity>();
    for (const [packagePath, entry] of Object.entries(packages)) {
        if (packagePath === "") {
            continue;
        }
        if (
            entry === null ||
            typeof entry !== "object" ||
            Array.isArray(entry)
        ) {
            return undefined;
        }
        const { version, integrity, optional } = entry as {
            version?: unknown;
            integrity?: unknown;
            optional?: unknown;
        };
        identities.set(packagePath, {
            version,
            integrity,
            optional: optional === true,
        });
    }
    return identities;
}

/** Parse one npm lockfile text; malformed input is undefined. */
function parseLockfile(
    text: string,
): Map<string, NpmPackageIdentity> | undefined {
    try {
        const lock = JSON.parse(text) as { packages?: unknown } | null;
        return parsePackages(lock?.packages);
    } catch {
        return undefined;
    }
}

/** Do installed identities agree with the tracked lockfile? */
function packagesMatch({
    tracked,
    installed,
}: {
    tracked: Map<string, NpmPackageIdentity>;
    installed: Map<string, NpmPackageIdentity>;
}): boolean {
    for (const [packagePath, identity] of installed) {
        const expected = tracked.get(packagePath);
        if (
            expected === undefined ||
            expected.version !== identity.version ||
            expected.integrity !== identity.integrity
        ) {
            return false;
        }
    }
    for (const [packagePath, identity] of tracked) {
        if (!identity.optional && !installed.has(packagePath)) {
            return false;
        }
    }
    return true;
}

/**
 * Compare an npm `package-lock.json` with the installed
 * `node_modules/.package-lock.json` text by package versions and integrities.
 * Every installed package must match its tracked version/integrity, and every
 * non-optional tracked package must be installed; a skipped optional package
 * may be absent. Malformed or non-object lockfile text is not current.
 *
 * @param input The tracked and installed lockfile texts.
 * @param input.tracked Text of the tracked `package-lock.json`.
 * @param input.installed Text of the warm tree's
 * `node_modules/.package-lock.json`.
 * @returns Whether the warm tree's npm packages are current with the lockfile.
 */
export function npmLockfileIsCurrent({
    tracked,
    installed,
}: {
    tracked: string;
    installed: string;
}): boolean {
    const trackedPackages = parseLockfile(tracked);
    const installedPackages = parseLockfile(installed);
    if (trackedPackages === undefined || installedPackages === undefined) {
        return false;
    }
    return packagesMatch({
        tracked: trackedPackages,
        installed: installedPackages,
    });
}
