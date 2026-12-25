//! Artwork folders: creation, files, and change notifications.

use std::{
    collections::{HashMap, HashSet},
    path::{Component, Path, PathBuf},
    sync::Mutex,
    time::{Duration, UNIX_EPOCH},
};

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{
    AppHandle, Manager, State,
    ipc::{Channel, InvokeBody, Request, Response},
};

use crate::{
    engine,
    error::{Failure, Result},
    images, paths, settings,
};

pub const STATE: &str = ".studio/project.json";

#[derive(Default)]
pub struct Opened {
    roots: Mutex<HashSet<PathBuf>>,
    watchers: Mutex<HashMap<PathBuf, RecommendedWatcher>>,
}

impl Opened {
    /// The interface shows one artwork at a time.
    pub fn any(&self) -> Option<PathBuf> {
        self.roots.lock().unwrap_or_else(|e| e.into_inner()).iter().next().cloned()
    }

    pub fn contains(&self, project: &Path) -> bool {
        self.roots.lock().unwrap_or_else(|e| e.into_inner()).contains(project)
    }

    /// Resolve a path inside an opened artwork. Anything else is refused.
    fn resolve(&self, project: &Path, relative: &str) -> Result<PathBuf> {
        let relative = Path::new(relative);
        let plain = relative.components().all(|c| matches!(c, Component::Normal(_) | Component::CurDir));
        if !plain || !self.contains(project) {
            return Err(Failure::with("作品フォルダの外のファイルは扱えません", relative.display()));
        }
        Ok(project.join(relative))
    }
}

#[derive(Debug, Serialize)]
pub struct Summary {
    path: PathBuf,
    updated: u64,
    /// Content of project.json, which belongs to the interface.
    state: Option<serde_json::Value>,
    /// The picture that stands for the artwork, as far as it exists.
    cover: Option<&'static str>,
}

fn modified(path: &Path) -> u64 {
    path.metadata()
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as u64)
}

fn summary(path: PathBuf) -> Option<Summary> {
    let file = path.join(STATE);
    let bytes = std::fs::read(&file).ok()?;
    Some(Summary {
        updated: modified(&file),
        state: serde_json::from_slice(&bytes).ok(),
        cover: [".studio/thumbnail.png", "concept/flat.png", "concept/A.png"].into_iter().find(|f| path.join(f).is_file()),
        path,
    })
}

#[tauri::command]
pub async fn library_list(app: AppHandle, opened: State<'_, Opened>) -> Result<Vec<Summary>> {
    let library = settings::current(&app).library;
    let mut found: Vec<Summary> = std::fs::read_dir(&library)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| summary(entry.path()))
        .collect();
    found.sort_by_key(|s| std::cmp::Reverse(s.updated));
    // Thumbnails on the home screen are read through the same guarded commands.
    opened.roots.lock().unwrap_or_else(|e| e.into_inner()).extend(found.iter().map(|s| s.path.clone()));
    Ok(found)
}

fn folder_name(title: &str) -> String {
    let safe: String = title
        .trim()
        .chars()
        .map(|c| if c.is_control() || "/\\:*?\"<>|".contains(c) { ' ' } else { c })
        .take(48)
        .collect();
    let safe = safe.trim().trim_matches('.').trim();
    if safe.is_empty() { "新しい絵".into() } else { safe.into() }
}

