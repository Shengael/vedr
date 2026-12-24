#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]
use std::path::PathBuf;
use std::sync::Arc;
#[cfg(feature = "native-smoke")]
use tauri::Manager;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;
use vedr::launchpad::LaunchpadRequest;
use vedr::profiles::ProfileRequest;
use vedr::session::{Checkout, Fetch, Opened, Request, Session};
use vedr::settings::SettingsRequest;
use vedr::terminal::TerminalRequest;
use vedr::workspace::WorkspaceRequest;

type NativeSession = Arc<Session>;

async fn worker<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = updates::OPERATIONS
            .try_read()
            .map_err(|_| "Redémarrage en cours.")?;
        task()
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
fn app_env() -> &'static str {
    vedr::workspace::app_env().as_str()
}

#[tauri::command]
async fn choose_repository(
    app: AppHandle,
    state: State<'_, NativeSession>,
) -> Result<Option<Opened>, String> {
    let state = Arc::clone(&state);
    worker(move || {
        let Some(folder) = app
            .dialog()
            .file()
            .set_title("Ouvrir un dépôt Git")
            .blocking_pick_folder()
        else {
            return Ok(None);
        };
        let path = folder.into_path().map_err(|error| error.to_string())?;
        state.open(&path).map(Some)
    })
    .await
}

#[tauri::command]
async fn choose_clone_parent(app: AppHandle) -> Result<Option<String>, String> {
    worker(move || {
        let Some(folder) = app
            .dialog()
            .file()
            .set_title("Choisir le dossier parent du clone")
            .blocking_pick_folder()
        else {
            return Ok(None);
        };
        let path = folder.into_path().map_err(|error| error.to_string())?;
        Ok(Some(
            path.into_os_string()
                .into_string()
                .map_err(|_| "Le chemin du dossier est illisible.")?,
        ))
    })
    .await
}

#[tauri::command]
async fn clone_repository(
    source: String,
    parent: PathBuf,
    name: String,
    depth: Option<u32>,
    sparse: Option<bool>,
    sparse_paths: Option<Vec<String>>,
    state: State<'_, NativeSession>,
) -> Result<Opened, String> {
    let state = Arc::clone(&state);
    let options = vedr::network_clone_options(
        depth,
        sparse.unwrap_or(false),
        sparse_paths.unwrap_or_default(),
    );
    worker(move || state.clone_repository_with_options(&source, &parent, &name, &options)).await
}

#[tauri::command]
async fn startup_repository(state: State<'_, NativeSession>) -> Result<Option<Opened>, String> {
    let state = Arc::clone(&state);
    worker(move || {
        let Some(path) = std::env::args_os()
            .skip(1)
            .find(|arg| !arg.as_encoded_bytes().starts_with(b"-"))
        else {
            return Ok(None);
        };
        state.open(&PathBuf::from(path)).map(Some)
    })
    .await
}

#[tauri::command]
async fn refresh_repository(
    session: u64,
    state: State<'_, NativeSession>,
) -> Result<Opened, String> {
    let state = Arc::clone(&state);
    worker(move || state.refresh(session)).await
}

#[tauri::command]
async fn fetch_repository(session: u64, state: State<'_, NativeSession>) -> Result<Fetch, String> {
    let state = Arc::clone(&state);
    worker(move || state.fetch(session)).await
}

#[tauri::command]
async fn checkout_branch(
    session: u64,
    branch: String,
    remote: Option<bool>,
    reset: Option<bool>,
    new_name: Option<String>,
    state: State<'_, NativeSession>,
) -> Result<Checkout, String> {
    let state = Arc::clone(&state);
    worker(move || {
        if remote.unwrap_or_default() {
            state.checkout_remote(
                session,
                &branch,
                reset.unwrap_or_default(),
                new_name.as_deref(),
            )
        } else {
            state.checkout(session, &branch)
        }
    })
    .await
}

#[tauri::command]
async fn open_repository_path(
    path: PathBuf,
    state: State<'_, NativeSession>,
) -> Result<Opened, String> {
    let state = Arc::clone(&state);
    worker(move || state.open(&path)).await
}

#[tauri::command]
async fn close_repository(session: u64, state: State<'_, NativeSession>) -> Result<(), String> {
    let state = Arc::clone(&state);
    worker(move || state.close_session(session)).await
}

#[tauri::command]
async fn choose_workspace_folder(app: AppHandle) -> Result<Option<String>, String> {
    worker(move || {
        let Some(folder) = app
            .dialog()
            .file()
            .set_title("Choisir le dossier du workspace")
            .blocking_pick_folder()
        else {
            return Ok(None);
        };
        let path = folder.into_path().map_err(|error| error.to_string())?;
        Ok(Some(
            path.into_os_string()
                .into_string()
                .map_err(|_| "Le chemin du dossier est illisible.")?,
        ))
    })
    .await
}

