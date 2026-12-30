//! Keeps the app up to date. New versions come from the releases on GitHub. Each of them
//! is signed, and nothing is installed that does not match the key in tauri.conf.json.

use std::{
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
    time::Duration,
};

use anyhow::Context;
use base64::{Engine, engine::general_purpose::STANDARD as BASE64};
use serde::Serialize;
use tauri::{
    AppHandle, State,
    ipc::Channel,
    utils::{
        config::BundleType,
        platform::{bundle_type, current_exe},
    },
};
use tauri_plugin_updater::{Error, Update, UpdaterExt};
use tauri_plugin_window_state::{AppHandleExt, StateFlags};

use crate::{
    agent, engine,
    error::{Failure, Result},
    paths,
};

#[derive(Default)]
pub struct Updates(Mutex<Inner>);

#[derive(Default)]
struct Inner {
    /// The version that was downloaded and waits for the person.
    ready: Option<Update>,
    /// The files of the app are those of the new version already.
    replaced: bool,
}

impl Updates {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum UpdateEvent {
    /// There is a newer version, and its download begins.
    Found { version: String },
    Progress { percent: u64 },
}

/// Whether there is an app to replace. The updater would put the new version in the place
/// of the whole build folder otherwise.
fn installed() -> bool {
    match bundle_type() {
        // Every build for a Mac says this about itself, with or without an app around it.
        Some(BundleType::App) => current_exe().is_ok_and(|exe| exe.parent().is_some_and(|folder| folder.ends_with("Contents/MacOS"))),
        kind => kind.is_some(),
    }
}

async fn look(app: &AppHandle) -> anyhow::Result<Option<Update>> {
    let leaving = app.clone();
    let updater = app
        .updater_builder()
        // A download may take its time, as long as it goes on.
        .configure_client(|client| client.connect_timeout(Duration::from_secs(20)).read_timeout(Duration::from_secs(60)))
        // Only for Windows, where the app ends as soon as the installer runs, without the usual
        // events. Its window stays, because the installer may also fail to start.
        .on_before_exit(move || {
            let _ = leaving.save_window_state(StateFlags::all());
            agent::stop_all(&leaving);
            engine::stop_all(&leaving);
        })
        .build()?;
    Ok(updater.check().await?)
}

/// The number of the key in a public key or a signature. Both are small texts packed into base64.
fn key_number(text: &str) -> Option<Vec<u8>> {
    let text = String::from_utf8(BASE64.decode(text).ok()?).ok()?;
    Some(BASE64.decode(text.lines().nth(1)?).ok()?.get(2..10)?.to_vec())
}

/// Whether the signature is from the key that this app knows. It would refuse everything
/// else, but only after downloading it, and that again every day.
fn meant_for_us(app: &AppHandle, signature: &str) -> bool {
    let known = app.config().plugins.0.get("updater").and_then(|c| key_number(c["pubkey"].as_str()?));
    known.is_some() && known == key_number(signature)
}

async fn download(update: &Update, file: &Path, events: &Channel<UpdateEvent>) -> anyhow::Result<()> {
    let (mut done, mut percent) = (0, 0);
    let count = |size: usize, total: Option<u64>| {
        done += size as u64;
        let now = total.filter(|t| *t > 0).map_or(0, |t| done * 100 / t);
        if now > percent {
            percent = now;
            let _ = events.send(UpdateEvent::Progress { percent });
        }
    };
    let package = update.download(count, || {}).await?;
    Ok(paths::write_atomic(file, &package)?)
}

/// Where a downloaded version waits.
fn folder(app: &AppHandle) -> Result<PathBuf> {
    Ok(paths::data(app)?.join("update"))
}

/// What the person reads when the way to a newer version ends early.
fn explain(what: &str, error: anyhow::Error) -> Failure {
    let refused = matches!(error.downcast_ref(), Some(Error::Minisign(_) | Error::SignedVersionMismatch { .. } | Error::MissingSignedVersion));
    let message = if refused { REFUSED.into() } else { format!("{what}。ネットの接続を確かめて、もう一度お試しください") };
    Failure::with(message, format!("{error:#}"))
}

/// Nothing here sends people to the download page. Whoever could change a package could also change that.
const REFUSED: &str = "新しいバージョンのファイルが本物か確かめられなかったので、使いませんでした。時間をおいて、もう一度お試しください";

/// Look for a newer version and download it. Returns its number once it can be installed,
/// or nothing when this is the latest.
#[tauri::command]
pub async fn update_fetch(app: AppHandle, updates: State<'_, Updates>, events: Channel<UpdateEvent>) -> Result<Option<String>> {
    static BUSY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = BUSY.lock().await;
    if !installed() {
        return Err(Failure::new("開発中のアプリは更新できません"));
    }
    let folder = folder(&app)?;
    let Some(update) = look(&app).await.map_err(|e| explain("新しいバージョンがあるか確かめられませんでした", e))? else {
        // What is still there has been installed, or was withdrawn.
        updates.lock().ready = None;
        let _ = std::fs::remove_dir_all(folder);
        return Ok(None);
    };
    let version = update.version.clone();
    let file = folder.join(&version);
    // Someone who stays with the old version for a while should not download the new one every day.
    if !std::fs::read(&file).is_ok_and(|package| update.verify(&package).is_ok()) {
        if !meant_for_us(&app, &update.signature) {
            return Err(Failure::with(REFUSED, "signed with another key"));
        }
        let _ = events.send(UpdateEvent::Found { version: version.clone() });
        download(&update, &file, &events).await.map_err(|e| explain("新しいバージョンをダウンロードできませんでした", e))?;
    }
    updates.lock().ready = Some(update);
    // Until now an earlier offer was still good.
    for other in std::fs::read_dir(folder)?.flatten().filter(|entry| entry.path() != file) {
        let _ = std::fs::remove_file(other.path());
    }
    Ok(Some(version))
}

/// Put the new version in the place of this one and start it. Everything has been saved
/// before. On Windows the installer does both, and this never returns.
#[tauri::command]
pub async fn update_apply(app: AppHandle, updates: State<'_, Updates>) -> Result<()> {
    let ready = updates.lock().ready.clone();
    let folder = folder(&app)?;
    let install = move || -> anyhow::Result<()> {
        let update = ready.context("no version is ready")?;
        Ok(update.install(std::fs::read(folder.join(&update.version))?)?)
    };
    let done = tauri::async_runtime::spawn_blocking(install).await;
    done.map_err(anyhow::Error::from).flatten().map_err(|e| {
        Failure::with("ダウンロードページから新しいバージョンを入れ直してください。作品と設定はそのまま残ります。", format!("{e:#}"))
    })?;
    updates.lock().replaced = true;
    if cfg!(target_os = "linux") {
        app.exit(0);
    } else {
        app.request_restart();
    }
    Ok(())
}

/// Start the new version once this one is over. Tauri would hand on what the AppImage has
/// set for itself, and the programs that the new version runs would load the old libraries.
#[cfg(target_os = "linux")]
pub fn begin_anew(app: &AppHandle) {
    use tauri::Manager;
    if !app.state::<Updates>().lock().replaced {
        return;
    }
    // Lets go of what keeps a second app from starting.
    app.cleanup_before_exit();
    let env = app.env();
    // The .deb may have been started from a terminal in the AppImage of another program.
    let program = if bundle_type() == Some(BundleType::AppImage) { env.appimage.map(PathBuf::from) } else { current_exe().ok() };
    if let Some(program) = program {
        let _ = crate::shell::outside(program).args(env.args_os.iter().skip(1)).as_std_mut().spawn();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An update would take the place of the folder with everything that was built.
    #[test]
    fn a_build_that_is_not_installed_stays_as_it_is() {
        assert!(!installed());
    }

    #[test]
    fn keys_and_signatures_are_told_apart_by_their_number() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let ours = key_number(config["plugins"]["updater"]["pubkey"].as_str().unwrap());
        // As in "minisign public key: E980F5FB69516517", which writes it backwards.
        assert_eq!(ours.as_deref(), Some(&[0x17, 0x65, 0x51, 0x69, 0xfb, 0xf5, 0x80, 0xe9][..]));
        let signature = |line: &str| BASE64.encode(format!("untrusted comment: signature\n{line}\ntrusted comment: x\n"));
        let sealed = |number: &[u8]| signature(&BASE64.encode([b"ED", number, &[0; 64]].concat()));
        assert_eq!(key_number(&sealed(ours.as_deref().unwrap())), ours);
        assert_ne!(key_number(&sealed(&[1; 8])), ours);
        assert_eq!(key_number("not a signature"), None);
        assert_eq!(key_number(&signature("c2hvcnQ=")), None);
    }
}
