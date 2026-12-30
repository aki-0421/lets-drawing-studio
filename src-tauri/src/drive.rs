//! Lets a test operate the real window, in builds made with the `drive` feature.
//!
//! With LETS_DRAWING_DRIVE set to a folder, JavaScript written to `in.js` runs in
//! the page and its result is written to `out.json`. A name in `menu` chooses that
//! item of the menu bar. On macOS, `pen.json` holds a stroke of a graphics tablet
//! as [x, y, pressure] in page coordinates.

use std::{path::PathBuf, time::Duration};

use tauri::{AppHandle, Manager};

pub fn watch(app: &AppHandle) {
    let Some(folder) = std::env::var_os("LETS_DRAWING_DRIVE").map(PathBuf::from) else { return };
    // Apart from the rest, because the menu bar works even while the page hangs.
    let (menu, bar) = (app.clone(), folder.join("menu"));
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_millis(100)).await;
            if let Ok(id) = std::fs::read_to_string(&bar) {
                let _ = std::fs::remove_file(&bar);
                crate::menu::forward(&menu, id.trim());
            }
        }
    });
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_millis(100)).await;
            #[cfg(target_os = "macos")]
            if let Ok(text) = std::fs::read(folder.join("pen.json")) {
                let _ = std::fs::remove_file(folder.join("pen.json"));
                tablet::draw(&app, serde_json::from_slice(&text).unwrap_or_default()).await;
            }
            let file = folder.join("in.js");
            let Ok(code) = std::fs::read_to_string(&file) else { continue };
            let _ = std::fs::remove_file(&file);
            let Some(window) = app.get_webview_window("main") else { continue };
            let script = format!(
                "window.__drive = null; (async () => {{ {code} }})().then((v) => {{ window.__drive = {{ value: v ?? null }} }}, (e) => {{ window.__drive = {{ error: `${{e?.message ?? e}}\n${{e?.stack}}` }} }})"
            );
            let _ = window.eval(&script);
            for _ in 0..600 {
                tokio::time::sleep(Duration::from_millis(100)).await;
                let (sender, receiver) = tokio::sync::oneshot::channel();
                let sender = std::sync::Mutex::new(Some(sender));
                // A page that crashed or was loaded again knows nothing about the question.
                let look = "JSON.stringify(window.__drive === undefined ? { error: 'the page was loaded again' } : window.__drive)";
                let _ = window.eval_with_callback(look, move |text| {
                    if let Some(sender) = sender.lock().ok().and_then(|mut s| s.take()) {
                        let _ = sender.send(text);
                    }
                });
                let answer = receiver.await.unwrap_or_default();
                if answer.is_empty() || answer == "null" || answer == "\"null\"" {
                    continue;
                }
                let text = serde_json::from_str::<String>(&answer).unwrap_or(answer);
                let _ = std::fs::write(folder.join("out.tmp"), text);
                let _ = std::fs::rename(folder.join("out.tmp"), folder.join("out.json"));
                break;
            }
        }
    });
}

/// Sends the events a tablet driver would send, so that everything from the
/// system's event queue to the recorded stroke is part of the test.
#[cfg(target_os = "macos")]
mod tablet {
    use std::time::Duration;

    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSApplication, NSEvent, NSWindow};
    use objc2_core_foundation::CGPoint;
    use objc2_core_graphics::{CGEvent, CGEventField, CGEventType, CGMouseButton};
    use tauri::{AppHandle, Manager};

    unsafe extern "C" {
        fn CGEventSetWindowLocation(event: *const CGEvent, place: CGPoint);
    }

    pub async fn draw(app: &AppHandle, points: Vec<[f64; 3]>) {
        let Some(window) = app.get_webview_window("main") else { return };
        let _ = window.set_focus();
        tokio::time::sleep(Duration::from_millis(500)).await;
        let scale = window.scale_factor().unwrap_or(1.0);
        let origin = window.inner_position().unwrap_or_default().to_logical::<f64>(scale);
        let last = points.len().saturating_sub(1);
        for (i, [x, y, pressure]) in points.into_iter().enumerate() {
            let kind = match i {
                0 => CGEventType::LeftMouseDown,
                i if i == last => CGEventType::LeftMouseUp,
                _ => CGEventType::LeftMouseDragged,
            };
            let place = CGPoint::new(origin.x + x, origin.y + y);
            let target = window.clone();
            let _ = window.run_on_main_thread(move || post(&target, kind, place, CGPoint::new(x, y), pressure));
            tokio::time::sleep(Duration::from_millis(8)).await;
        }
    }

    fn post(window: &tauri::WebviewWindow, kind: CGEventType, place: CGPoint, inside: CGPoint, pressure: f64) {
        let Some(main) = MainThreadMarker::new() else { return };
        let Ok(handle) = window.ns_window() else { return };
        let number = unsafe { &*handle.cast::<NSWindow>() }.windowNumber() as i64;
        let Some(event) = CGEvent::new_mouse_event(None, kind, place, CGMouseButton::Left) else { return };
        let event = Some(&*event);
        CGEvent::set_integer_value_field(event, CGEventField::MouseEventClickState, 1);
        // The event comes from a tablet and carries its pressure.
        CGEvent::set_integer_value_field(event, CGEventField::MouseEventSubtype, 1);
        CGEvent::set_double_value_field(event, CGEventField::MouseEventPressure, pressure);
        CGEvent::set_double_value_field(event, CGEventField::TabletEventPointPressure, pressure);
        CGEvent::set_integer_value_field(event, CGEventField::MouseEventWindowUnderMousePointer, number);
        CGEvent::set_integer_value_field(event, CGEventField::MouseEventWindowUnderMousePointerThatCanHandleThisEvent, number);
        // The field in which the system itself notes the window of an event.
        CGEvent::set_integer_value_field(event, CGEventField(51), number);
        if let Some(event) = event {
            unsafe { CGEventSetWindowLocation(event, inside) };
        }
        if let Some(event) = event.and_then(NSEvent::eventWithCGEvent) {
            NSApplication::sharedApplication(main).postEvent_atStart(&event, false);
        }
    }
}
