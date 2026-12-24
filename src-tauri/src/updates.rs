use semver::Version;
use serde::Serialize;
use serde_json::Value;
use std::sync::RwLock;
use std::time::Duration;
use tauri::AppHandle;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_updater::UpdaterExt;
use vedr::workspace::{AppEnv, app_env};

const DOWNLOAD: &str = "https://github.com/Shengael/vedr/releases/download";
// Prevent a restart in the middle of native work, including index writes and clones.
pub(crate) static OPERATIONS: RwLock<()> = RwLock::new(());
static INSTALL: tauri::async_runtime::Mutex<()> = tauri::async_runtime::Mutex::const_new(());

#[derive(Serialize)]
pub struct Build {
    version: String,
    enabled: bool,
}

#[tauri::command]
pub fn update_status(app: AppHandle) -> Build {
    let config = &app.config().plugins.0["updater"];
    Build {
        version: app.package_info().version.to_string(),
        enabled: app_env() == AppEnv::Prod
            && config["pubkey"]
                .as_str()
                .is_some_and(|key| !key.trim().is_empty())
            && config["requireSignedVersion"] == true,
    }
}

fn release_version(raw: &str) -> Option<Version> {
    let version = Version::parse(raw).ok()?;
    let nightly = version
        .pre
        .strip_prefix("nightly.")
        .is_some_and(|n| n.parse::<u64>().is_ok());
    (version.build.is_empty() && (version.pre.is_empty() || nightly)).then_some(version)
}

#[derive(Serialize)]
pub struct Catalog {
    versions: Vec<String>,
    more: bool,
}

fn catalog(data: &Value) -> Result<Catalog, String> {
    let releases = data.as_array().ok_or("Catalogue de versions invalide.")?;
    let mut versions = releases
        .iter()
        .filter_map(|release| {
            let version = release_version(release["tag_name"].as_str()?.strip_prefix('v')?)?;
            (release["draft"] == false
                && release["prerelease"] == !version.pre.is_empty()
                && release["assets"]
                    .as_array()?
                    .iter()
                    .any(|a| a["name"] == "vedr.json"))
            .then_some(version)
        })
        .collect::<Vec<_>>();
    versions.sort_unstable_by(|a, b| b.cmp(a));
    versions.dedup();
    Ok(Catalog {
        versions: versions.iter().map(Version::to_string).collect(),
        more: releases.len() == 100,
    })
}

#[tauri::command]
pub async fn list_updates(app: AppHandle, page: u32) -> Result<Catalog, String> {
    if !update_status(app).enabled || page == 0 {
        return Err("Mises à jour indisponibles pour cette installation.".into());
    }
    super::worker(move || catalog(&vedr::forge::vedr_releases(page)?)).await
}

fn asset_url(version: &Version) -> String {
    let os = if cfg!(target_os = "macos") {
        "darwin"
    } else {
        std::env::consts::OS
    };
    let ext = if cfg!(windows) {
        "exe"
    } else if cfg!(target_os = "macos") {
        "app.tar.gz"
    } else {
        "AppImage"
    };
    format!(
        "{DOWNLOAD}/v{version}/Vedr-{os}-{}.{ext}",
        std::env::consts::ARCH
    )
}

#[tauri::command]
pub async fn install_update(app: AppHandle, version: String) -> Result<(), String> {
    let _install = INSTALL
        .try_lock()
        .map_err(|_| "Une mise à jour est déjà en cours.")?;
    let target = release_version(&version).ok_or("Version invalide.")?;
    let current = &app.package_info().version;
    if !update_status(app.clone()).enabled || current == &target {
        return Err("Cette installation ne peut pas être mise à jour vers cette version.".into());
    }
    let endpoint = format!("{DOWNLOAD}/v{target}/vedr.json")
        .parse()
        .map_err(|_| "Adresse invalide.")?;
    let expected = target.clone();
    let mut update = app
        .updater_builder()
        .endpoints(vec![endpoint])
        .map_err(|e| e.to_string())?
        .timeout(Duration::from_secs(30))
        // Permit an explicit rollback only to the exact version the user selected.
        .version_comparator(move |_, release| release.version == expected)
        .build()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| format!("Version indisponible : {e}"))?
        .ok_or("Le manifeste ne correspond pas à la version demandée.")?;
    if update.download_url.as_str() != asset_url(&target) {
        return Err("Adresse du paquet inattendue.".into());
    }
    let warning = if target < *current {
        "Retour à une version antérieure. Sauvegardez vos préférences avant de continuer."
    } else if !target.pre.is_empty() {
        "Cette nightly peut être instable."
    } else {
        ""
    };
    let dialog = app.dialog().message(format!(
        "Vedr {current} → {target}\n{warning}\nL’application redémarrera et fermera les terminaux intégrés. Enregistrez votre travail."
    )).title("Installer cette version de Vedr ?")
      .buttons(MessageDialogButtons::OkCancelCustom("Installer et redémarrer".into(), "Annuler".into()));
    if !super::worker(move || Ok(dialog.blocking_show())).await? {
        return Ok(());
    }

    update.timeout = Some(Duration::from_secs(600));
    let bytes = update
        .download(|_, _| {}, || {})
        .await
        .map_err(|e| format!("Téléchargement ou vérification de signature impossible : {e}"))?;
    tauri::async_runtime::spawn_blocking(move || {
        let _exclusive = OPERATIONS
            .try_write()
            .map_err(|_| "Une opération est en cours. Réessayez après sa fin.")?;
        update
            .install(bytes)
            .map_err(|e| format!("Installation impossible : {e}"))?;
        app.restart()
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn catalog_excludes_drafts_incomplete_assets_and_wrong_channels() {
        let release = |tag: &str, pre: bool| {
            json!({"tag_name": tag, "prerelease": pre,
            "draft": false, "assets": [{"name": "vedr.json"}]})
        };
        let mut draft = release("v9.0.0", false);
        draft["draft"] = json!(true);
        let mut missing = release("v8.0.0", false);
        missing["assets"] = json!([]);
        let data = json!([
            draft,
            missing,
            release("v1.2.0", false),
            release("v1.10.0", false),
            release("v2.0.0-nightly.9", true),
            release("v2.0.0-nightly.11", true),
            release("v2.0.0-nightly.12", false),
            release("v3.0.0", true),
            release("v2.0.0-rc.1", true)
        ]);
        assert_eq!(
            catalog(&data).unwrap().versions,
            ["2.0.0-nightly.11", "2.0.0-nightly.9", "1.10.0", "1.2.0"]
        );
        assert!(catalog(&Value::Null).is_err());
    }

    #[test]
    fn accepts_only_canonical_versions_for_downloads() {
        for raw in [
            "v1.2.0",
            "../1.2.0",
            "latest",
            "1.0.0+build",
            "1.0.0-nightly.",
            "1.0.0-nightly.01",
            "1.2.3-rc.1",
        ] {
            assert!(release_version(raw).is_none());
        }
        let url = asset_url(&release_version("1.2.3").unwrap());
        assert!(url.starts_with("https://github.com/Shengael/vedr/releases/download/v1.2.3/Vedr-"));
    }
}
