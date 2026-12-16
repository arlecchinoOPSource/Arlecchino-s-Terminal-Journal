fn main() {
    let mut attributes = tauri_build::Attributes::new();
    // The tauri::test mock runtime (updater tests) needs Common Controls v6 in the test binaries too,
    // or Windows refuses to load them (STATUS_ENTRYPOINT_NOT_FOUND). Embed Tauri's default manifest,
    // copied unchanged, through the linker so every binary gets it instead of only the app.
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        attributes = attributes
            .windows_attributes(tauri_build::WindowsAttributes::new_without_app_manifest());
        let manifest = std::env::current_dir()
            .expect("build directory")
            .join("windows-app-manifest.xml");
        println!("cargo:rerun-if-changed={}", manifest.display());
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
        println!("cargo:rustc-link-arg=/WX");
    }
    tauri_build::try_build(
        attributes.app_manifest(tauri_build::AppManifest::new().commands(&[
            "journal_list",
            "journal_last",
            "journal_select",
            "journal_save",
            "journal_delete",
            "journal_finish_exit",
            "preferences_get",
            "preferences_set",
            "backup_export",
            "backup_choose",
            "backup_restore",
            "backup_cancel",
            "entry_export",
            "app_version",
            "check_for_update",
            "download_update",
            "install_update",
            "update_outcome",
        ])),
    )
    .expect("could not build application permissions");
}