#[tauri::command]
async fn launchpad_request(
    request: LaunchpadRequest,
    state: State<'_, NativeSession>,
) -> Result<serde_json::Value, String> {
    let state = Arc::clone(&state);
    worker(move || state.launchpad_request(request)).await
}

#[tauri::command]
async fn terminal_request(
    request: TerminalRequest,
    state: State<'_, NativeSession>,
) -> Result<serde_json::Value, String> {
    let state = Arc::clone(&state);
    worker(move || state.terminal_request(request)).await
}

#[tauri::command]
async fn profile_request(
    request: ProfileRequest,
    state: State<'_, NativeSession>,
) -> Result<serde_json::Value, String> {
    let state = Arc::clone(&state);
    worker(move || state.profile_request(request)).await
}

#[tauri::command]
async fn settings_request(
    request: SettingsRequest,
    state: State<'_, NativeSession>,
) -> Result<serde_json::Value, String> {
    let state = Arc::clone(&state);
    worker(move || state.settings_request(request)).await
}

#[tauri::command]
async fn workspace_request(
    request: WorkspaceRequest,
    state: State<'_, NativeSession>,
) -> Result<serde_json::Value, String> {
    let state = Arc::clone(&state);
    worker(move || state.workspace_request(request)).await
}

#[tauri::command]
async fn git_request(
    session: u64,
    request: Request,
    state: State<'_, NativeSession>,
) -> Result<serde_json::Value, String> {
    let state = Arc::clone(&state);
    worker(move || state.request(session, request)).await
}

fn main() {
    #[cfg(feature = "native-smoke")]
    let _smoke_activity = {
        use objc2_foundation::{NSActivityOptions, NSProcessInfo, NSString};
        let info = NSProcessInfo::processInfo();
        let reason = NSString::from_str("Vedr native WKWebView smoke test");
        info.beginActivityWithOptions_reason(
            NSActivityOptions::UserInitiatedAllowingIdleSystemSleep
                | NSActivityOptions::LatencyCritical,
            &reason,
        )
    };
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let menu = context_menu::build_app_menu(app.handle())?;
            app.set_menu(menu)?;
            Ok(())
        })
        .on_menu_event(context_menu::on_menu_event)
        .manage(Arc::new(Session::default()));
    #[cfg(not(feature = "native-smoke"))]
    let app = app.invoke_handler(tauri::generate_handler![
        updates::update_status,
        updates::list_updates,
        updates::install_update,
        app_env,
        choose_repository,
        open_repository_path,
        close_repository,
        choose_workspace_folder,
        profile_request,
        settings_request,
        launchpad_request,
        terminal_request,
        workspace_request,
        choose_clone_parent,
        clone_repository,
        startup_repository,
        refresh_repository,
        fetch_repository,
        checkout_branch,
        git_request,
        context_menu::copy_to_clipboard,
        context_menu::commit_context_menu
    ]);
    #[cfg(feature = "native-smoke")]
    let app = app
        .invoke_handler(tauri::generate_handler![
            updates::update_status,
            updates::list_updates,
            updates::install_update,
            app_env,
            choose_repository,
            open_repository_path,
            close_repository,
            choose_workspace_folder,
            profile_request,
            settings_request,
            launchpad_request,
            terminal_request,
            workspace_request,
            choose_clone_parent,
            clone_repository,
            startup_repository,
            refresh_repository,
            fetch_repository,
            checkout_branch,
            git_request,
            context_menu::copy_to_clipboard,
            context_menu::commit_context_menu,
            native_smoke_report,
            native_smoke_network,
            native_smoke_rewrite_unchanged,
            native_smoke_capture
        ])
        .on_page_load(|view, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Finished {
                let capture_flag = if std::env::var_os("VEDR_NATIVE_CAPTURE").is_some() {
                    "window.__VEDR_NATIVE_CAPTURE__ = true;\n"
                } else {
                    "window.__VEDR_NATIVE_CAPTURE__ = false;\n"
                };
                let script = if std::env::var_os("VEDR_NATIVE_NETWORK").is_some() {
                    format!(
                        "{capture_flag}{}{}",
                        include_str!("../../tests/network-scenario.js"),
                        include_str!("../../tests/native-network.js")
                    )
                } else if std::env::var_os("VEDR_NATIVE_REWRITE").is_some() {
                    format!(
                        "{capture_flag}{}{}",
                        include_str!("../../tests/rewrite-scenario.js"),
                        include_str!("../../tests/native-rewrite.js")
                    )
                } else {
                    format!(
                        "{capture_flag}{}",
                        include_str!("../../tests/native-smoke.js")
                    )
                };
                if let Err(error) = view.eval(&script) {
                    eprintln!("Vedr native smoke failed to start: {error}");
                    view.app_handle().exit(1);
                }
            }
        });
    app.run(tauri::generate_context!())
        .expect("Impossible de démarrer Vedr");
}

