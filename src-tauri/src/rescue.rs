//! Brings the interface back when the process that draws it has ended, for example
//! because the graphics driver crashed or the memory ran out. Nothing else would,
//! and the person would look at an empty or frozen window.

use std::{
    path::PathBuf,
    sync::{Mutex, MutexGuard},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use crate::{agent, engine, project::Opened};

#[derive(Default)]
pub struct Rescue(Mutex<Inner>);

#[derive(Default, Deserialize, Serialize)]
struct Inner {
    /// When it ended lately, in seconds.
    falls: Vec<u64>,
    news: Option<News>,
}

/// What the interface should know when it is back.
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
pub struct News {
    /// The artwork that was open.
    project: Option<PathBuf>,
    /// An agent was drawing in it.
    working: bool,
}

impl Rescue {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Note that the interface has ended. Returns whether another try is worth it.
    fn fall(&self, now: u64, project: Option<PathBuf>, working: bool) -> bool {
        let mut inner = self.lock();
        inner.falls.retain(|t| now.saturating_sub(*t) < 120);
        inner.falls.push(now);
        let count = inner.falls.len();
        // Opening the same artwork may be what ends it. Then the person decides.
        inner.news = Some(News { project: project.filter(|_| count == 1), working });
        count <= 3
    }
}

/// Asked once by every page that starts.
#[tauri::command]
pub fn rescue_news(rescue: State<Rescue>) -> Option<News> {
    rescue.lock().news.take()
}

/// `again` loads the interface another time, in whatever way still works.
pub fn bring_back(app: &AppHandle, again: impl FnOnce(&AppHandle)) {
    let (project, working) = (app.state::<Opened>().any(), agent::at_work(app));
    // Nobody is there to follow what they do.
    agent::stop_all(app);
    engine::stop_all(app);
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
    if app.state::<Rescue>().fall(now, project, working) {
        return again(app);
    }
    let Some(window) = app.get_webview_window("main") else { return };
    let end = app.clone();
    let remedy = if cfg!(target_os = "macos") { "macOS を最新の状態に" } else { "グラフィックスのドライバーを更新" };
    app.dialog()
        .message(format!("画面を表示する部品が、続けて止まりました。作品は保存されています。\n\nパソコンを再起動しても直らないときは、{remedy}してください。"))
        .title("画面を表示できません")
        .kind(MessageDialogKind::Error)
        .buttons(MessageDialogButtons::OkCustom("終了".into()))
        // On its own it would outlive the app on macOS.
        .parent(&window)
        .show(move |_| end.exit(1));
}

pub fn reload(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.reload();
    }
}

/// macOS tells the builder of the app instead.
#[cfg(target_os = "macos")]
pub fn watch(_: &AppHandle) {}

#[cfg(target_os = "linux")]
pub fn watch(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else { return };
    let app = app.clone();
    let _ = window.with_webview(move |webview| {
        use webkit2gtk::WebViewExt;
        webview.inner().connect_web_process_terminated(move |_, _| bring_back(&app, reload));
    });
}

#[cfg(target_os = "windows")]
pub fn watch(app: &AppHandle) {
    use webview2_com::{Microsoft::Web::WebView2::Win32::*, ProcessFailedEventHandler};

    /// Hands over what happened before a new start.
    const BEFORE: &str = "LETS_DRAWING_BEFORE";
    if let Ok(text) = std::env::var(BEFORE) {
        *app.state::<Rescue>().lock() = serde_json::from_str(&text).unwrap_or_default();
        // Always safe on Windows.
        unsafe { std::env::remove_var(BEFORE) };
    }
    let restart = |app: &AppHandle| {
        if let Ok(text) = serde_json::to_string(&*app.state::<Rescue>().lock()) {
            unsafe { std::env::set_var(BEFORE, text) };
        }
        app.request_restart();
    };
    let Some(window) = app.get_webview_window("main") else { return };
    let app = app.clone();
    let _ = window.with_webview(move |webview| unsafe {
        let Ok(core) = webview.controller().CoreWebView2() else { return };
        let handler = ProcessFailedEventHandler::create(Box::new(move |_, details| {
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            if let Some(details) = details {
                details.ProcessFailedKind(&mut kind)?;
            }
            match kind {
                COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => bring_back(&app, reload),
                // The view itself is gone with it, so only a new start helps.
                COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => bring_back(&app, restart),
                // Everything else recovers by itself.
                _ => {}
            }
            Ok(())
        }));
        let mut token = Default::default();
        let _ = core.add_ProcessFailed(&handler, &mut token);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_artwork_opens_again_once_and_a_broken_interface_is_given_up() {
        let rescue = Rescue::default();
        let art = || Some(PathBuf::from("/絵"));
        let news = |rescue: &Rescue| rescue.lock().news.take();
        assert_eq!(news(&rescue), None);
        assert!(rescue.fall(1000, art(), true));
        assert_eq!(news(&rescue), Some(News { project: art(), working: true }));
        assert_eq!(news(&rescue), None);
        // The same artwork may have caused it.
        assert!(rescue.fall(1020, art(), false));
        assert_eq!(news(&rescue), Some(News { project: None, working: false }));
        assert!(rescue.fall(1030, None, false));
        assert!(!rescue.fall(1031, None, false));
        // Much later it is an accident again.
        assert!(rescue.fall(5000, art(), false));
        assert_eq!(news(&rescue), Some(News { project: art(), working: false }));
    }

    /// On Windows the app sometimes has to start anew, and must not do so forever.
    #[test]
    fn a_new_start_knows_what_happened_before() {
        let mut rescue = Rescue::default();
        for n in 1..=4 {
            assert_eq!(rescue.fall(1000 + n, Some("C:\\絵".into()), true), n <= 3);
            let text = serde_json::to_string(&*rescue.lock()).unwrap();
            rescue = Rescue(Mutex::new(serde_json::from_str(&text).unwrap()));
            assert_eq!(rescue.lock().news, Some(News { project: (n == 1).then(|| "C:\\絵".into()), working: true }));
        }
    }
}
