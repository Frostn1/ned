fn main() {
    tauri_build::build();
    // tauri-build links the app manifest into bins only. Test binaries then load the old
    // common controls, and the tray code fails at startup with STATUS_ENTRYPOINT_NOT_FOUND.
    // GNU ld tolerates the bins getting the resource twice; MSVC's cvtres rejects it (LNK1123).
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("gnu")
    {
        let out = std::path::PathBuf::from(std::env::var("OUT_DIR").unwrap());
        println!("cargo:rustc-link-arg={}", out.join("libresource.a").display());
    }
}
