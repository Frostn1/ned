fn main() {
    tauri_build::build();
    // tauri-build links the app manifest into bins only. Test binaries then load the old
    // common controls, and the tray code fails at startup with STATUS_ENTRYPOINT_NOT_FOUND.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("gnu") {
        let out = std::path::PathBuf::from(std::env::var("OUT_DIR").unwrap());
        println!(
            "cargo:rustc-link-arg={}",
            out.join("libresource.a").display()
        );
    } else {
        // MSVC rejects the manifest resource twice in the bin (LNK1123), so tests get comctl32
        // resolved on first call instead, which they never make.
        println!("cargo:rustc-link-arg=/DELAYLOAD:comctl32.dll");
        println!("cargo:rustc-link-lib=delayimp");
    }
}
