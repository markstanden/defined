// Tests for the Containerfile's download hardening: every upstream release
// asset is fetched to a file, verified against its pinned sha256, and only
// then unpacked into PATH. The pins live in tool-versions.env, so these tests
// prove the two files agree and that no unverified download or build-time
// "latest" lookup can slip in.
//
// Scope: the GitHub release downloads (the tool pins). The Microsoft apt
// bootstrap deb is out of scope — it is a rolling asset, and apt verifies the
// packages it enables by signature rather than by hash.
// Run: node --test runtime/containerfile.test.mts

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

const RUNTIME_DIR = import.meta.dirname;

interface Download {
    /** The file the asset is written to (`curl -o <path>`). */
    path: string;
    /** Tool prefix from the URL's `${<PREFIX>_VERSION}` reference. */
    tool: string;
}

async function readContainerfile(): Promise<string> {
    return readFile(join(RUNTIME_DIR, "Containerfile"), "utf8");
}

async function readPins(): Promise<Map<string, string>> {
    const text = await readFile(join(RUNTIME_DIR, "tool-versions.env"), "utf8");
    const pins = new Map<string, string>();
    for (const match of text.matchAll(/^(\w+)="([^"]*)"$/gmu)) {
        pins.set(match[1]!, match[2]!);
    }
    return pins;
}

/** Every GitHub release download in the Containerfile. */
function downloads({ text }: { text: string }): Download[] {
    const found: Download[] = [];
    const pattern =
        /-o\s+(\/tmp\/\S+)\s+"https:\/\/github\.com\/[^"]*\$\{(\w+)_VERSION\}/gu;
    for (const match of text.matchAll(pattern)) {
        found.push({ path: match[1]!, tool: match[2]! });
    }
    return found;
}

test("the Containerfile downloads the expected gate tools", async () => {
    // Arrange
    const text = await readContainerfile();

    // Act
    const found = downloads({ text }).map((entry) => entry.tool);

    // Assert
    assert.deepEqual(found.sort(), [
        "ACTIONLINT",
        "GITLEAKS",
        "OPENTOFU",
        "SHELLCHECK",
        "SHFMT",
        "TFLINT",
        "ZIZMOR",
    ]);
});

const DOTNET_SDKS = [
    {
        major: "11",
        versionPin: "DOTNET_SDK_VERSION",
        revisionPin: "DOTNET_SDK_DEB_REVISION",
        versionPattern: /^11\.0\.\d+$/u,
    },
    {
        major: "10",
        versionPin: "DOTNET_SDK_10_VERSION",
        revisionPin: "DOTNET_SDK_10_DEB_REVISION",
        versionPattern: /^10\.0\.\d+$/u,
    },
] as const;

const DOTNET_SDK_PINS = [
    { major: "11", versionPin: "DOTNET_SDK_VERSION" },
    { major: "10", versionPin: "DOTNET_SDK_10_VERSION" },
    { major: "8", versionPin: "DOTNET_SDK_8_VERSION" },
] as const;

for (const { major, versionPin, versionPattern } of DOTNET_SDKS) {
    test(`the dotnet pin for SDK ${major} carries a version`, async () => {
        // Arrange
        const pins = await readPins();

        // Act & Assert
        assert.match(pins.get(versionPin) ?? "", versionPattern);
    });
}

for (const { major, revisionPin } of DOTNET_SDKS) {
    test(`the dotnet pin for SDK ${major} carries a revision`, async () => {
        // Arrange
        const pins = await readPins();

        // Act & Assert
        assert.match(
            pins.get(revisionPin) ?? "",
            /^\d+$/u,
            `${revisionPin} must be a pinned Debian revision`,
        );
    });
}

for (const { major, versionPin, revisionPin } of DOTNET_SDKS) {
    // Why use identical-body-shape here: pins the apt package clause per SDK; the SDK 8 URL, verification and extraction clauses are separate contracts
    test(`the Containerfile installs .NET SDK ${major} at its exact pin`, async () => {
        // Arrange
        const text = await readContainerfile();

        // Act & Assert — both packages are pinned to the Debian revision
        // too, so a feed rename or dropped build fails the image build.
        assert.ok(
            text.includes(
                `"dotnet-sdk-${major}.0=\${${versionPin}}-\${${revisionPin}}"`,
            ),
            `.NET SDK ${major} is not installed at its exact pin`,
        );
    });
}

