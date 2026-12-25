//! The Python drawing engine of the skill: preparation and commands such as export.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, State, ipc::Channel};
use tokio::io::{AsyncBufReadExt, BufReader};

use crate::{
    error::{Failure, Result},
    paths, settings, shell,
};

const UV_VERSION: &str = "0.8.22";

/// Verified standalone builds, the same ones the skill installs by itself.
fn uv_release() -> Option<(&'static str, &'static str)> {
    Some(match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => ("aarch64-apple-darwin", "3f61099e261e449527141dbf125629fab33ad696468c8c90cebbac40185a306c"),
        ("macos", "x86_64") => ("x86_64-apple-darwin", "76638fdcfa91357858771551a1c88de1f7c3b270b33ab1866f8a0618d9e442d8"),
        ("linux", "aarch64") => ("aarch64-unknown-linux-gnu", "726b72a137fda33565143325f7d31c42cd30ff9ccdf067e00d124d37b4081cb2"),
        ("linux", "x86_64") => ("x86_64-unknown-linux-gnu", "741ff1f5742c5a4a25d2f829e8395355e43f7a5ae2ebc6368e9ae2df0efb69cf"),
        ("windows", "x86_64") => ("x86_64-pc-windows-msvc", "5049375aa2a5162f132b2c1cb992e25d42d47d934cab8c174dbe6f60973dcc12"),
        _ => return None,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum EngineEvent {
    Step { text: String },
    Progress { value: f64, text: Option<String> },
    Line { text: String },
}

pub fn skill(app: &AppHandle) -> Result<PathBuf> {
    if let Some(path) = settings::current(app).skill
        && path.join("scripts/main.py").is_file()
    {
        return Ok(path);
    }
    Ok(paths::resource(app, "skill")?.join("lets-drawing"))
}

/// One environment per list of dependencies, so an updated skill gets its own.
fn environment(app: &AppHandle) -> Result<(PathBuf, PathBuf)> {
    let requirements = skill(app)?.join("scripts/requirements.txt");
    let bytes = std::fs::read(&requirements).map_err(|e| Failure::with("描画エンジンの部品が見つかりません", e))?;
    let digest = Sha256::digest(&bytes).iter().take(6).map(|b| format!("{b:02x}")).collect::<String>();
    Ok((paths::data(app)?.join("engine").join(format!("python-{digest}")), requirements))
}

pub fn python_in(venv: &Path) -> PathBuf {
    if cfg!(windows) { venv.join("Scripts/python.exe") } else { venv.join("bin/python") }
}

pub fn ready(app: &AppHandle) -> bool {
    environment(app).is_ok_and(|(venv, _)| venv.join(".ready").is_file() && python_in(&venv).exists())
}

async fn uv(app: &AppHandle, events: &Channel<EngineEvent>) -> Result<PathBuf> {
    if let Some(found) = shell::find("uv").await {
        return Ok(found);
    }
    let (target, expected) = uv_release().ok_or_else(|| Failure::new("このパソコンの種類には、まだ対応していません"))?;
    let name = if cfg!(windows) { "uv.exe" } else { "uv" };
    let binary = paths::data(app)?.join("engine").join(format!("uv-{UV_VERSION}")).join(name);
    if binary.is_file() {
        return Ok(binary);
    }
    let _ = events.send(EngineEvent::Step { text: "準備に使う道具をダウンロードしています".into() });
    let extension = if cfg!(windows) { "zip" } else { "tar.gz" };
    let url = format!("https://github.com/astral-sh/uv/releases/download/{UV_VERSION}/uv-{target}.{extension}");
    let bytes = reqwest::get(&url).await?.error_for_status()?.bytes().await?;
    let digest = Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect::<String>();
    if digest != expected {
        return Err(Failure::with("ダウンロードしたファイルが正しくありませんでした", "checksum mismatch"));
    }
    let content = unpack(&bytes, name)?;
    paths::write_atomic(&binary, &content)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o755))?;
    }
    Ok(binary)
}

fn unpack(bytes: &[u8], name: &str) -> anyhow::Result<Vec<u8>> {
    use std::io::Read;
    let mut content = Vec::new();
    if cfg!(windows) {
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes))?;
        archive.by_name(name)?.read_to_end(&mut content)?;
        return Ok(content);
    }
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(bytes));
    for entry in archive.entries()? {
        let mut entry = entry?;
        if entry.path()?.file_name().is_some_and(|n| n == name) {
            entry.read_to_end(&mut content)?;
            return Ok(content);
        }
    }
    anyhow::bail!("{name} is missing in the archive")
}

