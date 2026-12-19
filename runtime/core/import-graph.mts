// core/import-graph.mts — relative-import cycles and ranked-layer direction
// over source text.
//
// Pure: the step hands in each judged file's text, the tracked inventory, and
// the resolution port (`ImportResolution`: the boundary spelling map and host
// extension lookup), and this module parses, resolves and reports. An edge is
// a runtime import to a relative target: static imports, re-exports, a literal
// `import()`, a literal `require()` and a runtime `import x = require()`.
// Type-only imports erase at runtime, so they never close a cycle; a bare
// specifier has no direction to hold.
//
// Resolution reuses the baked boundary rule's spelling map
// (`boundaryTargets`), so `./a.mjs` names `a.mts` and a directory import names
// its index. An extension-less file import does not resolve to a source file:
// house law requires the extension, exactly as the boundary rule states.
//
// One finding per strongly connected component, at the first import inside it
// (file order, then source order), with a shortest cycle in the message.

import ts from "typescript";

/** One judged module's text. */
export interface SourceModule {
    /** Repo-relative path. */
    file: string;
    /** The file's full source text. */
    text: string;
}

/** The repo paths a relative specifier may name. */
export interface BoundaryTargets {
    /** The normalised repo-relative path the specifier names. */
    base: string;
    /** The source spelling it may compile to, or null. */
    source: string | null;
}

/** Resolution inputs injected by the shell so a pure module imports no host/config. */
export interface ImportResolution {
    /** Map a relative specifier in `file` to its candidate repo paths, or null. */
    boundaryTargets(input: {
        file: string;
        specifier: string;
    }): BoundaryTargets | null;
    /** The extension of a repo-relative POSIX path, as `node:path.posix.extname`. */
    extname(path: string): string;
}

/** One import edge, with the line it sits on and its escape notes. */
interface ImportEdge {
    to: string;
    line: number;
    noted: boolean;
    notedLayer: boolean;
}

/** One import cycle, reported at the import that closes it. */
export interface ImportCycle {
    /** The file holding the import that closes the cycle. */
    file: string;
    /** 1-based line of that import. */
    line: number;
    /** The cycle path, first file repeated at the end. */
    path: string[];
    /** True when the closing import carries a `Why use import-cycle here:` note. */
    noted: boolean;
}

/** One rank's resolved files, for the dependency-direction check. */
export interface LayerRanking {
    /** The rank; lower is more foundational. */
    rank: number;
    /** The files that belong to the rank, in git order. */
    files: string[];
}

/** One import chain from a declared pure module to a declared effect adapter. */
export interface PureModuleViolation {
    /** The declared pure module at the head of the chain. */
    file: string;
    /** 1-based line of the chain's first import. */
    line: number;
    /** The declared effect adapter the chain reaches. */
    adapter: string;
    /** The chain, head first and adapter last. */
    path: string[];
}

/** One import that points from a lower rank into a higher rank. */
export interface LayerViolation {
    /** The importing file. */
    file: string;
    /** 1-based line of the import. */
    line: number;
    /** The imported file. */
    to: string;
    /** The importing file's rank. */
    fromRank: number;
    /** The imported file's rank. */
    toRank: number;
    /** True when the import carries a `Why use layer-direction here:` note. */
    noted: boolean;
}

/** The regex the cycle escape note must match in the comment above the import. */
const CYCLE_NOTE = /Why use import-cycle here:/u;

/** The regex the layer escape note must match in the comment above the import. */
const LAYER_NOTE = /Why use layer-direction here:/u;

/** The ScriptKind a source path needs (JSX/TSX change the grammar). */
function scriptKind(file: string): ts.ScriptKind {
    if (file.endsWith(".tsx")) {
        return ts.ScriptKind.TSX;
    }
    if (file.endsWith(".jsx")) {
        return ts.ScriptKind.JSX;
    }
    if (
        file.endsWith(".js") ||
        file.endsWith(".mjs") ||
        file.endsWith(".cjs")
    ) {
        return ts.ScriptKind.JS;
    }
    return ts.ScriptKind.TS;
}

/** A specifier carried by one node: static or dynamic import, require, export. */
interface Candidate {
    specifier: string;
    line: number;
    node: ts.Node;
}

/** True when every named import binding is type-only (so the import is erased). */
function importAllTypeOnly(clause: ts.ImportClause | undefined): boolean {
    const bindings = clause?.namedBindings;
    return (
        bindings !== undefined &&
        ts.isNamedImports(bindings) &&
        bindings.elements.length > 0 &&
        bindings.elements.every((element) => element.isTypeOnly === true)
    );
}

