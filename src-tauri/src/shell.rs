//! Find and run command line tools the way the person's own terminal would.

use std::{
    collections::VecDeque,
    ffi::{OsStr, OsString},
    path::{Path, PathBuf},
    process::Stdio,
    sync::LazyLock,
    time::Duration,
};

use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::{Child, ChildStderr, Command},
    sync::OnceCell,
    task::JoinHandle,
    time::timeout,
};

use crate::error::{Failure, Result};

/// An AppImage points this app to the libraries it brings along. Other programs
/// must not follow: Python would not start, and a browser could crash.
static BORROWED: LazyLock<Vec<(OsString, Option<OsString>)>> = LazyLock::new(|| {
    let Some(root) = std::env::var_os("APPDIR").map(PathBuf::from) else { return Vec::new() };
    let inside = std::env::current_exe().is_ok_and(|exe| exe.starts_with(root.canonicalize().as_ref().unwrap_or(&root)));
    if inside { given_back(std::env::vars_os(), &root) } else { Vec::new() }
});

/// What the variables were before the start script of an AppImage changed them. None stands for unset.
fn given_back(vars: impl IntoIterator<Item = (OsString, OsString)>, root: &Path) -> Vec<(OsString, Option<OsString>)> {
    const OWN: [&str; 6] = ["APPDIR", "APPIMAGE", "ARGV0", "GTK_THEME", "OWD", "PYTHONDONTWRITEBYTECODE"];
    let mut changes = Vec::new();
    for (name, value) in vars {
        if OWN.iter().any(|own| name == *own) {
            changes.push((name, None));
            continue;
        }
        let parts: Vec<PathBuf> = std::env::split_paths(&value).collect();
        if !parts.iter().any(|p| p.starts_with(root)) {
            continue;
        }
        let mut rest: Vec<PathBuf> = parts.into_iter().filter(|p| !p.starts_with(root) && !p.as_os_str().is_empty()).collect();
        // The start script puts this one in front as well.
        if name == "XDG_DATA_DIRS" && rest.first().is_some_and(|p| p == Path::new("/usr/share")) {
            rest.remove(0);
        }
        let rest = std::env::join_paths(rest).ok().filter(|r| !r.is_empty());
        changes.push((name, rest));
    }
    changes
}

/// A program with the surroundings it would have without this app.
pub fn outside(program: impl AsRef<OsStr>) -> Command {
    let mut command = Command::new(program);
    for (name, value) in BORROWED.iter() {
        match value {
            Some(value) => command.env(name, value),
            None => command.env_remove(name),
        };
    }
    // It also starts the app inside its own files, which cannot go away while someone is there.
    if let (false, Some(home)) = (BORROWED.is_empty(), dirs::home_dir()) {
        command.current_dir(home);
    }
    command
}

static SEARCH_PATH: OnceCell<String> = OnceCell::const_new();

/// Apps started from the desktop do not inherit the PATH of a login shell.
pub async fn search_path() -> &'static str {
    SEARCH_PATH
        .get_or_init(|| async {
            let mut parts: Vec<PathBuf> = Vec::new();
            if let Some(path) = login_path().await {
                parts.extend(std::env::split_paths(&path));
            }
            let own = BORROWED.iter().find(|(name, _)| name == "PATH");
            if let Some(path) = own.map_or_else(|| std::env::var_os("PATH"), |(_, path)| path.clone()) {
                parts.extend(std::env::split_paths(&path));
            }
            parts.extend(usual_places());
            let mut seen = std::collections::HashSet::new();
            parts.retain(|p| !p.as_os_str().is_empty() && seen.insert(p.clone()));
            std::env::join_paths(parts).map(|p| p.to_string_lossy().into_owned()).unwrap_or_default()
        })
        .await
}

#[cfg(unix)]
async fn login_path() -> Option<String> {
    let shell = std::env::var("SHELL").ok()?;
    let mut command = outside(shell);
    command
        .args(["-l", "-i", "-c", "printf '\\n__PATH__%s\\n' \"$PATH\""])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let output = timeout(Duration::from_secs(6), command.output()).await.ok()?.ok()?;
    let text = String::from_utf8_lossy(&output.stdout).into_owned();
    text.lines().rev().find_map(|l| l.strip_prefix("__PATH__")).map(str::to_owned)
}

#[cfg(not(unix))]
async fn login_path() -> Option<String> {
    None
}

fn usual_places() -> Vec<PathBuf> {
    let home = dirs::home_dir().unwrap_or_default();
    let mut places: Vec<PathBuf> = [
        ".local/bin", ".claude/local", ".claude/bin", ".codex/bin", ".bun/bin", ".volta/bin",
        ".npm-global/bin", ".cargo/bin", "AppData/Roaming/npm", "AppData/Local/Programs/claude",
        "AppData/Local/Programs/OpenAI/Codex/bin",
    ]
    .iter()
    .map(|p| home.join(p))
    .collect();
    if cfg!(unix) {
        places.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].map(PathBuf::from));
    }
    places
}

