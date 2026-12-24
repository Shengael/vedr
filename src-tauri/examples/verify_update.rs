// Exercise Tauri's verifier against the signed package in an isolated temporary installation.
use std::{env, fs};
use tauri::test::{mock_builder, mock_context, noop_assets};
use tauri_plugin_updater::UpdaterExt;

fn main() {
    let path = env::args().nth(1).expect("package path");
    let version = env::args().nth(2).expect("version");
    let key = env::var("VEDR_UPDATER_PUBLIC_KEY").expect("public key");
    let mut context = mock_context(noop_assets());
    context.config_mut().plugins.0.insert(
        "updater".into(),
        serde_json::json!({"pubkey": key, "requireSignedVersion": true}),
    );
    let app = mock_builder()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)
        .unwrap();
    let temp = tempfile::tempdir().unwrap();
    #[cfg(target_os = "macos")]
    let executable = temp.path().join("Vedr.app/Contents/MacOS/vedr");
    #[cfg(not(target_os = "macos"))]
    let executable = temp.path().join("Vedr.AppImage");
    fs::create_dir_all(executable.parent().unwrap()).unwrap();
    fs::write(&executable, b"previous").unwrap();
    let updater = app
        .updater_builder()
        .executable_path(&executable)
        .endpoints(vec!["https://example.invalid/".parse().unwrap()])
        .unwrap()
        .version_comparator(|_, _| true)
        .build()
        .unwrap();
    let mut manifest = serde_json::json!({
        "version": version,
        "url": "https://example.invalid/vedr",
        "signature": fs::read_to_string(format!("{path}.sig")).unwrap().trim()
    });
    let update = updater.restore_update(manifest.clone()).unwrap().unwrap();
    let mut bytes = fs::read(&path).unwrap();
    update.verify(&bytes).unwrap();
    manifest["version"] = serde_json::json!("0.0.0-wrong");
    let other = updater.restore_update(manifest).unwrap().unwrap();
    assert!(other.verify(&bytes).is_err());
    bytes[0] ^= 1;
    assert!(update.verify(&bytes).is_err());
    // Windows launches the installer and exits, so only verify its signature here.
    #[cfg(unix)]
    if !path.ends_with(".exe") {
        assert!(update.install(&bytes).is_err());
        assert_eq!(fs::read(&executable).unwrap(), b"previous");
        bytes[0] ^= 1;
        update.install(&bytes).unwrap();
        #[cfg(target_os = "macos")]
        assert!(fs::metadata(&executable).unwrap().len() > 8);
        #[cfg(target_os = "linux")]
        assert_eq!(fs::read(&executable).unwrap(), bytes);
    }
}