fn install_skill(app: &AppHandle, project: &Path) -> Result<()> {
    let source = engine::skill(app)?;
    // Claude Code and Codex look for skills in different places.
    for place in [".claude/skills", ".agents/skills"] {
        let target = project.join(place).join("lets-drawing");
        if target.exists() {
            std::fs::remove_dir_all(&target)?;
        }
        paths::copy_dir(&source, &target)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn project_create(app: AppHandle, opened: State<'_, Opened>, title: String) -> Result<PathBuf> {
    let library = settings::current(&app).library;
    std::fs::create_dir_all(&library).map_err(|e| Failure::with("作品の保存先を作れませんでした", e))?;
    let name = folder_name(&title);
    let path = (1..)
        .map(|n| library.join(if n == 1 { name.clone() } else { format!("{name} {n}") }))
        .find(|p| !p.exists())
        .expect("unbounded");
    for folder in [".studio", "setting", "concept", "ink", "review", "final"] {
        std::fs::create_dir_all(path.join(folder))?;
    }
    install_skill(&app, &path)?;
    let path = dunce::canonicalize(path)?;
    opened.roots.lock().unwrap_or_else(|e| e.into_inner()).insert(path.clone());
    Ok(path)
}

/// Start serving an artwork folder and return its saved state.
#[tauri::command]
pub async fn project_open(app: AppHandle, opened: State<'_, Opened>, path: PathBuf) -> Result<Summary> {
    let path = dunce::canonicalize(path).map_err(|e| Failure::with("作品フォルダが見つかりません", e))?;
    let found = summary(path.clone()).ok_or_else(|| Failure::new("このフォルダはアプリの作品ではありません"))?;
    if !path.join(".claude/skills/lets-drawing/SKILL.md").is_file() {
        install_skill(&app, &path)?;
    }
    opened.roots.lock().unwrap_or_else(|e| e.into_inner()).insert(path);
    Ok(found)
}

#[tauri::command]
pub async fn project_read(opened: State<'_, Opened>, project: PathBuf, path: String) -> Result<Response> {
    let file = opened.resolve(&project, &path)?;
    let bytes = tokio::fs::read(&file).await.map_err(|e| Failure::with("ファイルを読めませんでした", format!("{path}: {e}")))?;
    Ok(Response::new(bytes))
}

/// Save bytes sent as the raw request body, with the target in the headers.
#[tauri::command]
pub async fn project_write(opened: State<'_, Opened>, request: Request<'_>) -> Result<()> {
    let header = |name: &str| -> Result<String> {
        let value = request.headers().get(name).and_then(|v| v.to_str().ok()).unwrap_or_default();
        Ok(percent_decode(value))
    };
    let file = opened.resolve(Path::new(&header("x-project")?), &header("x-path")?)?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(Failure::new("保存する内容がありません"));
    };
    paths::write_atomic(&file, bytes).map_err(|e| Failure::with("保存できませんでした。空き容量を確かめてください", e))
}

/// Header values are ASCII, so the interface sends them percent-encoded.
fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = (bytes[i] == b'%').then(|| text.get(i + 1..i + 3)).flatten();
        if let Some(value) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
            out.push(value);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[derive(Debug, Serialize)]
pub struct Entry {
    path: String,
    size: u64,
    modified: u64,
}

#[tauri::command]
pub async fn project_files(opened: State<'_, Opened>, project: PathBuf, folder: String) -> Result<Vec<Entry>> {
    let start = opened.resolve(&project, &folder)?;
    let mut found = Vec::new();
    let mut open = vec![start];
    while let Some(folder) = open.pop() {
        for entry in std::fs::read_dir(&folder).into_iter().flatten().flatten() {
            let path = entry.path();
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_dir() {
                open.push(path);
            } else if let Ok(relative) = path.strip_prefix(&project)
                && !entry.file_name().to_string_lossy().starts_with('.')
            {
                let size = entry.metadata().map_or(0, |m| m.len());
                found.push(Entry { path: slashes(relative), size, modified: modified(&path) });
            }
        }
        if found.len() > 5000 {
            break;
        }
    }
    found.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(found)
}

fn slashes(path: &Path) -> String {
    path.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/")
}

/// Copy files chosen by the person into the artwork and return their new places.
#[tauri::command]
pub async fn project_import(opened: State<'_, Opened>, project: PathBuf, sources: Vec<PathBuf>, folder: String) -> Result<Vec<String>> {
    let target = opened.resolve(&project, &folder)?;
    std::fs::create_dir_all(&target)?;
    let mut added = Vec::new();
    for source in sources {
        let stem = source.file_stem().unwrap_or_default().to_string_lossy().into_owned();
        let extension = source.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
        let file = (1..)
            .map(|n| target.join(if n == 1 { format!("{stem}{extension}") } else { format!("{stem}-{n}{extension}") }))
            .find(|p| !p.exists())
            .expect("unbounded");
        std::fs::copy(&source, &file).map_err(|e| Failure::with(format!("{} を読み込めませんでした", source.display()), e))?;
        added.push(slashes(file.strip_prefix(&project).unwrap_or(&file)));
    }
    Ok(added)
}

/// Copy a finished file to a place the person picked in a save dialog.
#[tauri::command]
pub async fn project_save_as(opened: State<'_, Opened>, project: PathBuf, path: String, target: PathBuf) -> Result<()> {
    let file = opened.resolve(&project, &path)?;
    copy_to(&file, &target).map_err(|e| Failure::with("保存できませんでした", e))
}

/// Copying a file onto itself would empty it first.
fn copy_to(file: &Path, target: &Path) -> std::io::Result<()> {
    if dunce::canonicalize(target).ok() == Some(dunce::canonicalize(file)?) {
        return Ok(());
    }
    std::fs::copy(file, target).map(|_| ())
}

#[tauri::command]
pub async fn project_trash(opened: State<'_, Opened>, project: PathBuf) -> Result<()> {
    if !opened.contains(&project) || !project.join(STATE).is_file() {
        return Err(Failure::new("このフォルダはアプリの作品ではありません"));
    }
    trash::delete(&project).map_err(|e| Failure::with("ゴミ箱に入れられませんでした", e))?;
    opened.roots.lock().unwrap_or_else(|e| e.into_inner()).remove(&project);
    Ok(())
}

/// Report changed files, and answer image requests while the artwork is open.
#[tauri::command]
pub async fn project_watch(app: AppHandle, opened: State<'_, Opened>, project: PathBuf, changes: Channel<Vec<String>>) -> Result<()> {
    if !opened.contains(&project) {
        return Err(Failure::new("作品が開かれていません"));
    }
    let (sender, mut receiver) = tokio::sync::mpsc::unbounded_channel::<PathBuf>();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        if let Ok(event) = event
            && !event.kind.is_access()
        {
            for path in event.paths {
                let _ = sender.send(path);
            }
        }
    })?;
    watcher.watch(&project, RecursiveMode::Recursive)?;
    opened.watchers.lock().unwrap_or_else(|e| e.into_inner()).insert(project.clone(), watcher);

    let root = project.clone();
    tauri::async_runtime::spawn(async move {
        while let Some(first) = receiver.recv().await {
            let mut batch = HashSet::from([first]);
            // Files are written in bursts. Wait until a burst is over.
            while let Ok(Some(path)) = tokio::time::timeout(Duration::from_millis(120), receiver.recv()).await {
                batch.insert(path);
            }
            let mut names: Vec<String> = batch
                .iter()
                .filter_map(|p| p.strip_prefix(&root).ok())
                .filter(|p| !p.file_name().is_some_and(|n| n.to_string_lossy().starts_with('.')))
                .map(slashes)
                .filter(|p| !p.starts_with(".studio/logs/") && !p.starts_with(".studio/requests/"))
                .collect();
            names.sort();
            if !names.is_empty() && changes.send(names).is_err() {
                break;
            }
        }
    });
    images::serve(app, project);
    Ok(())
}