/** True when every named export binding is type-only (so the export is erased). */
function exportAllTypeOnly(declaration: ts.ExportDeclaration): boolean {
    const bindings = declaration.exportClause;
    return (
        bindings !== undefined &&
        ts.isNamedExports(bindings) &&
        bindings.elements.length > 0 &&
        bindings.elements.every((element) => element.isTypeOnly === true)
    );
}

/** The module a static `import` names, or null when it is type-only/absent. */
function importCandidate(
    source: ts.SourceFile,
    node: ts.Node,
): Candidate | null {
    if (
        !ts.isImportDeclaration(node) ||
        !ts.isStringLiteral(node.moduleSpecifier)
    ) {
        return null;
    }
    if (
        node.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword ||
        importAllTypeOnly(node.importClause)
    ) {
        return null;
    }
    return {
        specifier: node.moduleSpecifier.text,
        line: lineOf(source, node),
        node,
    };
}

/** The module a re-export names, or null when it is type-only. */
function exportCandidate(
    source: ts.SourceFile,
    node: ts.Node,
): Candidate | null {
    if (
        !ts.isExportDeclaration(node) ||
        node.isTypeOnly ||
        node.moduleSpecifier === undefined ||
        !ts.isStringLiteral(node.moduleSpecifier) ||
        exportAllTypeOnly(node)
    ) {
        return null;
    }
    return {
        specifier: node.moduleSpecifier.text,
        line: lineOf(source, node),
        node,
    };
}

/** The module a literal `import()` or ambient `require()` names, or null. */
function callCandidate(source: ts.SourceFile, node: ts.Node): Candidate | null {
    if (!ts.isCallExpression(node) || node.arguments.length !== 1) {
        return null;
    }
    const argument = node.arguments[0];
    if (argument === undefined || !ts.isStringLiteral(argument)) {
        return null;
    }
    const dynamic = node.expression.kind === ts.SyntaxKind.ImportKeyword;
    const required =
        ts.isIdentifier(node.expression) && node.expression.text === "require";
    return dynamic || required
        ? { specifier: argument.text, line: lineOf(source, node), node }
        : null;
}

/** The module a runtime `import x = require()` names, or null. */
function importEqualsCandidate(
    source: ts.SourceFile,
    node: ts.Node,
): Candidate | null {
    if (
        !ts.isImportEqualsDeclaration(node) ||
        node.isTypeOnly ||
        !ts.isExternalModuleReference(node.moduleReference) ||
        !ts.isStringLiteral(node.moduleReference.expression)
    ) {
        return null;
    }
    return {
        specifier: node.moduleReference.expression.text,
        line: lineOf(source, node),
        node,
    };
}

/** The 1-based line a node starts on. */
function lineOf(source: ts.SourceFile, node: ts.Node): number {
    return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
}

