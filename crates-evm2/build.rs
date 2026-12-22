//! Bakes evm2's version and exact git revision into the artifact, like
//! `crates/wasm/build.rs` does for revm.
//!
//! The version is read out of `Cargo.lock`. evm2 comes from crates.io, whose lock
//! entry has a checksum and no git revision, so the revision is recorded here,
//! next to the version it belongs to, and a bump of one without the other fails
//! the build instead of shipping an artifact that misreports itself.

/// (version, revision). The revision is `git.sha1` in the published crate's own
/// `.cargo_vcs_info.json`.
const EVM2: (&str, &str) = ("1.0.0", "6ebb43443d0c93853dd94d1b9cfd6a5ee6a97e69");

fn main() {
    let lock = concat!(env!("CARGO_MANIFEST_DIR"), "/Cargo.lock");
    println!("cargo:rerun-if-changed={lock}");
    println!("cargo:rerun-if-changed=build.rs");

    let text = std::fs::read_to_string(lock).expect("Cargo.lock is committed");
    let locked = text
        .split("[[package]]")
        .find(|block| block.lines().any(|l| l.trim() == "name = \"evm2\""))
        .and_then(|block| block.lines().find_map(|l| l.trim().strip_prefix("version = ")))
        .map(|v| v.trim_matches('"'))
        .expect("evm2 is in Cargo.lock");
    assert_eq!(
        locked, EVM2.0,
        "evm2 was bumped: update EVM2 in build.rs, revision included"
    );

    println!("cargo:rustc-env=EVM2_WASM_EVM2_VERSION={}", EVM2.0);
    println!("cargo:rustc-env=EVM2_WASM_EVM2_REV={}", EVM2.1);
}