#[tauri::command]
pub fn project_close(opened: State<Opened>, project: PathBuf) {
    opened.watchers.lock().unwrap_or_else(|e| e.into_inner()).remove(&project);
}

pub fn close_all(app: &AppHandle) {
    if let Some(opened) = app.try_state::<Opened>() {
        opened.watchers.lock().unwrap_or_else(|e| e.into_inner()).clear();
    }
}

pub fn is_watched(opened: &Opened, project: &Path) -> bool {
    opened.watchers.lock().unwrap_or_else(|e| e.into_inner()).contains_key(project)
}

/// Read a file the person picked, for importing earlier drawings.
#[tauri::command]
pub async fn read_picked(path: PathBuf) -> Result<Response> {
    let size = path.metadata()?.len();
    if size > 512 * 1024 * 1024 {
        return Err(Failure::new("ファイルが大きすぎます"));
    }
    Ok(Response::new(tokio::fs::read(path).await?))
}

/// The example drawing shipped with the app.
#[tauri::command]
pub async fn read_sample(app: AppHandle) -> Result<Response> {
    let file = paths::resource(&app, "samples")?.join("demo/history.json");
    Ok(Response::new(tokio::fs::read(file).await.map_err(|e| Failure::with("見本を開けませんでした", e))?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_safe_for_every_system() {
        assert_eq!(folder_name(" 花の庭: 手/を? "), "花の庭  手 を");
        assert_eq!(folder_name("..."), "新しい絵");
        assert_eq!(folder_name(""), "新しい絵");
    }

    #[test]
    fn paths_stay_inside_the_artwork() {
        let opened = Opened::default();
        let root = PathBuf::from("/art");
        assert!(opened.resolve(&root, "a.png").is_err());
        opened.roots.lock().unwrap().insert(root.clone());
        assert_eq!(opened.resolve(&root, "concept/A.png").unwrap(), root.join("concept/A.png"));
        assert!(opened.resolve(&root, "../secret").is_err());
        assert!(opened.resolve(&root, "/etc/passwd").is_err());
    }

    #[test]
    fn a_file_saved_onto_itself_stays_whole() {
        let folder = std::env::temp_dir().join(format!("保存 {}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(folder.join("export")).unwrap();
        let file = folder.join("export/絵.png");
        std::fs::write(&file, "絵").unwrap();
        copy_to(&file, &folder.join("export/../export/絵.png")).unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), "絵".as_bytes());
        copy_to(&file, &folder.join("別.png")).unwrap();
        assert_eq!(std::fs::read(folder.join("別.png")).unwrap(), "絵".as_bytes());
        assert!(copy_to(&folder.join("ない.png"), &file).is_err());
        assert_eq!(std::fs::read(&file).unwrap(), "絵".as_bytes());
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn headers_carry_japanese_paths() {
        assert_eq!(percent_decode("%E8%8A%B1/a%20b.png"), "花/a b.png");
        assert_eq!(percent_decode("100%"), "100%");
    }
}
