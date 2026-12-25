//! Puts Claude Code or Codex on the computer for people who have never used a
//! terminal. This runs the installers that Anthropic and OpenAI publish. Both check
//! what they download, need no administrator and stay within the person's folder.

use std::{path::Path, time::Duration};

use tokio::time::timeout;

use crate::{
    error::{Failure, Result},
    shell,
};

/// Where the installer of a tool is, and the name that people know it by.
fn installer(tool: &str) -> Option<(&'static str, &'static str)> {
    Some(match (tool, cfg!(windows)) {
        ("claude", false) => ("Claude", "https://claude.ai/install.sh"),
        ("claude", true) => ("Claude", "https://claude.ai/install.ps1"),
        ("codex", false) => ("Codex", "https://chatgpt.com/codex/install.sh"),
        ("codex", true) => ("Codex", "https://chatgpt.com/codex/install.ps1"),
        _ => return None,
    })
}

#[tauri::command]
pub async fn install_tool(tool: String) -> Result<()> {
    static BUSY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = BUSY.lock().await;
    let (name, url) = installer(&tool).ok_or_else(|| Failure::with("これはインストールできません", &tool))?;
    install(&tool, url)
        .await
        .map_err(|e| Failure::with(format!("{name} をインストールできませんでした。ネットの接続を確かめて、もう一度お試しください"), format!("{e:#}")))
}

async fn install(tool: &str, url: &str) -> anyhow::Result<()> {
    let script = reqwest::get(url).await?.error_for_status()?.bytes().await?;
    // Behind a login page of a network, anything may answer.
    anyhow::ensure!(!script.trim_ascii_start().starts_with(b"<"), "{url} did not answer with a script");
    let kind = if cfg!(windows) { "ps1" } else { "sh" };
    let file = std::env::temp_dir().join(format!("lets-drawing-{}.{kind}", uuid::Uuid::new_v4()));
    std::fs::write(&file, &script)?;
    let result = run(tool, &file).await;
    let _ = std::fs::remove_file(&file);
    result?;
    anyhow::ensure!(shell::find(tool).await.is_some(), "{tool} is not where it should be");
    Ok(())
}

async fn run(tool: &str, script: &Path) -> anyhow::Result<()> {
    let mut command = if cfg!(windows) {
        let mut command = shell::command("powershell").await;
        command.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"]);
        // The installers count on the programs of Windows. Git brings a tar that cannot read its paths.
        let windows = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
        let first = std::iter::once(Path::new(&windows).join("System32"));
        command.env("PATH", std::env::join_paths(first.chain(std::env::split_paths(shell::search_path().await)))?);
        command
    } else {
        shell::command(if tool == "claude" { "bash" } else { "sh" }).await
    };
    // Codex asks whether to start right away otherwise.
    command.arg(script).env("CODEX_NON_INTERACTIVE", "1");
    let output = timeout(Duration::from_secs(20 * 60), command.output()).await??;
    let text = |bytes: &[u8]| String::from_utf8_lossy(bytes).trim().to_owned();
    anyhow::ensure!(output.status.success(), "{}\n{}", text(&output.stdout), text(&output.stderr));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Changes the computer it runs on, so only the checks on GitHub ask for it.
    #[tokio::test]
    #[ignore = "installs Claude Code and Codex for real"]
    async fn both_tools_can_be_installed_and_started() {
        for tool in ["claude", "codex"] {
            install_tool(tool.into()).await.unwrap_or_else(|e| panic!("{}: {:?}", e.message, e.detail));
            let program = shell::find(tool).await.unwrap();
            let (works, version) = shell::capture(&program, &["--version"], Duration::from_secs(60)).await.unwrap();
            assert!(works, "{tool} at {}: {version}", program.display());
            println!("{tool} at {}: {version}", program.display());
        }
    }

    #[tokio::test]
    async fn a_page_of_the_network_is_not_run_as_a_script() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/install.sh", server.local_addr().unwrap());
        tokio::spawn(async move {
            let (mut stream, _) = server.accept().await.unwrap();
            let _ = stream.read(&mut [0; 2048]).await;
            let page = "\n<!DOCTYPE html><p>Welcome to our Wi-Fi";
            let _ = stream.write_all(format!("HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{page}", page.len()).as_bytes()).await;
        });
        let error = install("claude", &url).await.unwrap_err();
        assert!(error.to_string().contains("did not answer with a script"), "{error}");
    }
}