#[cfg(feature = "native-smoke")]
#[tauri::command]
fn native_smoke_report(app: AppHandle, error: Option<String>) {
    if let Some(error) = error {
        eprintln!("Vedr native smoke failed: {error}");
        app.exit(1);
    } else if std::env::var_os("VEDR_NATIVE_NETWORK").is_some() {
        println!("Vedr native smoke: Push, Pull et Clone vérifiés dans WKWebView via IPC Rust.");
        app.exit(0);
    } else if std::env::var_os("VEDR_NATIVE_REWRITE").is_some() {
        println!("Vedr native smoke: réécritures Git vérifiées dans WKWebView via IPC Rust.");
        app.exit(0);
    } else {
        println!(
            "Vedr native smoke: WKWebView, IPC Rust, graphe, Solo, épingle, colonnes, comparaison, historique, fetch, checkout, WIP, restauration, stashs, indexation partielle et commit vérifiés."
        );
        app.exit(0);
    }
}

#[cfg(feature = "native-smoke")]
#[tauri::command]
async fn native_smoke_rewrite_unchanged() -> Result<(), String> {
    if std::env::var_os("VEDR_NATIVE_REWRITE").is_none() {
        return Err("Scénario de réécriture inactif.".into());
    }
    let fixture = std::env::args_os()
        .nth(1)
        .ok_or("Dépôt de test manquant.")?;
    worker(move || {
        let status = std::process::Command::new("sh")
            .arg(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../scripts/verify-rewrite.sh"
            ))
            .arg(fixture)
            .arg("unchanged")
            .status()
            .map_err(|error| error.to_string())?;
        if status.success() {
            Ok(())
        } else {
            Err("Le dépôt Git a changé après une réécriture interrompue.".into())
        }
    })
    .await
}

#[cfg(feature = "native-smoke")]
#[tauri::command]
async fn native_smoke_network(step: Option<String>) -> Result<serde_json::Value, String> {
    let directory =
        PathBuf::from(std::env::var_os("VEDR_NATIVE_NETWORK").ok_or("Scénario réseau inactif.")?);
    worker(move || {
        let Some(step) = step else {
            let config = std::fs::read(directory.join("scenario.json"))
                .map_err(|error| error.to_string())?;
            return serde_json::from_slice(&config).map_err(|error| error.to_string());
        };
        let output = std::process::Command::new("node")
            .arg(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../tests/network-fixture.mjs"
            ))
            .arg("check")
            .arg(directory)
            .arg(step)
            .output()
            .map_err(|error| error.to_string())?;
        if output.status.success() {
            Ok(serde_json::Value::Null)
        } else {
            Err(String::from_utf8_lossy(&output.stderr).trim().to_owned())
        }
    })
    .await
}

#[cfg(feature = "native-smoke")]
#[tauri::command]
#[allow(unsafe_code)]
async fn native_smoke_capture(window: tauri::WebviewWindow, state: String) -> Result<(), String> {
    let Some(directory) = std::env::var_os("VEDR_NATIVE_CAPTURE") else {
        return Ok(());
    };
    if !matches!(
        state.as_str(),
        "graphe"
            | "preferences-ocean-light"
            | "preferences-vedr"
            | "solo-colonnes"
            | "comparaison"
            | "historique"
            | "branches"
            | "wip"
            | "restauration"
            | "stash"
            | "creation-stash"
            | "pop-stash"
            | "creation-commit"
            | "indexation-partielle"
            | "rewrite-cherry"
            | "rewrite-rebase"
            | "rewrite-finished"
            | "network-clone-denied"
            | "network-push"
            | "network-pull"
            | "network-pull-diverged"
            | "network-clone"
            | "network-cloned"
    ) {
        return Err("État de capture inconnu.".into());
    }
    let path = PathBuf::from(directory).join(format!("native-{state}.tiff"));
    let (send, receive) = std::sync::mpsc::channel();
    window
        .with_webview(move |platform| {
            let completion = block2::RcBlock::new(
                move |image: *mut objc2_app_kit::NSImage,
                      _error: *mut objc2_foundation::NSError| {
                    // SAFETY: WebKit supplies a live NSImage or null for this callback.
                    let result = unsafe { image.as_ref() }
                        .and_then(objc2_app_kit::NSImage::TIFFRepresentation)
                        .ok_or("Capture WKWebView indisponible.".to_owned())
                        .and_then(|image| {
                            std::fs::write(&path, image.to_vec()).map_err(|error| error.to_string())
                        });
                    let _ = send.send(result);
                },
            );
            // SAFETY: Tauri supplies a live WKWebView on the main thread for this closure.
            unsafe {
                let view = &*platform.inner().cast::<objc2_web_kit::WKWebView>();
                view.takeSnapshotWithConfiguration_completionHandler(None, &completion);
            }
        })
        .map_err(|error| error.to_string())?;
    worker(move || {
        receive
            .recv_timeout(std::time::Duration::from_secs(8))
            .map_err(|error| error.to_string())?
    })
    .await
}
mod context_menu;
mod updates;
