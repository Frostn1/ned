fn main() {
    tauri_build::build();
    // tauri-build links the app manifest into bins only. Test binaries then load the old
    // common controls, and the tray code fails at startup with STATUS_ENTRYPOINT_NOT_FOUND.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        let out = std::path::PathBuf::from(std::env::var("OUT_DIR").unwrap());
        for name in ["libresource.a", "resource.lib"] {
            if out.join(name).exists() {
                println!("cargo:rustc-link-arg={}", out.join(name).display());
            }
        }
    }
}
