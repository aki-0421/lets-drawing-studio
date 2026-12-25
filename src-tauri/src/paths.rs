//! Where the app keeps its own files and the person's artworks.

use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager, path::BaseDirectory};

use crate::error::Result;

pub fn data(app: &AppHandle) -> Result<PathBuf> {
    let dir = match std::env::var_os("LETS_DRAWING_DATA") {
        Some(dir) => PathBuf::from(dir),
        // On Windows the other folder follows the person to every computer of a company.
        None => app.path().app_local_data_dir()?,
    };
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

pub fn default_library() -> PathBuf {
    let base = dirs::picture_dir().or_else(dirs::home_dir).unwrap_or_default();
    base.join("Lets Drawing")
}

/// Files shipped with the app. Development builds read them from the repository.
pub fn resource(app: &AppHandle, name: &str) -> Result<PathBuf> {
    #[cfg(debug_assertions)]
    {
        let repository = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
        let local = match name {
            "skill" => repository.join("skills"),
            other => repository.join(other),
        };
        if local.exists() {
            return Ok(dunce::canonicalize(local)?);
        }
    }
    Ok(app.path().resolve(name, BaseDirectory::Resource)?)
}

/// Resource paths on Windows can carry a prefix that many tools do not understand.
pub fn plain(path: &Path) -> String {
    dunce::simplified(path).to_string_lossy().into_owned()
}

/// Replace a file in one step so that readers never see half of it.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let folder = path.parent().unwrap_or(Path::new("."));
    std::fs::create_dir_all(folder)?;
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let temporary = folder.join(format!(".{name}.{}", uuid::Uuid::new_v4().simple()));
    std::fs::write(&temporary, bytes)?;
    replace(&temporary, path).inspect_err(|_| {
        let _ = std::fs::remove_file(&temporary);
    })
}

/// Windows refuses to replace a file while someone reads it, for example a virus
/// scanner. That is over in a moment.
fn replace(from: &Path, to: &Path) -> std::io::Result<()> {
    let mut tries = if cfg!(windows) { 20 } else { 0 };
    loop {
        match std::fs::rename(from, to) {
            Err(e) if tries > 0 && e.kind() == std::io::ErrorKind::PermissionDenied => {
                tries -= 1;
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
            result => return result,
        }
    }
}

pub fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let name = entry.file_name();
        if name == "__pycache__" || name == ".DS_Store" {
            continue;
        }
        let target = to.join(&name);
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else {
            std::fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_are_replaced_as_a_whole() {
        let folder = std::env::temp_dir().join(format!("絵 {}", uuid::Uuid::new_v4().simple()));
        let file = folder.join("作品.json");
        write_atomic(&file, b"one").unwrap();
        write_atomic(&file, b"two").unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"two");
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 1);
        std::fs::remove_dir_all(folder).unwrap();
    }

    /// Python opens files on Windows in a way that forbids replacing them meanwhile.
    #[cfg(windows)]
    #[test]
    fn a_reader_only_delays_the_replacement() {
        use std::os::windows::fs::OpenOptionsExt;
        let file = std::env::temp_dir().join(format!("{}.json", uuid::Uuid::new_v4().simple()));
        write_atomic(&file, b"one").unwrap();
        let reader = std::fs::OpenOptions::new().read(true).share_mode(1).open(&file).unwrap();
        let waiting = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(150));
            drop(reader);
        });
        write_atomic(&file, b"two").unwrap();
        waiting.join().unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"two");
        std::fs::remove_file(file).unwrap();
    }
}