pub async fn find(program: &str) -> Option<PathBuf> {
    if program.contains(['/', '\\']) {
        let path = PathBuf::from(program);
        return path.is_file().then_some(path);
    }
    let cwd = dirs::home_dir().unwrap_or_default();
    which::which_in(program, Some(search_path().await), cwd).ok()
}

/// Prepare a child process that can be stopped together with its descendants.
pub async fn command(program: impl AsRef<OsStr>) -> Command {
    let mut command = outside(program);
    command
        .env("PATH", search_path().await)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    command.process_group(0);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

/// Run a line the way a person would type it in a terminal.
pub async fn line(text: &str) -> Command {
    #[cfg(windows)]
    {
        // The line reaches cmd unchanged. Escaping its quotes would break them.
        let mut command = command("cmd").await;
        command.raw_arg(format!("/S /C \"{text}\""));
        command
    }
    #[cfg(not(windows))]
    {
        let mut command = command("/bin/sh").await;
        command.args(["-c", text]);
        command
    }
}

/// Run a short command and return its trimmed output.
pub async fn capture(program: &Path, args: &[&str], limit: Duration) -> Option<(bool, String)> {
    let mut command = command(program).await;
    command.args(args);
    let output = timeout(limit, command.output()).await.ok()?.ok()?;
    let mut text = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    if text.is_empty() {
        text = String::from_utf8_lossy(&output.stderr).trim().to_owned();
    }
    Some((output.status.success(), text))
}

/// Collect the last lines a process prints about problems. Reading them all
/// matters even when nobody looks, because a full pipe would block the process.
pub fn tail(stderr: Option<ChildStderr>) -> JoinHandle<String> {
    tokio::spawn(async move {
        let Some(stderr) = stderr else { return String::new() };
        let mut reader = BufReader::new(stderr);
        let mut last = VecDeque::new();
        let mut line = Vec::new();
        while reader.read_until(b'\n', &mut line).await.is_ok_and(|n| n > 0) {
            last.push_back(String::from_utf8_lossy(&line).trim_end().to_owned());
            if last.len() > 40 {
                last.pop_front();
            }
            line.clear();
        }
        last.make_contiguous().join("\n").trim().to_owned()
    })
}

/// Ends a process tree when the work that needed it is given up.
pub struct Leash(Option<u32>);

impl Leash {
    pub fn on(child: &Child) -> Self {
        Self(child.id())
    }

    /// The process ended by itself.
    pub fn release(mut self) {
        self.0 = None;
    }
}

impl Drop for Leash {
    fn drop(&mut self) {
        if let Some(pid) = self.0 {
            stop_tree(pid);
        }
    }
}

/// Ask a process tree to end, and end it for certain after a moment.
pub fn stop_tree(pid: u32) {
    #[cfg(unix)]
    unsafe {
        let group = pid as libc::pid_t;
        libc::killpg(group, libc::SIGTERM);
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(3));
            libc::killpg(group, libc::SIGKILL);
        });
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .creation_flags(0x0800_0000)
            .spawn();
    }
}

/// Keep the computer from falling asleep while a long drawing is in progress.
pub fn stay_awake(pid: u32) {
    if cfg!(target_os = "macos") {
        let _ = Command::new("/usr/bin/caffeinate").args(["-i", "-w", &pid.to_string()]).spawn();
    }
}

/// Open the system terminal for a login that needs a person.
pub async fn in_terminal(line: &str) -> anyhow::Result<()> {
    const BEFORE: &str = "ブラウザが開きます。ログインが終わったら、この画面は閉じて大丈夫です。";
    let path = search_path().await;
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::PermissionsExt;
        let file = std::env::temp_dir().join(format!("lets-drawing-{}.command", uuid::Uuid::new_v4()));
        std::fs::write(&file, format!("#!/bin/sh\nexport PATH='{}'\nclear\necho '{BEFORE}'\necho\n{line}\n", path.replace('\'', "'\\''")))?;
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755))?;
        Command::new("/usr/bin/open").args(["-a", "Terminal"]).arg(&file).spawn()?;
    }
    #[cfg(target_os = "windows")]
    Command::new("cmd").args(["/C", "start", "cmd", "/K", &format!("echo {BEFORE}& echo.& {line}")]).env("PATH", path).spawn()?;
    #[cfg(target_os = "linux")]
    {
        // Every desktop has its own terminal. The first name exists on Debian and Ubuntu.
        let known = [("x-terminal-emulator", "-e"), ("ptyxis", "--"), ("kgx", "-e"), ("gnome-terminal", "--"), ("konsole", "-e"), ("xfce4-terminal", "-x"), ("xterm", "-e")];
        let mut found = None;
        for (name, flag) in known {
            if let Some(program) = find(name).await {
                found = Some((program, flag));
                break;
            }
        }
        let (program, flag) = found.ok_or_else(|| anyhow::anyhow!("ターミナルが見つかりません。ターミナルを開いて「{line}」を実行してください"))?;
        outside(program).args([flag, "sh", "-c", &format!("echo '{BEFORE}'; echo; {line}; read _")]).env("PATH", path).spawn()?;
    }
    Ok(())
}