test("the dotnet pin for SDK 8 carries a version", async () => {
    // Arrange
    const pins = await readPins();

    // Act & Assert
    assert.match(pins.get("DOTNET_SDK_8_VERSION") ?? "", /^8\.0\.\d+$/u);
});

for (const arch of ["AMD64", "ARM64"] as const) {
    test(`the dotnet SDK 8 tarball pin carries a ${arch} sha256`, async () => {
        // Arrange
        const pins = await readPins();

        // Act & Assert
        assert.match(
            pins.get(`DOTNET_SDK_8_SHA256_${arch}`) ?? "",
            /^[0-9a-f]{64}$/u,
            `DOTNET_SDK_8_SHA256_${arch} must be a pinned sha256`,
        );
    });
}

// Why use identical-body-shape here: pins the tarball URL clause; the apt-pin, verification and extraction clauses are separate contracts
test("the Containerfile downloads the pinned SDK 8 tarball for the host arch", async () => {
    // Arrange
    const text = await readContainerfile();

    // Act & Assert
    assert.ok(
        text.includes(
            "https://builds.dotnet.microsoft.com/dotnet/Sdk/${DOTNET_SDK_8_VERSION}/dotnet-sdk-${DOTNET_SDK_8_VERSION}-linux-${DOTNET_ARCH}.tar.gz",
        ),
        "the SDK 8 tarball URL is not built from the pinned version and host arch",
    );
});

/**
 * The Containerfile's SDK 8 block, from its architecture case to the SDK
 * assertions that close the install — so a string from an earlier arch case
 * cannot satisfy an assertion meant for this one. The markers are asserted, so
 * a renamed or missing marker fails the calling test loudly instead of widening
 * the slice.
 */
async function readSdk8Block(): Promise<string> {
    const text = await readContainerfile();
    const tarball = text.indexOf(
        "dotnet-sdk-${DOTNET_SDK_8_VERSION}-linux-${DOTNET_ARCH}.tar.gz",
    );
    const runStart = text.lastIndexOf("RUN ", tarball);
    const start = text.lastIndexOf('arch="$(uname -m)"', tarball);
    const end = text.indexOf("dotnet --info >/dev/null", tarball);
    assert.ok(
        tarball !== -1 && runStart !== -1 && start > runStart && end > start,
        "the Containerfile SDK 8 block markers are missing or out of order",
    );
    return text.slice(start, end);
}

// Why not use property here: each row is a distinct architecture variable mapping, not a value sweep.
for (const row of [
    {
        label: "x86_64 selects the amd64 pin",
        hostArch: "x86_64",
        archVariable: 'DOTNET_ARCH="x64"',
        selector: 'DOTNET_8_SHA256="${DOTNET_SDK_8_SHA256_AMD64}"',
    },
    {
        label: "aarch64 selects the arm64 pin",
        hostArch: "aarch64",
        archVariable: 'DOTNET_ARCH="arm64"',
        selector: 'DOTNET_8_SHA256="${DOTNET_SDK_8_SHA256_ARM64}"',
    },
]) {
    test(`the Containerfile SDK 8 arch case ${row.label}`, async () => {
        // Act
        const block = await readSdk8Block();

        // Assert
        assert.ok(
            block.includes(`${row.hostArch})`),
            `the SDK 8 arch branch for ${row.hostArch} is missing`,
        );
        assert.ok(
            block.includes(row.archVariable),
            `the SDK 8 download arch for ${row.hostArch} is not ${row.archVariable}`,
        );
        assert.ok(
            block.includes(row.selector),
            `the SDK 8 tarball sha256 is not selected for ${row.hostArch}`,
        );
    });
}

test("the Containerfile rejects an unsupported SDK 8 architecture", async () => {
    // Arrange
    const block = await readSdk8Block();

    // Act & Assert
    assert.ok(
        block.includes('*) echo "Unsupported arch: ${arch}" >&2; exit 1 ;;'),
        "the SDK 8 arch case has no loud unsupported-arch branch",
    );
});

// Why use identical-body-shape here: pins the sha256 verification clause; the apt-pin, URL and extraction clauses are separate contracts
test("the Containerfile verifies the SDK 8 tarball against the selected sha256", async () => {
    // Arrange
    const text = await readContainerfile();

    // Act & Assert
    assert.ok(
        text.includes(
            "printf '%s  %s\\n' \"${DOTNET_8_SHA256}\" /tmp/dotnet-sdk-8.tar.gz | sha256sum -c -",
        ),
        "the SDK 8 tarball is not verified against DOTNET_8_SHA256",
    );
});

