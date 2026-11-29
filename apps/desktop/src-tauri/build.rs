fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/mac_resources.m");
        cc::Build::new()
            .file("src/mac_resources.m")
            .flag("-fobjc-arc")
            .compile("gyro_mac_resources");
        println!("cargo:rustc-link-lib=framework=Foundation");
    }
    // The permissions/ manifest enrolls application commands in Tauri's ACL.
    // Main and menu-bar webviews receive separate grants in capabilities/.
    tauri_build::build();
}
