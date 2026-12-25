//! WebKitGTK and the driver of NVIDIA cannot always share pictures. Windows then
//! stay blank on X11, and on Wayland the app ends as soon as it starts.
//! See https://v2.tauri.app/develop/debug/linux-graphics/

/// Settings that help, or that show that somebody already looks after it.
const KNOWN: [&str; 3] = ["__NV_DISABLE_EXPLICIT_SYNC", "WEBKIT_DISABLE_DMABUF_RENDERER", "WEBKIT_DISABLE_COMPOSITING_MODE"];

/// Has to run before anything else does, because it changes the environment.
#[cfg(target_os = "linux")]
pub fn prepare() {
    let nvidia = std::path::Path::new("/proc/driver/nvidia/version").exists();
    if let Some(name) = remedy(nvidia, |name| std::env::var(name).ok().filter(|v| !v.is_empty())) {
        // Safe, because no other thread exists yet that could read it.
        unsafe { std::env::set_var(name, "1") };
    }
}

fn remedy(nvidia: bool, setting: impl Fn(&str) -> Option<String>) -> Option<&'static str> {
    if !nvidia || KNOWN.iter().any(|name| setting(name).is_some()) {
        return None;
    }
    let forced = setting("GDK_BACKEND").is_some_and(|v| v.starts_with("x11"));
    let wayland = !forced && setting("WAYLAND_DISPLAY").is_some();
    // The first one keeps the fast path, but does not help on X11 and in Hyprland.
    let fast = wayland && setting("HYPRLAND_INSTANCE_SIGNATURE").is_none();
    Some(if fast { KNOWN[0] } else { KNOWN[1] })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with(nvidia: bool, settings: &[(&str, &str)]) -> Option<&'static str> {
        remedy(nvidia, |name| settings.iter().find(|(n, _)| *n == name).map(|(_, v)| v.to_string()))
    }

    #[test]
    fn only_nvidia_needs_help_and_the_person_has_the_last_word() {
        assert_eq!(with(false, &[("WAYLAND_DISPLAY", "wayland-0")]), None);
        assert_eq!(with(true, &[("WAYLAND_DISPLAY", "wayland-0")]), Some("__NV_DISABLE_EXPLICIT_SYNC"));
        assert_eq!(with(true, &[]), Some("WEBKIT_DISABLE_DMABUF_RENDERER"));
        assert_eq!(with(true, &[("WAYLAND_DISPLAY", "wayland-0"), ("GDK_BACKEND", "x11")]), Some("WEBKIT_DISABLE_DMABUF_RENDERER"));
        assert_eq!(with(true, &[("WAYLAND_DISPLAY", "wayland-1"), ("HYPRLAND_INSTANCE_SIGNATURE", "x")]), Some("WEBKIT_DISABLE_DMABUF_RENDERER"));
        assert_eq!(with(true, &[("WEBKIT_DISABLE_DMABUF_RENDERER", "0")]), None);
    }
}
