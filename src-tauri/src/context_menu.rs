use std::io::Write;
use std::process::{Command, Stdio};
use tauri::menu::{Menu, MenuBuilder, MenuEvent, MenuItemBuilder, SubmenuBuilder};
use tauri::{AppHandle, Manager, WebviewWindow, Wry};

const PREFIX: &str = "vedr-commit";
const APP_MENU_PREFIX: &str = "vedr-app:";

pub fn build_app_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let settings = MenuItemBuilder::with_id("vedr-app:settings", "Settings…")
        .accelerator("CmdOrCtrl+,")
        .build(app)?;
    let app_menu = SubmenuBuilder::new(app, "Vedr")
        .about(None)
        .separator()
        .item(&settings)
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit()
        .build()?;

    let open_folder = MenuItemBuilder::with_id("vedr-app:open-folder", "Ouvrir un dossier…")
        .accelerator("CmdOrCtrl+O")
        .build(app)?;
    let new_tab = MenuItemBuilder::with_id("vedr-app:new-tab", "Repository Management")
        .accelerator("CmdOrCtrl+T")
        .build(app)?;
    let clone_repo = MenuItemBuilder::with_id("vedr-app:clone", "Cloner un dépôt…").build(app)?;
    let new_ws =
        MenuItemBuilder::with_id("vedr-app:new-workspace", "Nouveau Workspace…").build(app)?;
    let close_tab = MenuItemBuilder::with_id("vedr-app:close-tab", "Fermer l’onglet")
        .accelerator("CmdOrCtrl+W")
        .build(app)?;
    let file_menu = SubmenuBuilder::new(app, "File")
        .item(&open_folder)
        .item(&new_tab)
        .item(&clone_repo)
        .item(&new_ws)
        .separator()
        .item(&close_tab)
        .build()?;

    let edit_menu = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;

    let launchpad = MenuItemBuilder::with_id("vedr-app:launchpad", "Launchpad").build(app)?;
    let refresh = MenuItemBuilder::with_id("vedr-app:refresh", "Actualiser le dépôt")
        .accelerator("CmdOrCtrl+R")
        .build(app)?;
    let terminal = MenuItemBuilder::with_id("vedr-app:terminal", "Terminal intégré").build(app)?;
    let logs = MenuItemBuilder::with_id("vedr-app:logs", "Activity Logs").build(app)?;
    let view_menu = SubmenuBuilder::new(app, "View")
        .item(&launchpad)
        .item(&refresh)
        .item(&terminal)
        .item(&logs)
        .separator()
        .fullscreen()
        .build()?;

    let window_menu = SubmenuBuilder::new(app, "Window")
        .minimize()
        .maximize()
        .separator()
        .close_window()
        .build()?;

    MenuBuilder::new(app)
        .items(&[&app_menu, &file_menu, &edit_menu, &view_menu, &window_menu])
        .build()
}

fn is_oid(id: &str) -> bool {
    matches!(id.len(), 40 | 64) && id.bytes().all(|byte| byte.is_ascii_hexdigit())
}

#[tauri::command]
pub async fn commit_context_menu(
    window: WebviewWindow,
    session: u64,
    id: String,
    can_compare: bool,
) -> Result<(), String> {
    if !is_oid(&id) {
        return Err("Identifiant de commit invalide.".into());
    }

    // AppKit runs the popup on the main thread. The IPC handler can wait in a
    // blocking task while the menu tracks the mouse and keyboard.
    tauri::async_runtime::spawn_blocking(move || {
        let open = MenuItemBuilder::with_id(
            format!("{PREFIX}:open:{session}:{id}"),
            "Afficher le commit",
        )
        .build(&window)?;
        let compare = MenuItemBuilder::with_id(
            format!("{PREFIX}:compare:{session}:{id}"),
            "Comparer avec le commit sélectionné",
        )
        .enabled(can_compare)
        .build(&window)?;
        let copy =
            MenuItemBuilder::with_id(format!("{PREFIX}:copy:{session}:{id}"), "Copier le SHA")
                .build(&window)?;
        let menu = MenuBuilder::new(&window)
            .items(&[&open, &compare])
            .separator()
            .item(&copy)
            .build()?;
        window.popup_menu(&menu)
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error: tauri::Error| error.to_string())
}

pub fn on_menu_event(app: &AppHandle, event: MenuEvent) {
    let raw_id = event.id().as_ref();
    if let Some(app_action) = raw_id.strip_prefix(APP_MENU_PREFIX) {
        if let Some(window) = app.get_webview_window("main") {
            let detail = serde_json::json!({ "action": app_action });
            let _ = window.eval(format!(
                "window.dispatchEvent(new CustomEvent('vedr:app-menu',{{detail:{detail}}}))"
            ));
        }
        return;
    }
    let Some((action, session, id)) = parse_menu_id(raw_id) else {
        return;
    };
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let id = id.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let error = if action == "copy" {
            copy_sha(&id).err()
        } else {
            None
        };
        let detail =
            serde_json::json!({ "action": action, "id": id, "session": session, "error": error });
        let _ = window.eval(format!(
            "window.dispatchEvent(new CustomEvent('vedr:commit-menu',{{detail:{detail}}}))"
        ));
    });
}

fn parse_menu_id(id: &str) -> Option<(&'static str, u64, &str)> {
    let [prefix, action, session, commit] = id.split(':').collect::<Vec<_>>().try_into().ok()?;
    if prefix != PREFIX || !is_oid(commit) {
        return None;
    }
    let action = match action {
        "open" => "open",
        "compare" => "compare",
        "copy" => "copy",
        _ => return None,
    };
    Some((action, session.parse().ok()?, commit))
}

fn copy_sha(sha: &str) -> Result<(), String> {
    let mut child = Command::new("/usr/bin/pbcopy")
        .stdin(Stdio::piped())
        .spawn()
        .map_err(|error| error.to_string())?;
    let mut input = child.stdin.take().ok_or("Presse-papiers indisponible.")?;
    let written = input.write_all(sha.as_bytes());
    drop(input);
    let status = child.wait().map_err(|error| error.to_string())?;
    written.map_err(|error| error.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err("Impossible de copier le SHA.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limits_actions_to_valid_commit_menu_ids() {
        let sha = "a".repeat(40);
        assert_eq!(
            parse_menu_id(&format!("vedr-commit:compare:2:{sha}")),
            Some(("compare", 2, sha.as_str()))
        );
        assert!(parse_menu_id(&format!("vedr-commit:delete:2:{sha}")).is_none());
        assert!(parse_menu_id("vedr-commit:copy:2:HEAD").is_none());
        assert!(parse_menu_id(&format!("vedr-commit:open:0:{sha}:extra")).is_none());
        assert!(parse_menu_id("close").is_none());
    }
}
