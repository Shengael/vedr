use std::path::{Path, PathBuf};
use std::process::Command;

pub fn isolated_environment(
    test_name: &str,
    configure: impl FnOnce(&mut Command, &Path),
) -> Option<PathBuf> {
    const TEST_ROOT: &str = "VEDR_INTEGRATION_TEST_ROOT";
    if let Some(path) = std::env::var_os(TEST_ROOT) {
        return Some(path.into());
    }
    let dir = tempfile::tempdir().unwrap();
    let mut command = Command::new(std::env::current_exe().unwrap());
    command
        .args(["--exact", test_name, "--nocapture"])
        .env(TEST_ROOT, dir.path())
        .env("VEDR_ENV", "test")
        .env("VEDR_CONFIG_DIR", dir.path().join("cfg"))
        .env("VEDR_TEST_KEYCHAIN_DIR", dir.path().join("kc"));
    configure(&mut command, dir.path());
    let output = command.output().unwrap();
    assert!(
        output.status.success(),
        "Isolated test {test_name} failed: {}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    None
}
