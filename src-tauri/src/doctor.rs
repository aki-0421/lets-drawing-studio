//! Tell the person which tools are present and what is left to do.

use std::time::Duration;

use serde::Serialize;
use tauri::AppHandle;

use crate::{engine, error::Result, shell};

#[derive(Debug, Clone, Serialize)]
pub struct Tool {
    found: bool,
    path: Option<String>,
    version: Option<String>,
    /// None when the tool cannot tell.
    ready: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Report {
    claude: Tool,
    codex: Tool,
    engine: bool,
}

const LIMIT: Duration = Duration::from_secs(15);

async fn check(program: &str, status: &[&str], signed_in: fn(bool, &str) -> Option<bool>) -> Tool {
    let Some(path) = shell::find(program).await else {
        return Tool { found: false, path: None, version: None, ready: Some(false) };
    };
    let (version, state) = tokio::join!(
        shell::capture(&path, &["--version"], LIMIT),
        shell::capture(&path, status, LIMIT)
    );
    Tool {
        found: true,
        path: Some(path.to_string_lossy().into_owned()),
        version: version.map(|(_, text)| text.lines().next().unwrap_or_default().to_owned()),
        ready: state.and_then(|(ok, text)| signed_in(ok, &text)),
    }
}

#[tauri::command]
pub async fn doctor(app: AppHandle) -> Report {
    let (claude, codex) = tokio::join!(
        check("claude", &["auth", "status"], |ok, text| {
            serde_json::from_str::<serde_json::Value>(text)
                .ok()
                .and_then(|v| v["loggedIn"].as_bool())
                .or(ok.then_some(true))
        }),
        check("codex", &["login", "status"], |ok, text| {
            if text.contains("Not logged in") { Some(false) } else { ok.then_some(true) }
        })
    );
    Report { claude, codex, engine: engine::ready(&app) }
}

#[tauri::command]
pub async fn open_login(tool: String) -> Result<()> {
    let line = match tool.as_str() {
        "codex" => "codex login",
        _ => "claude auth login",
    };
    Ok(shell::in_terminal(line).await?)
}
