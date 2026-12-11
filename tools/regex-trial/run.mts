// tools/regex-trial/run.mts — print the regex census for named files.
//
// The census itself is pure (runtime/lib/regex-trial/census.mts); this script
// only reads files and formats the records. Paths arrive as arguments so the
// caller owns the file list and this script needs no process spawn:
//
//   git ls-files -z -- '*.ts' '*.mts' '*.cts' '*.js' '*.mjs' '*.cjs' \
//     | xargs -0 node tools/regex-trial/run.mts
//
// Add `--summary` for counts instead of one line per site.

import { readFileSync } from "node:fs";

import { analyseRegexSites } from "../../runtime/lib/regex-trial/census.mts";

const args = process.argv.slice(2);
const summary = args.includes("--summary");
const paths = args.filter((argument) => !argument.startsWith("--"));

/** Whether a path names a test file (the convention the suite uses). */
function isTestPath(path: string): boolean {
    return /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(path);
}

const rows = paths.flatMap((path) => {
    const text = readFileSync(path, "utf8");
    return analyseRegexSites({ path, text });
});

if (summary) {
    const dense = rows.filter((site) => site.density > 6);
    const denseInline = dense.filter((site) => !site.named);
    const named = rows.filter((site) => site.named);
    const interpolated = rows.filter((site) => site.interpolated);
    const shipping = rows.filter((site) => !isTestPath(site.path));
    console.log(`files: ${paths.length}`);
    console.log(`sites: ${rows.length}`);
    console.log(
        `literals: ${rows.filter((site) => site.form === "literal").length}`,
    );
    console.log(
        `constructors: ${rows.filter((site) => site.form === "constructor").length}`,
    );
    console.log(`interpolated: ${interpolated.length}`);
    console.log(`named: ${named.length}`);
    console.log(
        `shipping sites: ${shipping.length} (constructors: ${shipping.filter((site) => site.form === "constructor").length}, interpolated: ${shipping.filter((site) => site.interpolated).length})`,
    );
    console.log(
        `dense over 6: ${dense.length} (inline: ${denseInline.length})`,
    );
    for (const site of dense) {
        console.log(
            `${site.path}:${site.line}\t${site.named ? "named" : "inline"}\t${site.density}\t${site.source}`,
        );
    }
} else {
    for (const site of rows) {
        console.log(
            [
                `${site.path}:${site.line}`,
                site.form,
                site.interpolated ? "interpolated" : "static",
                site.named ? "named" : "inline",
                site.captures,
                site.density,
                site.alternationWidth,
                site.source,
            ].join("\t"),
        );
    }
}
