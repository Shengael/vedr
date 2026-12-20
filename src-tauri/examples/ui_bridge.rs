// Exposes the same session API over stdin/stdout to the browser test process.
// It is not part of the production application.
use serde::Deserialize;
use serde_json::{Value, json};
use std::io::{BufRead, Write};
use std::path::PathBuf;
use vedr::launchpad::LaunchpadRequest;
use vedr::profiles::ProfileRequest;
use vedr::session::{Request, Session};
use vedr::settings::SettingsRequest;
use vedr::terminal::TerminalRequest;
use vedr::workspace::WorkspaceRequest;

#[derive(Deserialize)]
#[serde(tag = "command", rename_all = "snake_case")]
enum Command {
    AppEnv,
    ChooseRepository,
    OpenRepositoryPath {
        path: PathBuf,
    },
    CloseRepository {
        session: u64,
    },
    ChooseWorkspaceFolder,
    ProfileRequest {
        request: ProfileRequest,
    },
    SettingsRequest {
        request: SettingsRequest,
    },
    LaunchpadRequest {
        request: LaunchpadRequest,
    },
    TerminalRequest {
        request: TerminalRequest,
    },
    WorkspaceRequest {
        request: WorkspaceRequest,
    },
    ChooseCloneParent,
    CloneRepository {
        source: String,
        parent: PathBuf,
        name: String,
        #[serde(default)]
        depth: Option<u32>,
        #[serde(default)]
        sparse: bool,
        #[serde(default, rename = "sparsePaths")]
        sparse_paths: Vec<String>,
    },
    StartupRepository,
    RefreshRepository {
        session: u64,
    },
    FetchRepository {
        session: u64,
    },
    CheckoutBranch {
        session: u64,
        branch: String,
        #[serde(default)]
        remote: bool,
        #[serde(default)]
        reset: bool,
        #[serde(rename = "newName")]
        new_name: Option<String>,
    },
    GitRequest {
        session: u64,
        request: Request,
    },
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let path = PathBuf::from(std::env::args_os().nth(1).ok_or("Missing fixture")?);
    let config = std::env::var_os("VEDR_CONFIG_DIR");
    let keychain = std::env::var_os("VEDR_TEST_KEYCHAIN_DIR");
    if config.is_none() || keychain.is_none() {
        let temp = config.is_none().then(tempfile::tempdir).transpose()?;
        let config = config.unwrap_or_else(|| temp.as_ref().unwrap().path().into());
        let status = std::process::Command::new(std::env::current_exe()?)
            .arg(&path)
            .env("VEDR_CONFIG_DIR", &config)
            .env("VEDR_TEST_KEYCHAIN_DIR", keychain.unwrap_or(config))
            .status()?;
        return if status.success() {
            Ok(())
        } else {
            Err(format!("UI bridge exited with {status}").into())
        };
    }
    let state = Session::default();
    let mut output = std::io::stdout().lock();
    for line in std::io::stdin().lock().lines() {
        let line = line?;
        let result: Result<Value, String> = match serde_json::from_str::<Command>(&line) {
            Ok(Command::AppEnv) => Ok(json!(vedr::workspace::app_env().as_str())),
            Ok(Command::StartupRepository) => Ok(Value::Null),
            Ok(Command::ChooseCloneParent) => Ok(json!(path.parent())),
            Ok(Command::CloneRepository {
                source,
                parent,
                name,
                depth,
                sparse,
                sparse_paths,
            }) => {
                let options = vedr::network_clone_options(depth, sparse, sparse_paths);
                state
                    .clone_repository_with_options(&source, &parent, &name, &options)
                    .and_then(|repo| serde_json::to_value(repo).map_err(|error| error.to_string()))
            }
            Ok(Command::ChooseRepository) => state
                .open(&path)
                .and_then(|repo| serde_json::to_value(repo).map_err(|error| error.to_string())),
            Ok(Command::OpenRepositoryPath { path }) => state
                .open(&path)
                .and_then(|repo| serde_json::to_value(repo).map_err(|error| error.to_string())),
            Ok(Command::CloseRepository { session }) => {
                state.close_session(session).map(|()| Value::Null)
            }
            Ok(Command::ChooseWorkspaceFolder) => Ok(json!(path.parent())),
            Ok(Command::ProfileRequest { request }) => state.profile_request(request),
            Ok(Command::SettingsRequest { request }) => state.settings_request(request),
            Ok(Command::LaunchpadRequest { request }) => state.launchpad_request(request),
            Ok(Command::TerminalRequest { request }) => state.terminal_request(request),
            Ok(Command::WorkspaceRequest { request }) => state.workspace_request(request),
            Ok(Command::RefreshRepository { session }) => state
                .refresh(session)
                .and_then(|repo| serde_json::to_value(repo).map_err(|error| error.to_string())),
            Ok(Command::FetchRepository { session }) => state
                .fetch(session)
                .and_then(|result| serde_json::to_value(result).map_err(|error| error.to_string())),
            Ok(Command::CheckoutBranch {
                session,
                branch,
                remote,
                reset,
                new_name,
            }) => if remote {
                state.checkout_remote(session, &branch, reset, new_name.as_deref())
            } else {
                state.checkout(session, &branch)
            }
            .and_then(|result| serde_json::to_value(result).map_err(|error| error.to_string())),
            Ok(Command::GitRequest { session, request }) => state.request(session, request),
            Err(error) => Err(error.to_string()),
        };
        let response = match result {
            Ok(value) => json!({ "value": value }),
            Err(error) => json!({ "error": error }),
        };
        writeln!(output, "{response}")?;
        output.flush()?;
    }
    Ok(())
}
