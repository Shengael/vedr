use crate::workspace::{AppEnv, app_env};
use std::collections::BTreeMap;
use std::fs;
#[cfg(target_os = "macos")]
use std::io::Write;
use std::path::{Path, PathBuf};
#[cfg(target_os = "macos")]
use std::process::{Command, Stdio};
use std::sync::Mutex;

static TEST_WRITE_LOCK: Mutex<()> = Mutex::new(());

fn service_name() -> &'static str {
    match app_env() {
        AppEnv::Prod => "app.vedr.client",
        AppEnv::Dev => "app.vedr.client.dev",
        AppEnv::Test => "app.vedr.client.test",
    }
}

/// Uses the native credential store. On macOS this is the Keychain
/// (using `/usr/bin/security -i` over stdin so secrets never appear in `argv`),
/// with a `0600` isolated file backend in test mode or when `VEDR_TEST_KEYCHAIN_DIR` is set.
pub struct KeychainStore;

impl KeychainStore {
    fn test_file() -> Option<PathBuf> {
        if let Ok(dir) = std::env::var("VEDR_TEST_KEYCHAIN_DIR")
            && !dir.trim().is_empty()
        {
            return Some(PathBuf::from(dir).join("keychain.json"));
        }
        if app_env() == AppEnv::Test {
            return Some(
                std::env::temp_dir().join(format!("vedr-test-kc-{}.json", std::process::id())),
            );
        }
        None
    }

    pub fn set_secret(account: &str, secret: &str) -> Result<(), String> {
        let account = valid_account(account)?;
        if secret.is_empty() || secret.contains('\n') || secret.contains('\r') {
            return Err("Le jeton est vide ou contient des caractères invalides.".into());
        }
        if let Some(file) = Self::test_file() {
            let _write = TEST_WRITE_LOCK.lock().map_err(|error| error.to_string())?;
            let mut map = read_test_map(&file);
            map.insert(account.to_owned(), secret.to_owned());
            crate::persistence::write_json(&file, &map)?;
            return Ok(());
        }
        #[cfg(not(target_os = "macos"))]
        {
            native_entry(account)?
                .set_password(secret)
                .map_err(|e| e.to_string())
        }
        #[cfg(target_os = "macos")]
        {
            // Use interactive mode `-i` over stdin so the secret never appears in process args.
            let mut child = Command::new("/usr/bin/security")
                .arg("-i")
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .spawn()
                .map_err(|e| format!("Impossible de lancer le Trousseau macOS : {e}"))?;
            let escaped_account = shell_quote_security(account);
            let escaped_secret = shell_quote_security(secret);
            let service = service_name();
            if let Some(mut stdin) = child.stdin.take() {
                writeln!(
                    stdin,
                    "add-generic-password -U -s {service} -a {escaped_account} -w {escaped_secret}"
                )
                .map_err(|e| e.to_string())?;
            }
            let output = child.wait_with_output().map_err(|e| e.to_string())?;
            if !output.status.success() {
                let err = String::from_utf8_lossy(&output.stderr).trim().to_owned();
                return Err(format!(
                    "Échec d’enregistrement dans le Trousseau macOS : {err}"
                ));
            }
            Ok(())
        }
    }

    pub fn get_secret(account: &str) -> Result<Option<String>, String> {
        let account = valid_account(account)?;
        if let Some(file) = Self::test_file() {
            let map = read_test_map(&file);
            return Ok(map.get(account).cloned());
        }
        #[cfg(not(target_os = "macos"))]
        {
            match native_entry(account)?.get_password() {
                Ok(value) => Ok(Some(value)),
                Err(keyring::Error::NoEntry) => Ok(None),
                Err(e) => Err(e.to_string()),
            }
        }
        #[cfg(target_os = "macos")]
        {
            let service = service_name();
            let output = Command::new("/usr/bin/security")
                .args(["find-generic-password", "-s", service, "-a", account, "-w"])
                .output()
                .map_err(|e| format!("Impossible de lire le Trousseau macOS : {e}"))?;
            if !output.status.success() {
                return Ok(None);
            }
            let token = String::from_utf8_lossy(&output.stdout).trim().to_owned();
            if token.is_empty() {
                Ok(None)
            } else {
                Ok(Some(token))
            }
        }
    }

    pub fn delete_secret(account: &str) -> Result<(), String> {
        let account = valid_account(account)?;
        if let Some(file) = Self::test_file() {
            let _write = TEST_WRITE_LOCK.lock().map_err(|error| error.to_string())?;
            let mut map = read_test_map(&file);
            map.remove(account);
            crate::persistence::write_json(&file, &map)?;
            return Ok(());
        }
        #[cfg(not(target_os = "macos"))]
        {
            match native_entry(account)?.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                Err(e) => Err(e.to_string()),
            }
        }
        #[cfg(target_os = "macos")]
        {
            let service = service_name();
            let _ = Command::new("/usr/bin/security")
                .args(["delete-generic-password", "-s", service, "-a", account])
                .output();
            Ok(())
        }
    }

    pub fn has_secret(account: &str) -> bool {
        Self::get_secret(account).ok().flatten().is_some()
    }
}

fn valid_account(account: &str) -> Result<&str, String> {
    let trimmed = account.trim();
    if trimmed.is_empty()
        || trimmed.len() > 160
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '-' | '_' | '.' | '@'))
    {
        return Err("Identifiant de compte Trousseau invalide.".into());
    }
    Ok(trimmed)
}

#[cfg(not(target_os = "macos"))]
fn native_entry(account: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(service_name(), account)
        .map_err(|e| format!("Coffre système indisponible : {e}"))
}

#[cfg(target_os = "macos")]
fn shell_quote_security(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('"');
    for ch in value.chars() {
        if matches!(ch, '"' | '\\') {
            out.push('\\');
        }
        out.push(ch);
    }
    out.push('"');
    out
}

fn read_test_map(path: &Path) -> BTreeMap<String, String> {
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}
