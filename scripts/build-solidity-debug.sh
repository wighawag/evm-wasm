#!/usr/bin/env bash
# Build packages/solidity-debug-wasm/wasm/solidity_debug.wasm. Not part of `pnpm build`,
# for the reasons in scripts/build-wasm.sh: the artifact is committed.
#
# Requires the toolchain in crates-solidity-debug/rust-toolchain.toml, and wasm-opt
# (binaryen) 131 on PATH, or WASM_OPT=/path/to/wasm-opt.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT="$PWD/packages/solidity-debug-wasm/wasm/solidity_debug.wasm"
WASM_OPT="${WASM_OPT:-wasm-opt}"
command -v "$WASM_OPT" >/dev/null || {
	echo "wasm-opt not found; set WASM_OPT=/path/to/wasm-opt (binaryen 131)" >&2
	exit 1
}
(cd crates-solidity-debug && cargo build --locked --release --target wasm32-unknown-unknown)
mkdir -p "$(dirname "$OUT")"
# For size: a page loads it, and it reads one transaction at a time.
"$WASM_OPT" -Oz \
	--enable-bulk-memory --enable-bulk-memory-opt --enable-nontrapping-float-to-int \
	--enable-sign-ext --enable-mutable-globals --enable-multivalue \
	--enable-reference-types --enable-extended-const \
	crates-solidity-debug/target/wasm32-unknown-unknown/release/solidity_debug_wasm.wasm -o "$OUT"
printf 'solidity_debug.wasm  raw %s  gzip %s\n' "$(stat -c%s "$OUT")" "$(gzip -9 -c "$OUT" | wc -c)"