/// Create the Python environment on first use. Safe to call again at any time.
#[tauri::command]
pub async fn engine_prepare(app: AppHandle, events: Channel<EngineEvent>) -> Result<()> {
    static BUSY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = BUSY.lock().await;
    if ready(&app) {
        write_shim(&app)?;
        return Ok(());
    }
    let uv = uv(&app, &events).await?;
    let (venv, requirements) = environment(&app)?;
    if venv.exists() {
        std::fs::remove_dir_all(&venv)?;
    }
    let step = |text: &str| events.send(EngineEvent::Step { text: text.into() });
    let _ = step("Python を用意しています");
    let place = paths::plain(&venv);
    run_uv(&uv, &["venv", "--quiet", "--python", "3.12", "--no-project", &place], &events).await?;
    let _ = step("筆と紙の部品をそろえています");
    let python = paths::plain(&python_in(&venv));
    let list = paths::plain(&requirements);
    // Building a part from its source would take hours, so only finished ones count.
    let mut install = vec!["pip", "install", "--only-binary", ":all:", "--python", &python, "-r", &list];
    let older = paths::data(&app)?.join("engine/older-macos.txt");
    let instead = paths::plain(&older);
    if macos_version().await.is_some_and(|major| major < 15) {
        paths::write_atomic(&older, OLDER_MACOS.as_bytes())?;
        install.extend(["--override", &instead]);
    }
    run_uv(&uv, &install, &events).await?;
    let _ = step("試し描きをしています");
    let check = shell::capture(
        &python_in(&venv),
        &["-I", "-c", "import skia, cv2, numpy, PIL, psd_tools, fontTools, imageio_ffmpeg; imageio_ffmpeg.get_ffmpeg_exe(); print('ok')"],
        Duration::from_secs(120),
    )
    .await;
    match check {
        Some((true, _)) => {}
        Some((false, detail)) => return Err(Failure::with("描画エンジンを起動できませんでした", detail)),
        None => return Err(Failure::new("描画エンジンの起動に時間がかかりすぎています")),
    }
    std::fs::write(venv.join(".ready"), UV_VERSION)?;
    write_shim(&app)
}

/// The OpenCV of the skill is only built for macOS 15 and later. The one before
/// it runs on macOS 14 and gives the same results.
const OLDER_MACOS: &str = "opencv-contrib-python-headless<5.1\n";

async fn macos_version() -> Option<u32> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    let (_, text) = shell::capture(Path::new("/usr/bin/sw_vers"), &["-productVersion"], Duration::from_secs(5)).await?;
    major(&text)
}

fn major(version: &str) -> Option<u32> {
    version.trim().split('.').next()?.parse().ok()
}

async fn run_uv(uv: &Path, args: &[&str], events: &Channel<EngineEvent>) -> Result<()> {
    let mut command = shell::command(uv).await;
    command.args(args).stdout(std::process::Stdio::null());
    let mut child = command.spawn()?;
    let mut lines = BufReader::new(child.stderr.take().expect("piped")).lines();
    let mut tail = Vec::new();
    while let Some(line) = lines.next_line().await? {
        let _ = events.send(EngineEvent::Line { text: line.clone() });
        tail.push(line);
        if tail.len() > 12 {
            tail.remove(0);
        }
    }
    if child.wait().await?.success() {
        return Ok(());
    }
    Err(Failure::with("描画エンジンを用意できませんでした。ネットの接続を確かめて、もう一度お試しください", tail.join("\n")))
}

/// Settings that people make for a Python of their own. This one would load the wrong parts.
const FOREIGN: [&str; 3] = ["PYTHONHOME", "PYTHONPATH", "PYTHONSAFEPATH"];

pub fn shim_dir(app: &AppHandle) -> Result<PathBuf> {
    Ok(paths::data(app)?.join("bin"))
}

