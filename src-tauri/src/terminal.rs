use serde::{Deserialize, Serialize};
use std::collections::HashMap;
#[cfg(unix)]
use std::fs::File;
use std::io::{self, Read, Write};
#[cfg(unix)]
use std::os::fd::{AsRawFd, FromRawFd};
#[cfg(unix)]
use std::os::unix::process::CommandExt;
use std::path::Path;
#[cfg(unix)]
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;

const MAX_BUFFER_BYTES: usize = 256 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalInfo {
    pub id: u64,
    pub cwd: String,
    pub title: String,
    pub alive: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalPoll {
    pub id: u64,
    pub data: String,
    pub alive: bool,
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum TerminalRequest {
    Spawn {
        cwd: String,
        cols: Option<u16>,
        rows: Option<u16>,
    },
    Write {
        id: u64,
        data: String,
    },
    Resize {
        id: u64,
        cols: u16,
        rows: u16,
    },
    Poll {
        id: u64,
    },
    Close {
        id: u64,
    },
    List,
}

struct PtySession {
    id: u64,
    cwd: String,
    title: String,
    #[cfg(windows)]
    master: Mutex<Box<dyn portable_pty::MasterPty + Send>>,
    #[cfg(windows)]
    writer: Mutex<Box<dyn Write + Send>>,
    #[cfg(windows)]
    child: Mutex<Box<dyn portable_pty::Child + Send + Sync>>,
    #[cfg(unix)]
    master: File,
    #[cfg(unix)]
    write_lock: Mutex<()>,
    #[cfg(unix)]
    child: Mutex<Child>,
    buffer: Arc<Mutex<Vec<u8>>>,
    alive: Arc<AtomicBool>,
}

impl Drop for PtySession {
    fn drop(&mut self) {
        self.alive.store(false, Ordering::SeqCst);
        if let Ok(mut child) = self.child.lock() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

#[derive(Default)]
pub struct TerminalManager {
    next_id: AtomicU64,
    sessions: Mutex<HashMap<u64, Arc<PtySession>>>,
}

impl TerminalManager {
    pub fn handle(&self, req: TerminalRequest) -> Result<serde_json::Value, String> {
        let value = match req {
            TerminalRequest::Spawn { cwd, cols, rows } => serde_json::to_value(self.spawn(
                Path::new(&cwd),
                cols.unwrap_or(100),
                rows.unwrap_or(24),
            )?),
            TerminalRequest::Write { id, data } => {
                self.write(id, data.as_bytes())?;
                Ok(serde_json::Value::Null)
            }
            TerminalRequest::Resize { id, cols, rows } => {
                self.resize(id, cols, rows)?;
                Ok(serde_json::Value::Null)
            }
            TerminalRequest::Poll { id } => serde_json::to_value(self.poll(id)?),
            TerminalRequest::Close { id } => {
                self.close(id);
                Ok(serde_json::Value::Null)
            }
            TerminalRequest::List => serde_json::to_value(self.list()),
        };
        value.map_err(|e| e.to_string())
    }

    #[cfg(unix)]
    pub fn spawn(&self, cwd: &Path, cols: u16, rows: u16) -> Result<TerminalInfo, String> {
        let shell = std::env::var("SHELL")
            .ok()
            .filter(|s| Path::new(s).is_file())
            .unwrap_or_else(|| crate::platform::DEFAULT_SHELL.into());
        let mut command = Command::new(shell);
        command.arg("-i");
        self.spawn_with_command(cwd, cols, rows, command)
    }

    #[cfg(unix)]
    fn spawn_with_command(
        &self,
        cwd: &Path,
        cols: u16,
        rows: u16,
        mut cmd: Command,
    ) -> Result<TerminalInfo, String> {
        if !cwd.is_dir() {
            return Err(format!(
                "Dossier introuvable pour le terminal : {}",
                cwd.display()
            ));
        }
        let (writer_file, slave) = open_pty(cols, rows)
            .map_err(|err| format!("Impossible de créer un pseudo-terminal : {err}"))?;
        let reader_file = writer_file.try_clone().map_err(|err| err.to_string())?;
        let stdin = slave.try_clone().map_err(|err| err.to_string())?;
        let stdout = slave.try_clone().map_err(|err| err.to_string())?;

        cmd.current_dir(cwd)
            .stdin(Stdio::from(stdin))
            .stdout(Stdio::from(stdout))
            .stderr(Stdio::from(slave))
            .env("TERM", "xterm-256color")
            .env("COLORTERM", "truecolor")
            .env("VEDR_TERMINAL", "1");
        let has_utf8_lang = std::env::var("LANG")
            .map(|v| {
                v.to_ascii_uppercase().contains("UTF-8") || v.to_ascii_uppercase().contains("UTF8")
            })
            .unwrap_or(false);
        if !has_utf8_lang {
            cmd.env("LANG", "en_US.UTF-8");
        }

        attach_controlling_terminal(&mut cmd);
        let child = cmd.spawn().map_err(|err| {
            format!(
                "Impossible de démarrer {} : {err}",
                cmd.get_program().to_string_lossy()
            )
        })?;
        drop(cmd);

        self.register(cwd, reader_file, writer_file, child)
    }

    #[cfg(windows)]
    pub fn spawn(&self, cwd: &Path, cols: u16, rows: u16) -> Result<TerminalInfo, String> {
        use portable_pty::{CommandBuilder, native_pty_system};
        if !cwd.is_dir() {
            return Err("Dossier du terminal introuvable.".into());
        }
        let pair = native_pty_system()
            .openpty(window_size(cols, rows))
            .map_err(|e| e.to_string())?;
        let mut command = CommandBuilder::new(crate::platform::DEFAULT_SHELL);
        command.cwd(cwd);
        command.env("VEDR_TERMINAL", "1");
        let reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
        let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
        let child = pair
            .slave
            .spawn_command(command)
            .map_err(|e| e.to_string())?;
        self.register(cwd, reader, pair.master, writer, child)
    }

    fn register(
        &self,
        cwd: &Path,
        mut reader_file: impl Read + Send + 'static,
        #[cfg(unix)] writer_file: File,
        #[cfg(unix)] child: Child,
        #[cfg(windows)] master: Box<dyn portable_pty::MasterPty + Send>,
        #[cfg(windows)] writer: Box<dyn Write + Send>,
        #[cfg(windows)] child: Box<dyn portable_pty::Child + Send + Sync>,
    ) -> Result<TerminalInfo, String> {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst) + 1;
        let buffer = Arc::new(Mutex::new(Vec::<u8>::new()));
        let alive = Arc::new(AtomicBool::new(true));
        let title = cwd
            .file_name()
            .unwrap_or(cwd.as_os_str())
            .to_string_lossy()
            .into_owned();
        let cwd_str = cwd.to_string_lossy().into_owned();

        let buf_bg = Arc::clone(&buffer);
        let alive_bg = Arc::clone(&alive);
        let session = Arc::new(PtySession {
            id,
            cwd: cwd_str.clone(),
            title: title.clone(),
            #[cfg(windows)]
            master: Mutex::new(master),
            #[cfg(windows)]
            writer: Mutex::new(writer),
            #[cfg(unix)]
            master: writer_file,
            #[cfg(unix)]
            write_lock: Mutex::new(()),
            child: Mutex::new(child),
            buffer,
            alive,
        });
        thread::Builder::new()
            .spawn(move || {
                let mut chunk = [0u8; 4096];
                loop {
                    match reader_file.read(&mut chunk) {
                        Ok(0) => break,
                        Ok(n) => {
                            if let Ok(mut guard) = buf_bg.lock() {
                                guard.extend_from_slice(&chunk[..n]);
                                if guard.len() > MAX_BUFFER_BYTES {
                                    let excess = guard.len() - MAX_BUFFER_BYTES;
                                    guard.drain(..excess);
                                }
                            }
                        }
                        Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
                        Err(_) => break,
                    }
                }
                alive_bg.store(false, Ordering::SeqCst);
            })
            .map_err(|err| err.to_string())?;

        self.sessions
            .lock()
            .map_err(|err| err.to_string())?
            .insert(id, session);
        Ok(TerminalInfo {
            id,
            cwd: cwd_str,
            title,
            alive: true,
        })
    }

    pub fn write(&self, id: u64, bytes: &[u8]) -> Result<(), String> {
        let session = self.get(id)?;
        #[cfg(windows)]
        let mut writer = session.writer.lock().map_err(|e| e.to_string())?;
        #[cfg(unix)]
        let _write = session.write_lock.lock().map_err(|err| err.to_string())?;
        #[cfg(unix)]
        let mut writer = &session.master;
        writer.write_all(bytes).map_err(|e| e.to_string())?;
        writer.flush().map_err(|e| e.to_string())
    }

    pub fn resize(&self, id: u64, cols: u16, rows: u16) -> Result<(), String> {
        let session = self.get(id)?;
        #[cfg(windows)]
        return session
            .master
            .lock()
            .map_err(|e| e.to_string())?
            .resize(window_size(cols, rows))
            .map_err(|e| e.to_string());
        #[cfg(unix)]
        resize_pty(&session.master, cols, rows).map_err(|err| err.to_string())
    }

    pub fn poll(&self, id: u64) -> Result<TerminalPoll, String> {
        let session = self.get(id)?;
        let alive = session.alive.load(Ordering::SeqCst);
        let data = {
            let mut guard = session.buffer.lock().map_err(|e| e.to_string())?;
            drain_utf8_bytes(&mut guard, !alive)
        };
        Ok(TerminalPoll { id, data, alive })
    }

    pub fn close(&self, id: u64) {
        if let Ok(mut map) = self.sessions.lock() {
            map.remove(&id);
        }
    }

    pub fn list(&self) -> Vec<TerminalInfo> {
        self.sessions
            .lock()
            .map(|map| {
                map.values()
                    .map(|s| TerminalInfo {
                        id: s.id,
                        cwd: s.cwd.clone(),
                        title: s.title.clone(),
                        alive: s.alive.load(Ordering::SeqCst),
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    fn get(&self, id: u64) -> Result<Arc<PtySession>, String> {
        self.sessions
            .lock()
            .map_err(|e| e.to_string())?
            .get(&id)
            .cloned()
            .ok_or_else(|| "Session de terminal introuvable.".into())
    }
}

#[cfg(windows)]
fn window_size(cols: u16, rows: u16) -> portable_pty::PtySize {
    portable_pty::PtySize {
        rows: rows.max(4),
        cols: cols.max(20),
        pixel_width: 0,
        pixel_height: 0,
    }
}

#[cfg(unix)]
fn window_size(cols: u16, rows: u16) -> libc::winsize {
    libc::winsize {
        ws_row: rows.max(4),
        ws_col: cols.max(20),
        ws_xpixel: 0,
        ws_ypixel: 0,
    }
}

#[cfg(unix)]
#[allow(unsafe_code)]
fn open_pty(cols: u16, rows: u16) -> io::Result<(File, File)> {
    let mut master = -1;
    let mut slave = -1;
    let mut size = window_size(cols, rows);
    // SAFETY: openpty receives writable descriptor slots and a valid window size.
    // The optional name and termios pointers are null.
    let result = unsafe {
        libc::openpty(
            &mut master,
            &mut slave,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut size,
        )
    };
    if result == -1 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: successful openpty returns two distinct, owned descriptors.
    let (master, slave) = unsafe { (File::from_raw_fd(master), File::from_raw_fd(slave)) };
    for file in [&master, &slave] {
        // SAFETY: the File owns a live descriptor for the duration of fcntl.
        let result = unsafe { libc::fcntl(file.as_raw_fd(), libc::F_SETFD, libc::FD_CLOEXEC) };
        if result == -1 {
            return Err(io::Error::last_os_error());
        }
    }
    Ok((master, slave))
}

#[cfg(unix)]
#[allow(unsafe_code)]
fn attach_controlling_terminal(command: &mut Command) {
    // SAFETY: this hook runs after Command maps the owned PTY slave onto stdin.
    // It only makes libc calls in the forked child and constructs OS errors from errno.
    unsafe {
        command.pre_exec(|| {
            if libc::setsid() == -1
                || libc::ioctl(libc::STDIN_FILENO, libc::TIOCSCTTY as _, 0) == -1
            {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
}

#[cfg(unix)]
#[allow(unsafe_code)]
fn resize_pty(master: &File, cols: u16, rows: u16) -> io::Result<()> {
    let size = window_size(cols, rows);
    // SAFETY: the borrowed File holds the master descriptor and ioctl reads
    // the initialized window-size structure for the duration of the call.
    let result = unsafe { libc::ioctl(master.as_raw_fd(), libc::TIOCSWINSZ as _, &size) };
    if result == -1 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// Drains valid UTF-8 bytes from `buf`, leaving any trailing incomplete multi-byte
/// UTF-8 sequence (1..3 bytes) buffered until the next poll unless `flush_incomplete`
/// is true (e.g. PTY closed).
pub fn drain_utf8_bytes(buf: &mut Vec<u8>, flush_incomplete: bool) -> String {
    if buf.is_empty() {
        return String::new();
    }
    if flush_incomplete {
        let drained = std::mem::take(buf);
        return String::from_utf8_lossy(&drained).into_owned();
    }
    let mut out = String::new();
    let mut offset = 0;
    while offset < buf.len() {
        match std::str::from_utf8(&buf[offset..]) {
            Ok(valid) => {
                out.push_str(valid);
                offset = buf.len();
            }
            Err(err) => {
                let valid_len = err.valid_up_to();
                if valid_len > 0 {
                    if let Ok(valid) = std::str::from_utf8(&buf[offset..offset + valid_len]) {
                        out.push_str(valid);
                    }
                    offset += valid_len;
                }
                if let Some(error_len) = err.error_len() {
                    out.push('\u{FFFD}');
                    offset += error_len;
                } else {
                    // Incomplete multi-byte sequence at the tail: keep it for next poll.
                    break;
                }
            }
        }
    }
    if offset > 0 {
        buf.drain(..offset);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    #[test]
    #[cfg(windows)]
    fn terminal_powershell_responds_to_input() {
        let directory = tempfile::tempdir().unwrap();
        let terminal = TerminalManager::default();
        let session = terminal.spawn(directory.path(), 80, 24).unwrap();
        terminal.resize(session.id, 93, 37).unwrap();
        terminal
            .write(session.id, b"Write-Output (1234 * 5678)\r")
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(15);
        let mut output = String::new();
        while Instant::now() < deadline {
            output.push_str(&terminal.poll(session.id).unwrap().data);
            if output.contains("7006652") {
                break;
            }
            thread::sleep(Duration::from_millis(50));
        }
        terminal.close(session.id);
        assert!(output.contains("7006652"), "{output:?}");
    }

    #[test]
    #[cfg(unix)]
    fn terminal_shell_observes_resized_pty() {
        let directory = tempfile::tempdir().unwrap();
        let terminal = TerminalManager::default();
        let mut shell = Command::new("/bin/sh");
        shell.arg("-s").env_remove("ENV");
        let session = terminal
            .spawn_with_command(directory.path(), 80, 24, shell)
            .unwrap();
        terminal.resize(session.id, 93, 37).unwrap();
        terminal
            .write(session.id, b"/bin/stty size </dev/tty; exit\n")
            .unwrap();

        let deadline = Instant::now() + Duration::from_secs(10);
        let mut output = String::new();
        loop {
            let poll = terminal.poll(session.id).unwrap();
            output.push_str(&poll.data);
            if !poll.alive || Instant::now() >= deadline {
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
        terminal.close(session.id);
        assert!(
            output.lines().any(|line| line.ends_with("37 93")),
            "{output:?}"
        );
    }
}
