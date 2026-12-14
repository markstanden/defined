// lib/capture.mts — bounded per-stream capture for the async process runner.
//
// Pure Buffer logic, kept apart from lib/proc.mts so the spawn adapter holds
// only wiring: until the cap is reached a stream is retained whole; past it the
// head (60% of the cap) and the most recent tail are kept, joined by an
// explicit truncation marker, so both the opening context and the closing
// failure summary survive.

/** Inserted where captured output was elided, keeping head and tail legible. */
export const TRUNCATION_MARKER = "\n…[output truncated]…\n";

/** Fraction of the cap kept as the head; the remainder is kept as the tail. */
const HEAD_FRACTION = 0.6;

/** A bounded per-stream accumulator: head + tail, with a truncation flag. */
export interface Capture {
    /** Append one stream chunk, retaining at most the cap. */
    push(chunk: Buffer): void;
    /** True once more than the cap has arrived. */
    readonly truncated: boolean;
    /** The retained text; head + marker + tail when truncated. */
    text(): string;
}

/** Move as much of `chunk` into the head as the head still has room for. */
function takeHead({
    head,
    chunk,
    headLen,
    headLimit,
}: {
    head: Buffer[];
    chunk: Buffer;
    headLen: number;
    headLimit: number;
}): { taken: number; rest: Buffer } {
    if (headLen >= headLimit) {
        return { taken: 0, rest: chunk };
    }
    const take = Math.min(headLimit - headLen, chunk.length);
    head.push(chunk.subarray(0, take));
    return { taken: take, rest: chunk.subarray(take) };
}

/** Append to the tail and drop its oldest bytes until it fits again. */
function appendToTail({
    tail,
    chunk,
    tailLen,
    tailLimit,
}: {
    tail: Buffer[];
    chunk: Buffer;
    tailLen: number;
    tailLimit: number;
}): number {
    if (chunk.length === 0) {
        return tailLen;
    }
    tail.push(chunk);
    let length = tailLen + chunk.length;
    while (length > tailLimit) {
        const overflow = length - tailLimit;
        const first = tail[0]!;
        if (first.length <= overflow) {
            tail.shift();
            length -= first.length;
        } else {
            tail[0] = first.subarray(overflow);
            length -= overflow;
        }
    }
    return length;
}

/** The retained text, with the truncation marker between head and tail. */
function capturedText({
    head,
    tail,
    total,
    capBytes,
}: {
    head: Buffer[];
    tail: Buffer[];
    total: number;
    capBytes: number;
}): string {
    const parts = [...head];
    if (total > capBytes) {
        parts.push(Buffer.from(TRUNCATION_MARKER));
    }
    return Buffer.concat([...parts, ...tail]).toString("utf8");
}

/**
 * Build a bounded capture. Until the cap is reached it retains everything; past
 * it the head up to `HEAD_FRACTION` of the cap and the most recent tail are
 * kept, so both the opening context and the closing failure summary survive.
 *
 * @param capBytes The per-stream cap in bytes; must be at least one.
 * @returns The accumulator, which reports truncation and exposes the text.
 */
export function createCapture(capBytes: number): Capture {
    const headLimit = Math.max(1, Math.floor(capBytes * HEAD_FRACTION));
    const tailLimit = Math.max(1, capBytes - headLimit);
    const head: Buffer[] = [];
    const tail: Buffer[] = [];
    let headLen = 0;
    let tailLen = 0;
    let total = 0;

    const push = (chunk: Buffer): void => {
        total += chunk.length;
        const { taken, rest } = takeHead({
            head,
            chunk,
            headLen,
            headLimit,
        });
        headLen += taken;
        tailLen = appendToTail({ tail, chunk: rest, tailLen, tailLimit });
    };

    return {
        push,
        get truncated() {
            return total > capBytes;
        },
        text() {
            return capturedText({ head, tail, total, capBytes });
        },
    };
}
