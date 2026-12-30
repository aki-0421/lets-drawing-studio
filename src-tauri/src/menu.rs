//! The menu bar. Items without a native action are forwarded to the interface.

use std::{
    sync::Mutex,
    time::{Duration, Instant},
};

use tauri::{
    AppHandle, Emitter, Manager, Runtime, State,
    menu::{AboutMetadata, Menu, MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder},
};

const UPDATE: &str = "新しいバージョンを確かめる…";

pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let item = |id: &str, label: &str, key: Option<&str>| {
        let builder = MenuItemBuilder::with_id(id, label);
        match key {
            Some(key) => builder.accelerator(key).build(app),
            None => builder.build(app),
        }
    };
    let name = "Let's Drawing Studio";
    let mut menu = MenuBuilder::new(app);
    if cfg!(target_os = "macos") {
        let about = AboutMetadata { name: Some(name.into()), copyright: Some("© 2026 aki-0421, MPL-2.0".into()), ..Default::default() };
        let own = SubmenuBuilder::new(app, name)
            .item(&PredefinedMenuItem::about(app, Some(&format!("{name} について")), Some(about))?)
            .item(&item("update", UPDATE, None)?)
            .separator()
            .item(&item("settings", "設定…", Some("CmdOrCtrl+,"))?)
            .separator()
            .item(&PredefinedMenuItem::hide(app, Some(&format!("{name} を隠す")))?)
            .item(&PredefinedMenuItem::hide_others(app, Some("ほかを隠す"))?)
            .separator()
            .item(&item("quit", &format!("{name} を終了"), Some("CmdOrCtrl+Q"))?)
            .build()?;
        menu = menu.item(&own);
    }
    let mut file = SubmenuBuilder::new(app, "ファイル")
        .item(&item("new", "新しい絵…", Some("CmdOrCtrl+N"))?)
        .item(&item("import", "以前の作品を読み込む…", Some("CmdOrCtrl+O"))?)
        .separator()
        .item(&item("home", "作品の一覧へ戻る", Some("CmdOrCtrl+Shift+H"))?)
        .separator()
        .item(&item("export", "書き出す…", Some("CmdOrCtrl+E"))?);
    if !cfg!(target_os = "macos") {
        file = file
            .separator()
            .item(&item("settings", "設定…", Some("CmdOrCtrl+,"))?)
            .item(&item("quit", "終了", Some("CmdOrCtrl+Q"))?);
    }
    // Undo goes through the interface because it also covers brush strokes.
    let edit = SubmenuBuilder::new(app, "編集")
        .item(&item("undo", "取り消す", Some("CmdOrCtrl+Z"))?)
        .item(&item("redo", "やり直す", Some("CmdOrCtrl+Shift+Z"))?)
        .separator()
        .item(&PredefinedMenuItem::cut(app, Some("カット"))?)
        .item(&PredefinedMenuItem::copy(app, Some("コピー"))?)
        .item(&PredefinedMenuItem::paste(app, Some("ペースト"))?)
        .item(&PredefinedMenuItem::select_all(app, Some("すべてを選択"))?)
        .build()?;
    let view = SubmenuBuilder::new(app, "表示")
        .item(&item("zoom-in", "拡大", Some("CmdOrCtrl+="))?)
        .item(&item("zoom-out", "縮小", Some("CmdOrCtrl+-"))?)
        .item(&item("zoom-fit", "全体を表示", Some("CmdOrCtrl+0"))?)
        .item(&item("zoom-actual", "原寸で表示", Some("CmdOrCtrl+1"))?)
        .separator()
        .item(&item("flip", "左右を反転して確認", None)?)
        .item(&item("panels", "パネルを隠す・出す", None)?)
        .separator()
        .item(&PredefinedMenuItem::fullscreen(app, Some("フルスクリーン"))?)
        .build()?;
    let window = SubmenuBuilder::new(app, "ウインドウ")
        .item(&PredefinedMenuItem::minimize(app, Some("しまう"))?)
        .item(&PredefinedMenuItem::close_window(app, Some("閉じる"))?)
        .build()?;
    let mut help = SubmenuBuilder::new(app, "ヘルプ")
        .item(&item("help", "使い方と困ったとき", None)?)
        .item(&item("shortcuts", "ショートカット一覧", None)?);
    if !cfg!(target_os = "macos") {
        help = help.separator().item(&item("update", UPDATE, None)?);
    }
    menu.item(&file.build()?).item(&edit).item(&view).item(&window).item(&help.build()?).build()
}

pub fn forward<R: Runtime>(app: &AppHandle<R>, id: &str) {
    if id == "quit" {
        leave(app);
    }
    let _ = app.emit("menu", id);
}

/// Since when the interface has not answered the wish to quit.
#[derive(Default)]
pub struct Leaving(Mutex<Option<Instant>>);

impl Leaving {
    /// Returns whether the interface has been silent since it was asked a moment ago.
    fn ask(&self, now: Instant) -> bool {
        let mut since = self.0.lock().unwrap_or_else(|e| e.into_inner());
        // Whether it answered long ago says nothing about now. It may have been starting then.
        let asked = since.filter(|t| now.duration_since(*t) < Duration::from_secs(10));
        *since = asked.or(Some(now));
        asked.is_some_and(|t| now.duration_since(t) > Duration::from_secs(1))
    }

    fn heard(&self) {
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

/// The interface saves the artwork before the app ends, and may ask the person
/// first. Only when it hangs, asking again ends the app without it.
pub fn leave<R: Runtime>(app: &AppHandle<R>) {
    if app.state::<Leaving>().ask(Instant::now()) {
        app.exit(0);
    }
}

/// The interface is alive and takes care of quitting.
#[tauri::command]
pub fn leave_heard(leaving: State<Leaving>) {
    leaving.heard();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_silent_interface_is_ended_by_force() {
        let (leaving, start) = (Leaving::default(), Instant::now());
        let after = |ms| start + Duration::from_millis(ms);
        // A key that is held down asks many times.
        assert!(!leaving.ask(start) && !leaving.ask(after(80)) && !leaving.ask(after(900)));
        leaving.heard();
        assert!(!leaving.ask(after(5000)));
        assert!(!leaving.ask(after(5500)));
        assert!(leaving.ask(after(7000)));
        // Asked while the app was starting, and again in earnest an hour later.
        assert!(!leaving.ask(after(3_600_000)));
        assert!(leaving.ask(after(3_602_000)));
    }
}
