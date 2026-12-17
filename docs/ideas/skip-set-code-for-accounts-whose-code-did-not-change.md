# Idea: do not send `set_code` for an account whose code the transaction did not change

- Status: idea, not decided, nothing built
- Date: 2026-12-17
- Seen from: webevm (`packages/webevm/src/revm-state-store.ts`), revm-wasm 0.6.0

## What happens today

`commit_account` in `crates/core/src/lib.rs` sends `set_code(code_hash, code)` for every touched account whose `info.code` is set and not empty. revm loads a contract's code into `info.code` when it is called, so that includes every contract a transaction merely CALLED, not only the ones it created or whose code it changed (EIP-7702). The bytes are the ones the host handed over through `code_len` / `code_copy` a moment earlier.

This is correct, and it is within the callback's contract ("Store code under its hash, so a later `code_len` can find it"): under a hash, storing the same bytes again is nothing. So this is an optimisation, not a defect.

## What it costs

- One copy of the callee's whole code out of wasm memory per called contract per committing transaction (up to 24,576 bytes each), plus the host's handling of it.
- A trap for a host that keys code by ADDRESS rather than by hash, where a write is an event. webevm is one: it wrote the code at the address again on every call, and since its code writes are recorded in a per-block undo record, every block carried the whole code of each contract it called (43 KB per block for a 21 KB contract, 2.7 MB over a 64-block window). Fixed on webevm's side in 0.11.2, which now drops the redundant callback; the numbers are in webevm's `docs/spikes/revm-history-records-carry-called-code/measurements.md`.

The copy itself has not been measured in isolation. webevm's earlier measurement (`docs/spikes/measure-what-transactions-on-revm-actually-cost/measurements.md`, section 3) counted one `setCode` among four to seven write callbacks per transaction and found nothing measurable, for small contracts.

## A possible shape

The outcome blob already has this rule, and the machinery for it: `docs/outcome-format.md` (point 2 of "The four things a hand-rolled decoder gets wrong") describes the same trap for the blob's code bytes, and `HostDatabase` records each address's pre-transaction code hash on first load (`original_code_hash`, read with `original_code_hash_of`) so `encode_outcome` emits code only when the final hash differs. The commit path is the one place that does not use it. So the change is probably one condition in `commit_account`: send `set_code` only when `account.info.code_hash != self.original_code_hash_of(&address)`. Not tried.

Things to settle before doing it:

- Whether it is a behaviour change a host could depend on. A host that stores code under its hash cannot tell the difference, and the built-in memory store does exactly that. The README's `StateStore` section would say when the callback arrives.
- That `begin_tx` has run before every committing execute, since a stale `original_code_hash` would now drop a real code write instead of only mis-flagging a blob entry.
- It would make the commit path and the blob agree on what "code changed" means, which `account_is_deleted` already does for deletions.
- Whether the saving is worth an artifact rebuild: measure a transaction calling a 24 KB contract, with and without.

## Related, on webevm's side

webevm's store never hears about a code change to EMPTY, because the callback is skipped for empty code, so clearing an EIP-7702 delegation leaves the old designator in webevm's address-keyed code map. That is webevm's to handle (it can see the account arrive with the empty code hash); it is recorded in webevm's `work/notes/observations/2026-12-17-revm-a-cleared-eip-7702-delegation-leaves-the-designator-in-the-code-map.md`. Worth keeping in mind if this callback's rule is rewritten: "code changed" includes "code removed".
