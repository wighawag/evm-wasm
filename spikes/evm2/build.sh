#!/usr/bin/env bash
# SPIKE build: cargo (toolchain from ./rust-toolchain.toml) then wasm-opt -O3
# with the same feature flags as scripts/build-wasm.sh, so the artifact is
# processed like the shipped revm one. Output: ./out/evm2.wasm
set -euo pipefail
cd "$(dirname "$0")"
WASM_OPT="${WASM_OPT:-$(command -v wasm-opt || echo /tmp/wasmtools/node_modules/binaryen/bin/wasm-opt)}"
cargo build --release --target wasm32-unknown-unknown
mkdir -p out
"$WASM_OPT" -O3 \
	--enable-bulk-memory --enable-bulk-memory-opt --enable-nontrapping-float-to-int \
	--enable-sign-ext --enable-mutable-globals --enable-multivalue \
	--enable-reference-types --enable-extended-const \
	target/wasm32-unknown-unknown/release/revm_wasm.wasm -o out/evm2.wasm
ls -l out/evm2.wasm