/** The runtime specifiers in one parsed file, in source order. */
function candidatesOf({
    text,
    file,
}: {
    text: string;
    file: string;
}): Candidate[] {
    const source = ts.createSourceFile(
        file,
        text,
        ts.ScriptTarget.Latest,
        true,
        scriptKind(file),
    );
    const found: Candidate[] = [];
    const visit = (node: ts.Node): void => {
        const candidate =
            importCandidate(source, node) ??
            exportCandidate(source, node) ??
            callCandidate(source, node) ??
            importEqualsCandidate(source, node);
        if (candidate !== null) {
            found.push(candidate);
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
}

/** True when the `note` escape sits above `node`. */
function notedAbove({
    text,
    node,
    note,
}: {
    text: string;
    node: ts.Node;
    note: RegExp;
}): boolean {
    const ranges = ts.getLeadingCommentRanges(text, node.getFullStart()) ?? [];
    return ranges.some((range) => note.test(text.slice(range.pos, range.end)));
}

/** The judged target a relative specifier names, or null. */
function resolveTarget({
    file,
    specifier,
    inventory,
    resolution,
}: {
    file: string;
    specifier: string;
    inventory: ReadonlySet<string>;
    resolution: ImportResolution;
}): string | null {
    const targets = resolution.boundaryTargets({ file, specifier });
    if (targets === null) {
        return null;
    }
    const candidates: string[] =
        targets.source === null
            ? [targets.base]
            : [targets.source, targets.base];
    if (resolution.extname(targets.base) === "") {
        for (const candidate of inventory) {
            if (candidate.startsWith(`${targets.base}/index.`)) {
                candidates.push(candidate);
            }
        }
    }
    return candidates.find((candidate) => inventory.has(candidate)) ?? null;
}

/** Rebuild the path from `start` to `goal` out of the BFS predecessor map. */
function tracePath({
    start,
    goal,
    previous,
}: {
    start: string;
    goal: string;
    previous: ReadonlyMap<string, string>;
}): string[] {
    const path = [goal];
    let step = previous.get(goal);
    while (step !== undefined && step !== start) {
        path.unshift(step);
        step = previous.get(step);
    }
    path.unshift(start);
    return path;
}

/** The shortest forward path from `start` to `goal` inside `allowed`. */
function shortestPath({
    start,
    goal,
    edges,
    allowed,
}: {
    start: string;
    goal: string;
    edges: ReadonlyMap<string, readonly ImportEdge[]>;
    allowed: ReadonlySet<string>;
}): string[] {
    const previous = new Map<string, string>();
    const queue = [start];
    // The caller only asks within a strongly connected component, so `goal` is
    // reachable from `start` inside `allowed` and the search always returns.
    while (true) {
        const at = queue.shift()!;
        for (const edge of edges.get(at)!) {
            if (!allowed.has(edge.to) || previous.has(edge.to)) {
                continue;
            }
            previous.set(edge.to, at);
            if (edge.to === goal) {
                return tracePath({ start, goal, previous });
            }
            queue.push(edge.to);
        }
    }
}

/** Pop the component whose root is `node` off Tarjan's stack. */
function popComponent({
    node,
    stack,
    onStack,
}: {
    node: string;
    stack: string[];
    onStack: Set<string>;
}): string[] {
    const component: string[] = [];
    let popped: string;
    do {
        popped = stack.pop()!;
        onStack.delete(popped);
        component.push(popped);
    } while (popped !== node);
    return component;
}

/** Tarjan's mutable traversal state. */
interface TarjanState {
    readonly indices: Map<string, number>;
    readonly low: Map<string, number>;
    readonly onStack: Set<string>;
    readonly stack: string[];
    readonly found: string[][];
    readonly edges: ReadonlyMap<string, readonly ImportEdge[]>;
}

/** Lower a node's low-link from one of its edges (Tarjan's step). */
function lowerFrom({
    state,
    node,
    to,
}: {
    state: TarjanState;
    node: string;
    to: string;
}): void {
    if (!state.indices.has(to)) {
        strongConnect({ state, node: to });
        state.low.set(node, Math.min(state.low.get(node)!, state.low.get(to)!));
        return;
    }
    if (state.onStack.has(to)) {
        state.low.set(
            node,
            Math.min(state.low.get(node)!, state.indices.get(to)!),
        );
    }
}

/** Visit one node and emit its component when it is a root. */
function strongConnect({
    state,
    node,
}: {
    state: TarjanState;
    node: string;
}): void {
    // Every strong-connect visit assigns one fresh index; `indices.size` is
    // that next index, so the traversal needs no mutable counter.
    const index = state.indices.size;
    state.indices.set(node, index);
    state.low.set(node, index);
    state.stack.push(node);
    state.onStack.add(node);
    for (const edge of state.edges.get(node)!) {
        lowerFrom({ state, node, to: edge.to });
    }
    if (state.low.get(node) === state.indices.get(node)) {
        state.found.push(
            popComponent({
                node,
                stack: state.stack,
                onStack: state.onStack,
            }),
        );
    }
}

/** Tarjan's SCCs over the judged graph. */
function components({
    nodes,
    edges,
}: {
    nodes: readonly string[];
    edges: ReadonlyMap<string, readonly ImportEdge[]>;
}): string[][] {
    const state: TarjanState = {
        indices: new Map(),
        low: new Map(),
        onStack: new Set(),
        stack: [],
        found: [],
        edges,
    };
    for (const node of nodes) {
        if (!state.indices.has(node)) {
            strongConnect({ state, node });
        }
    }
    return state.found;
}

/** One adapter a search from a pure module reaches, with the path taken. */
interface AdapterChain {
    adapter: string;
    line: number;
    path: string[];
}

/** A node awaiting its edges, with the line of the chain's first import. */
interface SearchNode {
    file: string;
    line: number;
}

/** The mutable breadth-first search from one pure module. */
interface ChainSearch {
    /** The head of every chain. */
    readonly start: string;
    /** File → the file that first reached it, for path rebuilding. */
    readonly previous: Map<string, string>;
    /** Files already reached, so a cycle is walked once. */
    readonly seen: Set<string>;
    /** Files whose edges are still to be read. */
    readonly queue: SearchNode[];
    /** The chains found so far, nearest first. */
    readonly chains: AdapterChain[];
}

/**
 * Record one discovered edge: end a chain at an adapter, or queue it.
 *
 * Reaching an adapter stops there, so every path names the first declared
 * adapter it meets. The first import's line is carried down the search; a
 * direct edge takes its own.
 */
function followEdge({
    search,
    at,
    edge,
    adapters,
}: {
    search: ChainSearch;
    at: SearchNode;
    edge: ImportEdge;
    adapters: ReadonlySet<string>;
}): void {
    if (search.seen.has(edge.to)) {
        return;
    }
    search.seen.add(edge.to);
    search.previous.set(edge.to, at.file);
    const line = at.file === search.start ? edge.line : at.line;
    if (!adapters.has(edge.to)) {
        search.queue.push({ file: edge.to, line });
        return;
    }
    search.chains.push({
        adapter: edge.to,
        line,
        path: tracePath({
            start: search.start,
            goal: edge.to,
            previous: search.previous,
        }),
    });
}

/**
 * The nearest chains from `start` to any of `adapters`, nearest first.
 *
 * A breadth-first search over the judged edges, so each chain is a shortest
 * one. `previous` rebuilds the path and `seen` keeps a cycle from being walked
 * twice.
 */
function adapterChains({
    start,
    adapters,
    edges,
}: {
    start: string;
    adapters: ReadonlySet<string>;
    edges: ReadonlyMap<string, readonly ImportEdge[]>;
}): AdapterChain[] {
    const search: ChainSearch = {
        start,
        previous: new Map(),
        seen: new Set([start]),
        queue: [{ file: start, line: 0 }],
        chains: [],
    };
    while (search.queue.length > 0) {
        const at = search.queue.shift()!;
        for (const edge of edges.get(at.file)!) {
            followEdge({ search, at, edge, adapters });
        }
    }
    return search.chains;
}

/** The first import inside `component`, in judged-file then source order. */
function closingEdge({
    component,
    files,
    edges,
}: {
    component: ReadonlySet<string>;
    files: readonly SourceModule[];
    edges: ReadonlyMap<string, readonly ImportEdge[]>;
}): { file: string; edge: ImportEdge } | null {
    for (const module of files) {
        if (!component.has(module.file)) {
            continue;
        }
        const edge = edges
            .get(module.file)!
            .find((candidate) => component.has(candidate.to));
        if (edge !== undefined) {
            return { file: module.file, edge };
        }
    }
    return null;
}

/** The display path of the cycle a closing edge closes. */
function cyclePath({
    file,
    edge,
    component,
    edges,
}: {
    file: string;
    edge: ImportEdge;
    component: ReadonlySet<string>;
    edges: ReadonlyMap<string, readonly ImportEdge[]>;
}): string[] {
    if (edge.to === file) {
        return [file, file];
    }
    const tail = shortestPath({
        start: edge.to,
        goal: file,
        edges,
        allowed: component,
    });
    return [file, ...tail];
}

/** The edges of one judged module, in source order. */
function edgesOf({
    module,
    judged,
    tracked,
    resolution,
}: {
    module: SourceModule;
    judged: ReadonlySet<string>;
    tracked: ReadonlySet<string>;
    resolution: ImportResolution;
}): ImportEdge[] {
    const edges: ImportEdge[] = [];
    for (const candidate of candidatesOf(module)) {
        const target = resolveTarget({
            file: module.file,
            specifier: candidate.specifier,
            inventory: tracked,
            resolution,
        });
        if (target === null || !judged.has(target)) {
            continue;
        }
        edges.push({
            to: target,
            line: candidate.line,
            noted: notedAbove({
                text: module.text,
                node: candidate.node,
                note: CYCLE_NOTE,
            }),
            notedLayer: notedAbove({
                text: module.text,
                node: candidate.node,
                note: LAYER_NOTE,
            }),
        });
    }
    return edges;
}

/**
 * Report one cycle per strongly connected component of the judged graph.
 *
 * @param input The judged modules, the tracked inventory and the resolution port.
 * @param input.files The judged modules, in git order.
 * @param input.inventory Every tracked supported path, for resolution.
 * @param input.resolution The injected boundary spelling map and extension lookup.
 * @returns One cycle per component, in judged-file order.
 */
export function findImportCycles({
    files,
    inventory,
    resolution,
}: {
    files: readonly SourceModule[];
    inventory: readonly string[];
    resolution: ImportResolution;
}): ImportCycle[] {
    const judged = new Set(files.map((file) => file.file));
    const tracked = new Set(inventory);
    const edges = new Map(
        files.map((module) => [
            module.file,
            edgesOf({ module, judged, tracked, resolution }),
        ]),
    );
    const order = new Map(files.map((file, index) => [file.file, index]));
    const cycles = components({
        nodes: files.map((file) => file.file),
        edges,
    }).flatMap((component) => {
        const members = new Set(component);
        const closing = closingEdge({ component: members, files, edges });
        if (closing === null) {
            return [];
        }
        return [
            {
                file: closing.file,
                line: closing.edge.line,
                path: cyclePath({
                    file: closing.file,
                    edge: closing.edge,
                    component: members,
                    edges,
                }),
                noted: closing.edge.noted,
            },
        ];
    });
    // Each component reports one cycle, so file order alone orders cycles.
    return cycles.sort(
        (left, right) => order.get(left.file)! - order.get(right.file)!,
    );
}

/**
 * Report every runtime import that points from a lower layer into a higher one.
 *
 * Only ranked files are judged: an unranked file has no rank to compare, and an
 * import to a file outside the judged set is not an edge. A
 * `Why use layer-direction here:` note above the import silences the finding;
 * the step still counts it.
 *
 * @param input The judged modules, the tracked inventory and the resolution port.
 * @param input.files The judged modules, in git order.
 * @param input.inventory Every tracked supported path, for resolution.
 * @param input.layers Each rank's resolved files.
 * @param input.resolution The injected boundary spelling map and extension lookup.
 * @returns One violation per offending import, in judged-file then source order.
 */
export function findLayerViolations({
    files,
    inventory,
    layers,
    resolution,
}: {
    files: readonly SourceModule[];
    inventory: readonly string[];
    layers: readonly LayerRanking[];
    resolution: ImportResolution;
}): LayerViolation[] {
    const ranks = new Map<string, number>();
    for (const layer of layers) {
        for (const file of layer.files) {
            ranks.set(file, layer.rank);
        }
    }
    const judged = new Set(files.map((module) => module.file));
    const tracked = new Set(inventory);
    const violations: LayerViolation[] = [];
    for (const module of files) {
        for (const edge of edgesOf({ module, judged, tracked, resolution })) {
            const fromRank = ranks.get(module.file);
            const toRank = ranks.get(edge.to);
            if (
                fromRank === undefined ||
                toRank === undefined ||
                fromRank >= toRank
            ) {
                continue;
            }
            violations.push({
                file: module.file,
                line: edge.line,
                to: edge.to,
                fromRank,
                toRank,
                noted: edge.notedLayer,
            });
        }
    }
    return violations;
}

/**
 * Report every runtime chain from a declared pure module to a declared adapter.
 *
 * A pure module's contract is dependency purity, so a relative helper that
 * reaches a `purity.effects.allow` adapter is the same dependency one edge
 * further out. The chain is followed over judged modules only, like the cycle
 * graph: a helper outside the selection cannot be resolved. Type-only imports
 * are not edges, so they never extend a chain. A declared adapter ends its own
 * chain, so every path names the first one it meets.
 *
 * @param input The judged modules, the inventory, the pure and adapter files, and resolution.
 * @param input.files The judged modules, in git order.
 * @param input.inventory Every tracked supported path, for resolution.
 * @param input.pureModules The resolved `purity.pureModules` files.
 * @param input.adapters The resolved `purity.effects.allow` files.
 * @param input.resolution The injected boundary spelling map and extension lookup.
 * @returns One violation per pure module and reachable adapter, in judged-file
 *   then nearest-adapter order.
 */
export function findPureModuleViolations({
    files,
    inventory,
    pureModules,
    adapters,
    resolution,
}: {
    files: readonly SourceModule[];
    inventory: readonly string[];
    pureModules: readonly string[];
    adapters: readonly string[];
    resolution: ImportResolution;
}): PureModuleViolation[] {
    const judged = new Set(files.map((module) => module.file));
    const tracked = new Set(inventory);
    const edges = new Map(
        files.map((module) => [
            module.file,
            edgesOf({ module, judged, tracked, resolution }),
        ]),
    );
    const pure = new Set(pureModules);
    const adapterSet = new Set(adapters);
    const violations: PureModuleViolation[] = [];
    for (const module of files) {
        if (!pure.has(module.file)) {
            continue;
        }
        for (const chain of adapterChains({
            start: module.file,
            adapters: adapterSet,
            edges,
        })) {
            violations.push({
                file: module.file,
                line: chain.line,
                adapter: chain.adapter,
                path: chain.path,
            });
        }
    }
    return violations;
}
