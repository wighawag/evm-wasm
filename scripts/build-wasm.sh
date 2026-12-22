#!/usr/bin/env bash
# Build a shipped artifact: `revm.wasm`, or `evm2.wasm` with `--engine evm2`.
#
#   scripts/build-wasm.sh                      # revm.wasm, the shipped configuration
#   scripts/build-wasm.sh --engine evm2        # evm2.wasm, the shipped configuration
#   scripts/build-wasm.sh --features X,Y       # a measurement configuration
#   scripts/build-wasm.sh --profile minsize    # the size-optimised profile (NOT shipped)
#   scripts/build-wasm.sh --out /tmp/x.wasm    # write somewhere other than the package
#
# THIS IS NOT PART OF `pnpm build`, deliberately. It needs a Rust toolchain, and
# the whole point of this package is that a consumer, a contributor running the
# test suite, and the publish step never need one. The output is committed; see
# docs/adr/0003-commit-the-wasm.md.
#
# Requires:
#   rustup toolchain install 1.91.1
#   rustup target add wasm32-unknown-unknown --toolchain 1.91.1
#   (and 1.100.1 instead of 1.91.1 for --engine evm2, see docs/adr/0008)
#   wasm-opt (binaryen) 131 on PATH, or WASM_OPT=/path/to/wasm-opt
#
# All three of rustc, wasm-opt and the engine move the output bytes, so all three are
# pinned. The acceptance check for a rebuild is BEHAVIOURAL, not byte-identity:
# run `pnpm test`, which replays the recorded fixtures. Reproducible wasm across
# tool versions is genuinely hard and asserting on bytes would be a test that
# fails for the wrong reason.
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT="$PWD"

# The shipped feature set. `--no-default-features` below means this list is the
# whole configuration, so anything in the crates' `default` belongs here too.
FEATURES="precompiles-all,relaxed-validation"
PROFILE="release"
ENGINE="revm"
OUT=""
KEEP_UNOPT=""

while [ $# -gt 0 ]; do
	case "$1" in
	--engine)
		ENGINE="$2"
		shift 2
		;;
	--features)
		FEATURES="$2"
		FEATURES_GIVEN=1
		shift 2
		;;
	--profile)
		PROFILE="$2"
		shift 2
		;;
	--out)
		OUT="$2"
		shift 2
		;;
	--keep-unopt)
		KEEP_UNOPT=1
		shift
		;;
	*)
		echo "unknown argument: $1" >&2
		exit 2
		;;
	esac
done

case "$ENGINE" in
revm) OUT="${OUT:-$ROOT/packages/revm-wasm/wasm/revm.wasm}" ;;
evm2)
	OUT="${OUT:-$ROOT/packages/evm2-wasm/wasm/evm2.wasm}"
	if [ -n "${FEATURES_GIVEN:-}" ] || [ "$PROFILE" != release ]; then
		echo "--engine evm2 has one configuration: no --features, no --profile" >&2
		exit 2
	fi
	;;
*)
	echo "unknown engine: $ENGINE" >&2
	exit 2
	;;
esac

case "$PROFILE" in
release) OPT_FLAG="-O3" ;;
minsize) OPT_FLAG="-Oz" ;;
probe) OPT_FLAG="-O3" ;;
*)
	echo "unknown profile: $PROFILE" >&2
	exit 2
	;;
esac

WASM_OPT="${WASM_OPT:-}"
if [ -z "$WASM_OPT" ]; then
	if command -v wasm-opt >/dev/null 2>&1; then
		WASM_OPT="wasm-opt"
	elif [ -x /tmp/wasmtools/node_modules/binaryen/bin/wasm-opt ]; then
		WASM_OPT="/tmp/wasmtools/node_modules/binaryen/bin/wasm-opt"
	else
		echo "wasm-opt not found; set WASM_OPT=/path/to/wasm-opt (binaryen 131)" >&2
		exit 1
	fi
fi

# Binaryen must accept everything the pinned rustc emits for this target.
OPT_FEATURES=(
	--enable-bulk-memory
	--enable-bulk-memory-opt
	--enable-nontrapping-float-to-int
	--enable-sign-ext
	--enable-mutable-globals
	--enable-multivalue
	--enable-reference-types
	--enable-extended-const
)

# cargo runs inside each workspace's directory, which is what makes rustup pick
# up that workspace's own rust-toolchain.toml.
if [ "$ENGINE" = evm2 ]; then
	echo "building: engine=evm2 wasm-opt=$OPT_FLAG"
	(cd crates-evm2 && cargo build --locked --release --target wasm32-unknown-unknown)
	RAW="$ROOT/crates-evm2/target/wasm32-unknown-unknown/release/evm2_wasm.wasm"
else
	echo "building: profile=$PROFILE features=$FEATURES wasm-opt=$OPT_FLAG"
	(cd crates && cargo build \
		--profile "$PROFILE" \
		--target wasm32-unknown-unknown \
		-p revm-wasm-abi \
		--no-default-features \
		--features "$FEATURES")
	RAW="$ROOT/crates/target/wasm32-unknown-unknown/$PROFILE/revm_wasm.wasm"
fi
mkdir -p "$(dirname "$OUT")"
UNOPT="${OUT%.wasm}.unopt.wasm"
cp "$RAW" "$UNOPT"
"$WASM_OPT" "$OPT_FLAG" "${OPT_FEATURES[@]}" "$UNOPT" -o "$OUT"

# `gzip -9 -c <file>` is the exact invocation every size figure in this repo and
# in the spike reports uses. Two traps that are each big enough to fake a 1%
# delta: Node's own zlib at level 9 lands ~0.6% higher than GNU gzip on these
# artifacts, and `gzip -c <file>` stores the filename in the header while
# `gzip -c < file` does not. One implementation, one invocation.
GZ=$(gzip -9 -c "$OUT" | wc -c)

printf '%-14s %12s %12s %12s\n' ARTIFACT RAW OPT GZIP
printf '%-14s %12s %12s %12s\n' \
	"$(basename "$OUT")" \
	"$(stat -c%s "$UNOPT")" \
	"$(stat -c%s "$OUT")" \
	"$GZ"

[ -n "$KEEP_UNOPT" ] || rm -f "$UNOPT"