/// Where Python and the engine are, as the `drawing` command of Windows needs them.
pub fn shim_env(app: &AppHandle) -> Result<[(&'static str, String); 2]> {
    let (venv, _) = environment(app)?;
    let script = paths::resource(app, "engine")?.join("studio.py");
    Ok([("STUDIO_PYTHON", paths::plain(&python_in(&venv))), ("STUDIO_ENGINE", paths::plain(&script))])
}

/// Agents call the engine as `drawing`, without knowing where Python is. The app
/// may have moved since the last time, so this is written before every use.
pub fn write_shim(app: &AppHandle) -> Result<()> {
    let [(_, python), (_, script)] = shim_env(app)?;
    let folder = shim_dir(app)?;
    let quoted = |s: &str| format!("'{}'", s.replace('\\', "/").replace('\'', "'\\''"));
    let unix = format!("#!/bin/sh\nunset {}\nexec {} -B {} \"$@\"\n", FOREIGN.join(" "), quoted(&python), quoted(&script));
    paths::write_atomic(&folder.join("drawing"), unix.as_bytes())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(folder.join("drawing"), std::fs::Permissions::from_mode(0o755))?;
    }
    if cfg!(windows) {
        // Batch files are read in the code page of the system, so a folder named
        // in Japanese must not be written into them.
        let unset = FOREIGN.map(|name| format!("set {name}=\r\n")).concat();
        let batch = format!("@echo off\r\nsetlocal\r\n{unset}\"%STUDIO_PYTHON%\" -B \"%STUDIO_ENGINE%\" %*\r\n");
        paths::write_atomic(&folder.join("drawing.cmd"), batch.as_bytes())?;
    }
    Ok(())
}

#[derive(Default)]
pub struct Jobs(Mutex<HashMap<String, u32>>);

/// Run one command of the engine inside an artwork folder.
#[tauri::command]
pub async fn engine_run(
    app: AppHandle,
    jobs: State<'_, Jobs>,
    id: String,
    project: PathBuf,
    args: Vec<String>,
    events: Channel<EngineEvent>,
) -> Result<String> {
    if !ready(&app) {
        return Err(Failure::new("先に描画エンジンの準備をしてください"));
    }
    let (venv, _) = environment(&app)?;
    let mut command = shell::command(python_in(&venv)).await;
    command
        .arg("-B")
        .arg(paths::resource(&app, "engine")?.join("studio.py"))
        .args(&args)
        .current_dir(&project)
        .env("STUDIO_PROJECT", &project)
        .env("STUDIO_SKILL", skill(&app)?)
        .env("STUDIO_PROGRESS", "1")
        .env("PYTHONIOENCODING", "utf-8");
    for name in FOREIGN {
        command.env_remove(name);
    }
    let mut child = command.spawn()?;
    let pid = child.id().unwrap_or_default();
    jobs.0.lock().unwrap_or_else(|e| e.into_inner()).insert(id.clone(), pid);

    let errors = shell::tail(child.stderr.take());
    let mut lines = BufReader::new(child.stdout.take().expect("piped")).lines();
    let mut output = Vec::new();
    while let Some(line) = lines.next_line().await? {
        match line.strip_prefix('@').and_then(|j| serde_json::from_str::<serde_json::Value>(j).ok()) {
            Some(json) => {
                let value = json["progress"].as_f64().unwrap_or_default();
                let text = json["text"].as_str().map(str::to_owned);
                let _ = events.send(EngineEvent::Progress { value, text });
            }
            None => output.push(line),
        }
    }
    let status = child.wait().await?;
    let stopped = jobs.0.lock().unwrap_or_else(|e| e.into_inner()).remove(&id).is_none();
    let errors = errors.await.unwrap_or_default();
    if status.success() {
        Ok(output.join("\n"))
    } else if stopped {
        Err(Failure::new("中止しました"))
    } else {
        Err(Failure::with("書き出しの途中で止まりました", errors))
    }
}

#[tauri::command]
pub fn engine_cancel(jobs: State<Jobs>, id: String) {
    if let Some(pid) = jobs.0.lock().unwrap_or_else(|e| e.into_inner()).remove(&id) {
        shell::stop_tree(pid);
    }
}

pub fn stop_all(app: &AppHandle) {
    for (_, pid) in app.state::<Jobs>().0.lock().unwrap_or_else(|e| e.into_inner()).drain() {
        shell::stop_tree(pid);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_are_read_from_the_system() {
        assert_eq!(major("14.7.2\n"), Some(14));
        assert_eq!(major("26.2"), Some(26));
        assert_eq!(major(""), None);
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn this_mac_has_a_version() {
        assert!(macos_version().await.unwrap() >= 14);
    }
}
