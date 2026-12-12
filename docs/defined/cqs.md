---
Area: defined
Keywords: defined/cqs-command, defined/cqs-query, defined/cqs-targets, CQS, command query separation, void command, query, write, supported grammar
Summary: Run `defined explain defined/cqs-command` for the rule and its owner; this doc is the preferred way to split a write from a read so the CQS findings cannot arise.
---

# defined/cqs: a command returns nothing, a query writes nothing

> **Rule and owner:** run `defined explain defined/cqs-command`, then
> `defined explain defined/cqs-query` and `defined explain defined/cqs-targets`.
> This doc is the remedy, not the rule text.

## Facts

- `defined/cqs-command` rejects a value-bearing return, including an
  expression-bodied arrow and an async payload.
- `defined/cqs-query` rejects a direct write to a captured binding or a
  parameter property.
- `defined/cqs-targets` rejects a declared symbol that is not a supported,
  implemented top-level declaration.
- The contract is [`standards/node-purity.md`](../../standards/node-purity.md) §
  Writes and CQS.

## The preferred move

Decide which half the function is. A **command** performs the write and returns
nothing; a **query** reads and returns a value and writes nothing. If a caller
needs both, split it: the command writes and returns nothing, and a query reads
the record. The caller already owns the identifier it passed, so the command
never needs to hand one back.

For an atomic operation that must return a receipt, do not drop an externally
required return to satisfy the gate. That is a contract change: either do not
declare the function as a command (the owner agrees its contract is a receipt),
or make the command return void and expose the receipt through a query.

A declared target is a top-level function declaration or a `const`-bound arrow
or function expression. Class methods, generators and `let`/`var` bindings are
outside the supported grammar — extract the behaviour to a top-level function
rather than declaring it in a shape the rule cannot judge.

## Worked example

Illustrative:

```ts
// before: one operation writes and returns — which half is it?
export function saveReceipt(input: Receipt): ReceiptId {
    store.write(input);
    return input.id;
}

// after: the command returns nothing; the identifier is the caller's
export function saveReceipt(input: Receipt): void {
    store.write(input);
}

export function readReceipt(id: ReceiptId): Receipt | undefined {
    return store.read(id);
}
```

## Not the fix

- Treating `return void call()` as a licence to keep a value-bearing return: the
  rule accepts that syntax for forwarding a void helper, not for smuggling a
  result. A statement call plus a bare `return` is the clearer shape.
- `as unknown as void` and similar casts are detector-shaped edits.
- A query that writes through an alias or a mutating method is still a write the
  contract forbids; the rule reads a subset, and review owns the rest.

## Tested

- The supported grammar and the rejected forms are pinned by the purity
  fixtures; a signature-only symbol is reported rather than passed silently.
- This doc's nudges resolve through
  [`runtime/lib/explain-docs.test.mts`](../../runtime/lib/explain-docs.test.mts).
