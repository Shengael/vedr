use std::ffi::OsString;
use std::process::Command;

pub(crate) fn editor(name: &str) -> std::path::PathBuf {
    #[cfg(windows)]
    {
        // The Windows PATH entries usually contain a .cmd shim. Use the GUI executable directly.
        let exe = if name == "code" {
            "Code.exe"
        } else {
            "Cursor.exe"
        };
        if let Some(paths) = std::env::var_os("PATH") {
            for dir in std::env::split_paths(&paths).filter(|dir| dir.is_absolute()) {
                if dir.join(format!("{name}.cmd")).is_file()
                    && let Some(parent) = dir.parent()
                    && parent.join(exe).is_file()
                {
                    return parent.join(exe);
                }
            }
        }
    }
    name.into()
}

pub fn git() -> Command {
    #[cfg(unix)]
    let cmd = Command::new("/usr/bin/git");
    #[cfg(windows)]
    let cmd = {
        use std::os::windows::process::CommandExt;
        // Never resolve executables relative to a repository.
        let git = std::env::var_os("PATH")
            .and_then(|path| {
                std::env::split_paths(&path)
                    .filter(|dir| dir.is_absolute())
                    .map(|dir| dir.join("git.exe"))
                    .find(|file| file.is_file())
            })
            .unwrap_or_else(|| r"C:\Program Files\Git\cmd\git.exe".into());
        let mut cmd = Command::new(git);
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        cmd
    };
    cmd
}

pub fn curl() -> Command {
    #[cfg(unix)]
    let mut cmd = Command::new("/usr/bin/curl");
    #[cfg(windows)]
    let mut cmd = {
        use std::os::windows::process::CommandExt;
        let root = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
        let mut cmd = Command::new(std::path::PathBuf::from(root).join(r"System32\curl.exe"));
        cmd.creation_flags(0x08000000);
        cmd
    };
    cmd.arg("--disable");
    cmd
}

pub fn git_path(bytes: &[u8]) -> Result<OsString, String> {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        Ok(std::ffi::OsStr::from_bytes(bytes).to_owned())
    }
    #[cfg(windows)]
    std::str::from_utf8(bytes)
        .map(OsString::from)
        .map_err(|_| "Chemin Git non UTF-8 sous Windows.".into())
}

#[cfg(not(target_os = "macos"))]
pub fn copy_text(text: &str) -> Result<(), String> {
    // On Linux the clipboard owner must remain alive after set_text.
    static OWNER: std::sync::Mutex<Option<arboard::Clipboard>> = std::sync::Mutex::new(None);
    let mut owner = OWNER.lock().map_err(|e| e.to_string())?;
    if owner.is_none() {
        *owner = Some(arboard::Clipboard::new().map_err(|e| e.to_string())?);
    }
    owner
        .as_mut()
        .ok_or("Presse-papiers indisponible.")?
        .set_text(text)
        .map_err(|e| e.to_string())
}

#[cfg(target_os = "macos")]
pub const DEFAULT_SHELL: &str = "/bin/zsh";
#[cfg(target_os = "linux")]
pub const DEFAULT_SHELL: &str = "/bin/bash";
#[cfg(windows)]
pub const DEFAULT_SHELL: &str = "powershell.exe";
