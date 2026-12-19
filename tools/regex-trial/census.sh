#!/usr/bin/env bash
# tools/regex-trial/census.sh — print the regex site census for tracked sources.
#
# The census and its output format are tested modules
# (runtime/core/regex-trial/census.mts, report.mts); this script supplies only
# the file list, the two injected effects and the house density rule. Dev
# tooling, not shipped.
#
#   tools/regex-trial/census.sh
#   tools/regex-trial/census.sh --summary
set -euo pipefail

cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/../.."

# One invocation: a batch split would print a second summary fragment and lose
# the flag for its tail, so the whole list goes on one argv (174 paths today).
mapfile -d '' -t files < <(git ls-files -z -- '*.ts' '*.mts' '*.cts' '*.js' '*.mjs' '*.cjs')

node --input-type=module -e '
    import { readFileSync } from "node:fs";
    import {
        DEFAULT_REGEX_DENSITY_MAX,
        regexDensity,
    } from "./standards/regex-density.mjs";
    import { main } from "./runtime/core/regex-trial/report.mts";
    main(process.argv.slice(1), {
        readFile: (path) => readFileSync(path, "utf8"),
        write: (line) => console.log(line),
        density: (pattern) => regexDensity(pattern).total,
        densityMax: DEFAULT_REGEX_DENSITY_MAX,
    });
' -- "$@" "${files[@]}"