/// Open a page in the browser.
#[tauri::command]
pub async fn open_link(url: String) -> Result<()> {
    if !url.starts_with("https://") {
        return Err(Failure::with("このリンクは開けません", url));
    }
    #[cfg(not(target_os = "linux"))]
    return Ok(tauri_plugin_opener::open_url(url, None::<&str>)?);
    #[cfg(target_os = "linux")]
    {
        for (name, first) in [("xdg-open", None), ("gio", Some("open"))] {
            let Some(program) = find(name).await else { continue };
            let mut command = outside(program);
            command.args(first).arg(&url).env("PATH", search_path().await);
            command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).process_group(0);
            let mut child = command.spawn()?;
            // It may turn into the browser itself and stay. Only a quick failure counts.
            if !matches!(timeout(Duration::from_secs(3), child.wait()).await, Ok(Ok(status)) if !status.success()) {
                return Ok(());
            }
        }
        Err(Failure::with(format!("ブラウザを開けませんでした。ブラウザで次のページを開いてください: {url}"), url))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Lines are typed in the settings as in a terminal, so quotes must arrive as they are.
    #[tokio::test]
    async fn a_line_keeps_its_quotes_and_variables() {
        let text = if cfg!(windows) { r#"echo "a  b" & echo %WORD%"# } else { r#"echo '"a  b"'; echo "$WORD""# };
        let output = line(text).await.env("WORD", "花 子").output().await.unwrap();
        let text = String::from_utf8_lossy(&output.stdout).replace('\r', "");
        assert!(text.starts_with("\"a  b\""), "{text:?}");
        assert!(output.status.success());
        if cfg!(unix) {
            assert_eq!(text, "\"a  b\"\n花 子\n");
        }
    }

    #[cfg(unix)]
    #[test]
    fn programs_outside_an_appimage_keep_their_surroundings() {
        let vars = [
            ("APPDIR", "/tmp/.mount_a"),
            ("ARGV0", "./app"),
            ("GTK_PATH", "/tmp/.mount_a//usr/lib/gtk-3.0"),
            ("GTK_THEME", "Adwaita:light"),
            ("HOME", "/home/hana"),
            ("LD_LIBRARY_PATH", "/tmp/.mount_a/usr/lib/:/tmp/.mount_a/usr/lib64/:/opt/cuda/lib"),
            ("PATH", "/tmp/.mount_a/usr/bin/:/usr/local/bin:/usr/bin"),
            ("PYTHONHOME", "/tmp/.mount_a/usr/"),
            ("PYTHONPATH", "/tmp/.mount_a/usr/share/pyshared/:"),
            ("XDG_DATA_DIRS", "/tmp/.mount_a/usr/share/:/tmp/.mount_a/usr/share:/usr/share:/var/lib/flatpak/exports/share:/usr/share"),
        ];
        let changes = given_back(vars.map(|(name, value)| (name.into(), value.into())), Path::new("/tmp/.mount_a"));
        let text: Vec<_> = changes.iter().map(|(name, value)| format!("{}={}", name.display(), value.as_ref().map_or("-".into(), |v| v.display().to_string()))).collect();
        let expected = [
            "APPDIR=-", "ARGV0=-", "GTK_PATH=-", "GTK_THEME=-", "LD_LIBRARY_PATH=/opt/cuda/lib", "PATH=/usr/local/bin:/usr/bin", "PYTHONHOME=-", "PYTHONPATH=-",
            "XDG_DATA_DIRS=/var/lib/flatpak/exports/share:/usr/share",
        ];
        assert_eq!(text, expected);
        // Without a value from the system the default applies again.
        let default = given_back([("XDG_DATA_DIRS".into(), "/tmp/.mount_a/usr/share:/usr/share:".into())], Path::new("/tmp/.mount_a"));
        assert_eq!(default, [("XDG_DATA_DIRS".into(), None)]);
    }

    #[tokio::test]
    async fn problems_are_kept_without_blocking_the_process() {
        let text = if cfg!(windows) { "for /L %i in (1,1,6000) do @echo line %i 1>&2" } else { "i=0; while [ $i -lt 6000 ]; do i=$((i+1)); echo line $i >&2; done" };
        let mut child = line(text).await.spawn().unwrap();
        let errors = tail(child.stderr.take());
        assert!(timeout(Duration::from_secs(60), child.wait()).await.is_ok());
        assert_eq!(errors.await.unwrap().lines().last().map(str::trim), Some("line 6000"));
    }

    #[tokio::test]
    async fn stopping_ends_the_whole_tree() {
        let text = if cfg!(windows) { "ping -n 60 127.0.0.1 > NUL & echo late" } else { "sleep 60 & sleep 60; echo late" };
        let mut child = line(text).await.spawn().unwrap();
        tokio::time::sleep(Duration::from_millis(400)).await;
        stop_tree(child.id().unwrap());
        let status = timeout(Duration::from_secs(15), child.wait()).await.expect("stopped").unwrap();
        assert!(!status.success());
    }
}
