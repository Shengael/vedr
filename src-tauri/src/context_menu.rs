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

fn valid_menu_target(id: &str) -> bool {
    id == "wip" || matches!(id.len(), 40 | 64) && id.bytes().all(|byte| byte.is_ascii_hexdigit())
}

#[derive(serde::Deserialize)]
pub struct MenuEntry {
    label: String,
    action: String,
    #[serde(default)]
    children: Vec<(String, String)>,
}

#[tauri::command]
pub async fn commit_context_menu(
    window: WebviewWindow,
    session: u64,
    id: String,
    token: u64,
    groups: Vec<Vec<MenuEntry>>,
) -> Result<(), String> {
    if !valid_menu_target(&id) {
        return Err("Cible du menu invalide.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let item = |action: &str, label: &str| {
            MenuItemBuilder::with_id(format!("{PREFIX}:{action}:{session}:{id}:{token}"), label)
                .build(&window)
        };
        let mut menu = MenuBuilder::new(&window);
        for (index, group) in groups.into_iter().filter(|g| !g.is_empty()).enumerate() {
            if index > 0 {
                menu = menu.separator();
            }
            for entry in group {
                if entry.children.is_empty() {
                    menu = menu.item(&item(&entry.action, &entry.label)?);
                } else {
                    let mut submenu = SubmenuBuilder::new(&window, entry.label);
                    for (action, label) in entry.children {
                        submenu = submenu.item(&item(&action, &label)?);
                    }
                    menu = menu.item(&submenu.build()?);
                }
            }
        }
        window.popup_menu(&menu.build()?)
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
    let Some((action, session, id, token)) = parse_menu_id(raw_id) else {
        return;
    };
    if let Some(window) = app.get_webview_window("main") {
        let detail =
            serde_json::json!({ "action": action, "id": id, "session": session, "token": token });
        let _ = window.eval(format!(
            "window.dispatchEvent(new CustomEvent('vedr:commit-menu',{{detail:{detail}}}))"
        ));
    }
}

fn parse_menu_id(id: &str) -> Option<(&str, u64, &str, u64)> {
    let [prefix, action, session, commit, token] =
        id.split(':').collect::<Vec<_>>().try_into().ok()?;
    if prefix != PREFIX
        || !valid_menu_target(commit)
        || action.is_empty()
        || !action.bytes().all(|c| c.is_ascii_lowercase() || c == b'-')
    {
        return None;
    }
    // The frontend also checks the token and the actions offered for that target.
    Some((action, session.parse().ok()?, commit, token.parse().ok()?))
}

#[tauri::command]
pub async fn copy_to_clipboard(text: String) -> Result<(), String> {
    #[cfg(not(target_os = "macos"))]
    {
        vedr::platform::copy_text(&text)
    }
    #[cfg(target_os = "macos")]
    {
        use std::io::Write;
        use std::process::{Command, Stdio};
        let mut child = Command::new("/usr/bin/pbcopy")
            .stdin(Stdio::piped())
            .spawn()
            .map_err(|error| error.to_string())?;
        let mut input = child.stdin.take().ok_or("Presse-papiers indisponible.")?;
        let written = input.write_all(text.as_bytes());
        drop(input);
        let status = child.wait().map_err(|error| error.to_string())?;
        written.map_err(|error| error.to_string())?;
        if status.success() {
            Ok(())
        } else {
            Err("Copie impossible.".into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limits_actions_to_valid_menu_targets() {
        let sha = "a".repeat(40);
        assert_eq!(
            parse_menu_id(&format!("vedr-commit:compare:2:{sha}:9")),
            Some(("compare", 2, sha.as_str(), 9))
        );
        assert!(parse_menu_id(&format!("vedr-commit:delete:2:{sha}:bad")).is_none());
        assert!(parse_menu_id("vedr-commit:copy:2:HEAD:1").is_none());
        assert!(parse_menu_id(&format!("vedr-commit:open:0:{sha}:extra")).is_none());
        assert!(parse_menu_id("close").is_none());
        assert_eq!(
            parse_menu_id("vedr-commit:copy-path:2:wip:7"),
            Some(("copy-path", 2, "wip", 7))
        );
    }
}