test("the Containerfile verifies the SDK 8 tarball before extracting it", async () => {
    // Arrange
    const text = await readContainerfile();

    // Act
    const [download, verify, extract] = [
        "-o /tmp/dotnet-sdk-8.tar.gz",
        "printf '%s  %s\\n' \"${DOTNET_8_SHA256}\" /tmp/dotnet-sdk-8.tar.gz | sha256sum -c -",
        "tar -xzf /tmp/dotnet-sdk-8.tar.gz",
    ].map((needle) => text.indexOf(needle));

    // Assert
    assert.ok(download !== -1, "the SDK 8 tarball download is missing");
    assert.ok(verify !== -1, "the SDK 8 tarball verification is missing");
    assert.ok(extract !== -1, "the SDK 8 tarball extraction is missing");
    assert.ok(
        download! < verify!,
        "the SDK 8 tarball is not downloaded before verifying",
    );
    assert.ok(
        verify! < extract!,
        "the SDK 8 tarball is extracted before it is verified",
    );
});

// Why use identical-body-shape here: pins the muxer-exclusion clause; the apt-pin, URL and verification clauses are separate contracts
test("the Containerfile extracts SDK 8 without replacing the default dotnet muxer", async () => {
    // Arrange
    const text = await readContainerfile();

    // Act & Assert
    assert.ok(
        text.includes(
            'tar -xzf /tmp/dotnet-sdk-8.tar.gz -C /usr/share/dotnet --exclude="./dotnet"',
        ),
        "the SDK 8 tarball is not extracted into /usr/share/dotnet without replacing the muxer",
    );
});

test("the Containerfile asserts the default dotnet version", async () => {
    // Arrange
    const text = await readContainerfile();

    // Act & Assert
    assert.ok(
        text.includes('test "$(dotnet --version)" = "${DOTNET_SDK_VERSION}"'),
        "dotnet --version is not asserted against the current SDK pin",
    );
});

for (const { major, versionPin } of DOTNET_SDK_PINS) {
    test(`the Containerfile asserts .NET SDK ${major} is listed by dotnet`, async () => {
        // Arrange
        const text = await readContainerfile();

        // Act & Assert
        assert.ok(
            text.includes(
                'dotnet --list-sdks | grep -Fq "${' + versionPin + '} ["',
            ),
            `.NET SDK ${major} is not verified via dotnet --list-sdks`,
        );
    });
}

for (const major of ["11", "10", "8"] as const) {
    test(`the Containerfile asserts the .NET ${major} runtime is installed`, async () => {
        // Arrange
        const text = await readContainerfile();

        // Act & Assert
        assert.ok(
            text.includes(
                'dotnet --list-runtimes | grep -Eq "^Microsoft\\.NETCore\\.App ' +
                    major +
                    '\\."',
            ),
            `.NET ${major} runtime is not verified via dotnet --list-runtimes`,
        );
    });
}

// Parameterised per download, so a failure names the tool that skipped its
// check. The Containerfile is parsed once, at load.
const DOWNLOADS = downloads({ text: await readContainerfile() });

for (const download of DOWNLOADS) {
    test(`verifies the ${download.tool} download before unpacking it`, async () => {
        // Act — read the Containerfile once.
        const text = await readContainerfile();

        // Assert — the verify call precedes the unpack, and both architecture
        // aliases select that same pin.
        const verified = text.includes(
            `verify "\${${download.tool}_SHA256}" ${download.path}`,
        );
        const aliased = ["AMD64", "ARM64"].every((arch) =>
            text.includes(
                `${download.tool}_SHA256="\${${download.tool}_SHA256_${arch}}"`,
            ),
        );

        // Assert
        assert.ok(
            verified,
            `${download.path} is not checked against ${download.tool}_SHA256`,
        );
        assert.ok(
            aliased,
            `${download.tool}_SHA256 is not selected for both architectures`,
        );
        // A pipe would put unverified bytes straight into the install path.
        assert.ok(
            !text.includes(`| tar -xz`),
            "downloads must be verified to a file, never piped into tar",
        );
    });
}

