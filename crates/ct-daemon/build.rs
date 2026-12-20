use std::{env, fs, path::PathBuf, process::Command};

fn main() {
    const SOURCE: &str = "native/LocalSpeech.swift";
    println!("cargo:rerun-if-changed={SOURCE}");
    println!("cargo:rerun-if-env-changed=DEVELOPER_DIR");
    let output = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("ct-local-speech");
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        let arch = match env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
            Ok("aarch64") => Some("arm64"),
            Ok("x86_64") => Some("x86_64"),
            _ => None,
        };
        if let Some(arch) = arch {
            let built = Command::new("xcrun")
                .args([
                    "--sdk",
                    "macosx",
                    "swiftc",
                    "-parse-as-library",
                    "-O",
                    "-target",
                ])
                .arg(format!("{arch}-apple-macosx26.0"))
                .args(["-module-cache-path"])
                .arg(output.with_file_name("swift-cache"))
                .arg(SOURCE)
                .arg("-o")
                .arg(&output)
                .output();
            if built.is_ok_and(|r| r.status.success()) {
                return;
            }
            println!("cargo:warning=Building without local speech. An Xcode macOS 26+ SDK with SpeechTranscriber is required.");
        }
    }
    fs::write(output, []).expect("write optional local speech placeholder");
}
