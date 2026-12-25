//! Pen pressure on macOS. WebKit reports tablets as a mouse without pressure,
//! so the app reads it from the system and forwards it to the canvas.

use tauri::AppHandle;

#[cfg(target_os = "macos")]
pub fn watch(app: &AppHandle) {
    use std::ptr::NonNull;

    use block2::RcBlock;
    use objc2_app_kit::{NSEvent, NSEventMask, NSEventSubtype, NSEventType, NSPointingDeviceType};
    use serde::Serialize;
    use tauri::Emitter;

    #[derive(Clone, Serialize)]
    struct Pen {
        /// False when the pen only came near or left.
        touching: bool,
        pressure: f32,
        x: f64,
        y: f64,
        eraser: bool,
    }

    // Without this the system drops the points between two frames.
    NSEvent::setMouseCoalescingEnabled(false);
    let app = app.clone();
    let eraser = std::cell::Cell::new(false);
    let handler = RcBlock::new(move |event: NonNull<NSEvent>| -> *mut NSEvent {
        let e = unsafe { event.as_ref() };
        let kind = e.r#type();
        if kind == NSEventType::TabletProximity {
            eraser.set(e.isEnteringProximity() && e.pointingDeviceType() == NSPointingDeviceType::Eraser);
            let _ = app.emit("pen", Pen { touching: false, pressure: 0.0, x: 0.0, y: 0.0, eraser: eraser.get() });
        } else if kind == NSEventType::TabletPoint || e.subtype() == NSEventSubtype::TabletPoint {
            let tilt = e.tilt();
            let _ = app.emit("pen", Pen { touching: true, pressure: e.pressure(), x: tilt.x, y: tilt.y, eraser: eraser.get() });
        }
        event.as_ptr()
    });
    let mask = NSEventMask::TabletPoint
        | NSEventMask::TabletProximity
        | NSEventMask::LeftMouseDown
        | NSEventMask::LeftMouseDragged
        | NSEventMask::LeftMouseUp;
    // The monitor lives as long as the app.
    let monitor = unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(mask, &handler) };
    std::mem::forget(monitor);
}

#[cfg(not(target_os = "macos"))]
pub fn watch(_: &AppHandle) {}