// Why use assertion-in-loop here: the loop asserts each tool in the one
// download table and each architecture in the one pin table; the messages name
// the tool and variable.
test("every downloaded tool pins both architectures' sha256", async () => {
    // Arrange
    const pins = await readPins();

    // Act
    const tools = DOWNLOADS.map((entry) => entry.tool);

    // Assert
    for (const tool of tools) {
        assert.match(
            pins.get(`${tool}_VERSION`) ?? "",
            /^\d+\.\d+\.\d+$/u,
            `${tool}_VERSION must be a pinned release, never a moving ref`,
        );
        for (const arch of ["AMD64", "ARM64"]) {
            assert.match(
                pins.get(`${tool}_SHA256_${arch}`) ?? "",
                /^[0-9a-f]{64}$/u,
                `${tool}_SHA256_${arch} must be a pinned sha256`,
            );
        }
    }
});

test("the build resolves no release through the GitHub API", async () => {
    // Arrange
    const text = await readContainerfile();

    // Act
    const apiLookup = /api\.github\.com|releases\/latest/u.test(text);

    // Assert
    assert.ok(!apiLookup, "pin versions in tool-versions.env instead");
});

test("the Containerfile declares the RECENT_CHANGES build arg", async () => {
    // Arrange
    const text = await readContainerfile();

    // Act & Assert
    assert.match(text, /^ARG RECENT_CHANGES_B64=""/mu);
});

test("the Containerfile decodes the build arg into RECENT_CHANGES.txt", async () => {
    // Arrange
    const text = await readContainerfile();

    // Act & Assert
    assert.match(
        text,
        /printf '%s' "\$\{RECENT_CHANGES_B64\}" \| base64 -d > \/opt\/defined\/RECENT_CHANGES\.txt/u,
    );
});

test("the publish workflow collects the last 20 commits", async () => {
    // Arrange
    const workflow = await readFile(
        join(RUNTIME_DIR, "..", ".github", "workflows", "defined--publish.yml"),
        "utf8",
    );

    // Act & Assert
    assert.match(workflow, /git log -n 20 --oneline/u);
});

test("the publish workflow fetches enough history for the 20-commit changelog", async () => {
    // Arrange
    const workflow = await readFile(
        join(RUNTIME_DIR, "..", ".github", "workflows", "defined--publish.yml"),
        "utf8",
    );

    // Act — the publish job, not the release job, fetches enough history.
    const publishJob = workflow.split(/\n {4}release:/u)[0]!;

    // Assert
    assert.match(publishJob, /fetch-depth:\s*(?:0|[2-9]\d|\d{3,})\b/u);
});

test("the Containerfile disables the Node compile cache", async () => {
    // Arrange
    const text = await readContainerfile();

    // Act & Assert — the compile cache is off in every gate and child process.
    assert.match(text, /\bNODE_DISABLE_COMPILE_CACHE=1\b/u);
});

test("the Containerfile disables the dotnet MSBuild server", async () => {
    // Arrange
    const text = await readContainerfile();

    // Act & Assert
    assert.match(text, /\bDOTNET_CLI_USE_MSBUILD_SERVER=0\b/u);
});

test("the Containerfile disables dotnet MSBuild node reuse", async () => {
    // Arrange
    const text = await readContainerfile();

    // Act & Assert
    assert.match(text, /\bMSBUILDDISABLENODEREUSE=1\b/u);
});

test("the publish workflow passes RECENT_CHANGES_B64 to the image build", async () => {
    // Arrange
    const workflow = await readFile(
        join(RUNTIME_DIR, "..", ".github", "workflows", "defined--publish.yml"),
        "utf8",
    );

    // Act & Assert
    assert.match(
        workflow,
        /RECENT_CHANGES_B64=\$\{\{ steps\.changes\.outputs\.recent_changes_b64 \}\}/u,
    );
});

test("the oxfmt pin carries an exact version", async () => {
    // Arrange
    const pins = await readPins();

    // Act & Assert
    assert.match(pins.get("OXFMT_VERSION") ?? "", /^\d+\.\d+\.\d+$/u);
});

test("the Containerfile installs oxfmt at its exact pin", async () => {
    // Arrange
    const text = await readContainerfile();

    // Act & Assert
    assert.ok(
        text.includes('npm install --global "oxfmt@${OXFMT_VERSION}"'),
        "oxfmt is not installed from the OXFMT_VERSION pin",
    );
});

test("the Containerfile asserts the installed oxfmt version", async () => {
    // Arrange
    const text = await readContainerfile();

    // Act & Assert
    assert.ok(
        text.includes(
            'test "$(oxfmt --version)" = "Version: ${OXFMT_VERSION}"',
        ),
        "oxfmt --version is not asserted against the OXFMT_VERSION pin",
    );
});
