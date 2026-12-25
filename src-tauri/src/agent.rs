//! Run Claude Code, Codex or another command as the artist, one turn at a time.

use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager, State, ipc::Channel};
use tokio::{
    io::{AsyncBufRead, AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
    sync::mpsc,
};

use crate::{
    engine,
    error::{Failure, Result},
    images, paths,
    project::Opened,
    settings::{self, AgentKind, AgentProfile, OutputFormat, filled},
    shell,
};

#[derive(Debug, Clone, Deserialize)]
pub struct Turn {
    project: PathBuf,
    profile: String,
    prompt: String,
    /// Rules of the studio, sent once at the start of a conversation.
    system: String,
    session: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum AgentEvent {
    Session { id: String },
    Delta { id: String, text: String },
    Text { id: String, text: String },
    ToolStart { id: String, name: String, input: Value },
    ToolEnd { id: String, ok: bool, output: String },
    /// A message sent while the agent worked has been taken up.
    Heard { id: String },
    Finished { outcome: Outcome, message: Option<String> },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Outcome {
    Done,
    Stopped,
    Login,
    Limit,
    /// The tool no longer has the conversation it was asked to go on with.
    Forgotten,
    Failed,
}

struct Run {
    /// None until the process exists.
    pid: Option<u32>,
    input: Option<mpsc::UnboundedSender<String>>,
    stopped: Arc<AtomicBool>,
}

impl Run {
    fn new(stopped: bool) -> Self {
        Self { pid: None, input: None, stopped: Arc::new(AtomicBool::new(stopped)) }
    }

    fn stop(&self) {
        self.stopped.store(true, Ordering::Relaxed);
        if let Some(pid) = self.pid {
            shell::stop_tree(pid);
        }
    }
}

#[derive(Default)]
pub struct Runs(Mutex<HashMap<String, Run>>);

impl Runs {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Run>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn stop(&self, id: String) {
        self.lock().entry(id).or_insert_with(|| Run::new(true)).stop();
    }
}

// ---- reading what agents print

/// Collect one agent's output into the events shown in the app.
#[derive(Default)]
struct Reader {
    format: OutputFormat,
    /// Text block that is still streaming.
    current: Option<String>,
    counter: usize,
    /// Commands an agent left running in the background.
    background: HashSet<String>,
    /// The turn is complete and nothing else will follow.
    idle: bool,
    failure: Option<String>,
}

fn clip(text: &str) -> String {
    const LIMIT: usize = 4000;
    if text.len() <= LIMIT {
        return text.to_owned();
    }
    let start = (text.len() - LIMIT..text.len()).find(|&i| text.is_char_boundary(i)).unwrap_or(0);
    format!("…{}", &text[start..])
}

fn content_text(value: &Value) -> String {
    match value {
        Value::String(s) => s.clone(),
        Value::Array(items) => items.iter().filter_map(|i| i["text"].as_str()).collect::<Vec<_>>().join("\n"),
        _ => String::new(),
    }
}

impl Reader {
    fn next_id(&mut self) -> String {
        self.counter += 1;
        format!("t{}", self.counter)
    }

    fn read(&mut self, line: &str) -> Vec<AgentEvent> {
        if self.format == OutputFormat::Text {
            let id = self.current.get_or_insert_with(|| "t0".into()).clone();
            return vec![AgentEvent::Delta { id, text: format!("{line}\n") }];
        }
        let Ok(value) = serde_json::from_str::<Value>(line) else { return vec![] };
        match self.format {
            OutputFormat::Claude => self.claude(&value),
            _ => self.codex(&value),
        }
    }

    fn claude(&mut self, v: &Value) -> Vec<AgentEvent> {
        let nested = !v["parent_tool_use_id"].is_null();
        let mut out = Vec::new();
        match v["type"].as_str().unwrap_or_default() {
            "system" => match v["subtype"].as_str().unwrap_or_default() {
                "init" => {
                    if let Some(id) = v["session_id"].as_str() {
                        out.push(AgentEvent::Session { id: id.into() });
                    }
                }
                "task_started" => {
                    self.background.insert(v["task_id"].as_str().unwrap_or_default().into());
                    self.idle = false;
                }
                "task_notification" => {
                    self.background.remove(v["task_id"].as_str().unwrap_or_default());
                }
                _ => {}
            },
            "stream_event" if !nested => {
                let event = &v["event"];
                match event["type"].as_str().unwrap_or_default() {
                    "content_block_start" if event["content_block"]["type"] == "text" => self.current = Some(self.next_id()),
                    "content_block_delta" => {
                        if let (Some(id), Some(text)) = (&self.current, event["delta"]["text"].as_str()) {
                            out.push(AgentEvent::Delta { id: id.clone(), text: text.into() });
                        }
                    }
                    _ => {}
                }
            }
            "assistant" => {
                self.idle = false;
                // Claude also words its own problems like this, in English. They
                // return with the result, which says what the person can do.
                if v["message"]["model"] == "<synthetic>" {
                    return out;
                }
                for block in v["message"]["content"].as_array().into_iter().flatten() {
                    match block["type"].as_str().unwrap_or_default() {
                        "text" if !nested => {
                            let id = self.current.take().unwrap_or_else(|| self.next_id());
                            out.push(AgentEvent::Text { id, text: block["text"].as_str().unwrap_or_default().into() });
                        }
                        "tool_use" => out.push(AgentEvent::ToolStart {
                            id: block["id"].as_str().unwrap_or_default().into(),
                            name: block["name"].as_str().unwrap_or_default().into(),
                            input: block["input"].clone(),
                        }),
                        _ => {}
                    }
                }
            }
            "user" if v["isReplay"] == true => {
                // The answer to it can take a while, even after an earlier turn is over.
                self.idle = false;
                out.push(AgentEvent::Heard { id: v["uuid"].as_str().unwrap_or_default().into() });
            }
            "user" => {
                for block in v["message"]["content"].as_array().into_iter().flatten() {
                    if block["type"] == "tool_result" {
                        out.push(AgentEvent::ToolEnd {
                            id: block["tool_use_id"].as_str().unwrap_or_default().into(),
                            ok: block["is_error"] != true,
                            output: clip(&content_text(&block["content"])),
                        });
                    }
                }
            }
            "result" => {
                if v["is_error"] == true {
                    let text = v["result"].as_str().or(v["errors"][0].as_str()).unwrap_or("error");
                    self.failure = Some(text.into());
                } else {
                    self.failure = None;
                }
                self.idle = self.background.is_empty();
            }
            _ => {}
        }
        out
    }

    fn codex(&mut self, v: &Value) -> Vec<AgentEvent> {
        let item = &v["item"];
        let id = item["id"].as_str().unwrap_or_default().to_owned();
        match (v["type"].as_str().unwrap_or_default(), item["type"].as_str().unwrap_or_default()) {
            ("thread.started", _) => vec![AgentEvent::Session { id: v["thread_id"].as_str().unwrap_or_default().into() }],
            ("item.completed", "agent_message") => {
                vec![AgentEvent::Text { id, text: item["text"].as_str().unwrap_or_default().into() }]
            }
            ("item.started", "command_execution") => {
                vec![AgentEvent::ToolStart { id, name: "Bash".into(), input: json!({"command": item["command"]}) }]
            }
            ("item.completed", "command_execution") => vec![AgentEvent::ToolEnd {
                id,
                ok: item["exit_code"] == 0,
                output: clip(item["aggregated_output"].as_str().unwrap_or_default()),
            }],
            ("item.completed", "web_search") => vec![
                AgentEvent::ToolStart { id: id.clone(), name: "WebSearch".into(), input: json!({"query": item["query"]}) },
                AgentEvent::ToolEnd { id, ok: true, output: String::new() },
            ],
            ("item.completed", "file_change") => {
                let path = item["changes"][0]["path"].clone();
                vec![
                    AgentEvent::ToolStart { id: id.clone(), name: "Edit".into(), input: json!({"file_path": path}) },
                    AgentEvent::ToolEnd { id, ok: item["status"] != "failed", output: String::new() },
                ]
            }
            ("turn.failed", _) => {
                self.failure = v["error"]["message"].as_str().map(Into::into);
                vec![]
            }
            ("turn.completed", _) => {
                self.failure = None;
                self.idle = true;
                vec![]
            }
            _ => vec![],
        }
    }
}

/// Sort failures by what the person can do about them.
fn classify(message: &str, resumed: bool) -> Outcome {
    let text = message.to_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| text.contains(w));
    // Only whole numbers count, because the names of conversations contain all kinds of digits.
    let number = |code: &str| text.split(|c: char| !c.is_alphanumeric()).any(|word| word == code);
    // Conversations stay on one computer and with one account, and they are cleared after a while.
    if resumed && has(&["no conversation found", "no rollout found", "session was started with", "session not found", "thread not found"]) {
        Outcome::Forgotten
    } else if has(&["/login", "log in", "not logged in", "authentication", "unauthorized", "invalid api key"]) || number("401") {
        Outcome::Login
    } else if has(&["limit", "quota", "credit", "overloaded"]) || number("429") {
        Outcome::Limit
    } else {
        Outcome::Failed
    }
}

// ---- starting

/// Git Bash is optional on Windows. Without it Claude works in PowerShell.
const SHELLS: &str = if cfg!(windows) { "Bash,PowerShell" } else { "Bash" };
const READING: &str = "Read,Glob,Grep,WebSearch,WebFetch,Skill,Task";
const EDITING: &str = "Edit,Write";

/// Tools that never ask. Edits inside the artwork are accepted by the permission
/// mode, so leaving them out here is what keeps other folders untouched.
fn allowed_tools(confine: bool) -> String {
    if confine { format!("{SHELLS},{READING}") } else { format!("{SHELLS},{READING},{EDITING}") }
}

fn claude_message(id: &str, text: &str) -> String {
    json!({"type": "user", "uuid": id, "message": {"role": "user", "content": [{"type": "text", "text": text}]}}).to_string() + "\n"
}

async fn claude(app: &AppHandle, profile: &AgentProfile, turn: &Turn) -> Result<Command> {
    let program = shell::find(filled(&profile.command).unwrap_or("claude"))
        .await
        .ok_or_else(|| Failure::new("Claude が見つかりません。設定から準備の状態を確かめてください"))?;
    let studio = turn.project.join(".studio");
    let rules = studio.join("rules.md");
    paths::write_atomic(&rules, turn.system.as_bytes())?;
    let confine = settings::current(app).confine;
    #[cfg(target_os = "linux")]
    if confine {
        can_confine().await?;
    }
    let options = json!({
        "sandbox": {
            "enabled": confine,
            // Without this Claude goes on unconfined when something is missing.
            // Windows has no such protection, where this would keep it from starting.
            "failIfUnavailable": confine && !cfg!(windows),
            "autoAllowBashIfSandboxed": true,
            "allowUnsandboxedCommands": !confine,
            "network": {"allowedDomains": ["*"]},
        }
    });
    let settings_file = studio.join("claude.json");
    paths::write_atomic(&settings_file, options.to_string().as_bytes())?;
    let mut command = shell::command(program).await;
    command
        .args(["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages"])
        // Messages come back once they are taken up, which can be long after they were sent.
        .arg("--replay-user-messages")
        // The person's own plugins, hooks and servers do not belong to the studio.
        .args(["--setting-sources", "project", "--strict-mcp-config"])
        .args(["--permission-mode", "acceptEdits", "--tools", &allowed_tools(false), "--allowedTools", &allowed_tools(confine)])
        .arg("--settings")
        .arg(&settings_file)
        .arg("--append-system-prompt-file")
        .arg(&rules);
    if let Some(model) = filled(&profile.model) {
        command.args(["--model", model]);
    }
    if let Some(effort) = filled(&profile.effort) {
        command.args(["--effort", effort]);
    }
    if let Some(session) = &turn.session {
        command.args(["--resume", session]);
    }
    // Lasting wishes belong to the settings of this app. Claude's own memory is
    // shared with other work in the same repository and must stay as it is.
    command.env("CLAUDE_CODE_DISABLE_AUTO_MEMORY", "1");
    // Generating references can take several minutes in one command.
    command.env("BASH_DEFAULT_TIMEOUT_MS", "1200000").env("BASH_MAX_TIMEOUT_MS", "1800000");
    Ok(command)
}

/// Claude confines commands on Linux with two programs that not every system has,
/// and some systems forbid them their work.
#[cfg(target_os = "linux")]
async fn can_confine() -> Result<()> {
    const OR: &str = "設定の「そのほか」で、描き手が触れる範囲の制限を外しても始められます。";
    let (Some(bwrap), Some(_)) = (shell::find("bwrap").await, shell::find("socat").await) else {
        return Err(Failure::new(format!(
            "描き手を作品フォルダの中だけで動かすための部品が足りません。ターミナルで「sudo apt install bubblewrap socat」を実行してください。{OR}"
        )));
    };
    let test = ["--unshare-net", "--unshare-pid", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "true"];
    match shell::capture(&bwrap, &test, Duration::from_secs(10)).await {
        Some((true, _)) => Ok(()),
        found => Err(Failure::with(
            format!("描き手を作品フォルダの中だけで動かす仕組みが、この Linux の安全設定（AppArmor など）で止められています。{OR}"),
            format!("{}\n\n直し方: https://code.claude.com/docs/en/sandbox-troubleshooting", found.map(|(_, text)| text).unwrap_or_default()),
        )),
    }
}

async fn codex(app: &AppHandle, profile: &AgentProfile, turn: &Turn) -> Result<Command> {
    let program = shell::find(filled(&profile.command).unwrap_or("codex"))
        .await
        .ok_or_else(|| Failure::new("Codex が見つかりません。設定から準備の状態を確かめてください"))?;
    let mode = if settings::current(app).confine { "workspace-write" } else { "danger-full-access" };
    let mut command = shell::command(program).await;
    command.arg("exec");
    if turn.session.is_some() {
        command.arg("resume");
    }
    command
        .args(["--json", "--skip-git-repo-check"])
        // Plain words are read as text, and quotes would not survive the .cmd starter on Windows.
        .args(["-c", &format!("sandbox_mode={mode}"), "-c", "approval_policy=never"])
        .args(["-c", "sandbox_workspace_write.network_access=true", "-c", "web_search=live"]);
    if let Some(model) = filled(&profile.model) {
        command.args(["-m", model]);
    }
    if let Some(effort) = filled(&profile.effort) {
        command.args(["-c", &format!("model_reasoning_effort={effort}")]);
    }
    if let Some(session) = &turn.session {
        command.arg(session);
    }
    command.arg("-");
    Ok(command)
}

async fn custom(profile: &AgentProfile, turn: &Turn) -> Result<Command> {
    let line = filled(&profile.command).ok_or_else(|| Failure::new("コマンドが設定されていません"))?;
    let mut command = shell::line(line).await;
    let file = turn.project.join(".studio/prompt.md");
    paths::write_atomic(&file, first_prompt(turn).as_bytes())?;
    command
        .env("PROMPT_FILE", &file)
        .env("SESSION", turn.session.as_deref().unwrap_or_default())
        .env("MODEL", profile.model.as_deref().unwrap_or_default());
    Ok(command)
}

/// Agents without a system prompt option read the rules before the first request.
fn first_prompt(turn: &Turn) -> String {
    match turn.session {
        Some(_) => turn.prompt.clone(),
        None => format!("{}\n\n---\n\n{}", turn.system, turn.prompt),
    }
}

/// Start one turn. The run is known from the first moment, so that it can be
/// stopped while the tools are still being looked up.
#[tauri::command]
pub async fn agent_start(app: AppHandle, id: String, turn: Turn, events: Channel<AgentEvent>) -> Result<()> {
    if !app.state::<Opened>().contains(&turn.project) {
        return Err(Failure::new("作品が開かれていません"));
    }
    // Someone may already have given it up. Then it is not started at all.
    app.state::<Runs>().lock().entry(id.clone()).or_insert_with(|| Run::new(false));
    let started = launch(&app, &id, turn, events).await;
    if started.is_err() {
        app.state::<Runs>().lock().remove(&id);
    }
    started
}

async fn launch(app: &AppHandle, id: &str, turn: Turn, events: Channel<AgentEvent>) -> Result<()> {
    let profile = settings::current(app)
        .agents
        .into_iter()
        .find(|p| p.id == turn.profile)
        .ok_or_else(|| Failure::new("選ばれた描き手が設定に見つかりません"))?;
    let (mut command, format) = match profile.kind {
        AgentKind::Claude => (claude(app, &profile, &turn).await?, OutputFormat::Claude),
        AgentKind::Codex => (codex(app, &profile, &turn).await?, OutputFormat::Codex),
        AgentKind::Custom => (custom(&profile, &turn).await?, profile.format),
    };
    engine::write_shim(app)?;
    let bin = engine::shim_dir(app)?;
    let path = std::env::join_paths(std::iter::once(bin).chain(std::env::split_paths(shell::search_path().await)))?;
    command
        .args(&profile.args)
        .envs(&profile.env)
        .envs(engine::shim_env(app)?)
        .env("PATH", path)
        .env("STUDIO_PROJECT", &turn.project)
        .env("STUDIO_SKILL", turn.project.join(".claude/skills/lets-drawing"))
        .env("PYTHONIOENCODING", "utf-8")
        .current_dir(&turn.project)
        .stdin(Stdio::piped());
    let known = app.state::<Runs>().lock().get(id).map(|r| r.stopped.clone());
    let Some(stopped) = known.filter(|s| !s.load(Ordering::Relaxed)) else {
        // Stopped before anything was started.
        app.state::<Runs>().lock().remove(id);
        let _ = events.send(AgentEvent::Finished { outcome: Outcome::Stopped, message: None });
        return Ok(());
    };
    let mut child = command.spawn().map_err(|e| Failure::with(format!("{} を起動できませんでした", profile.name), e))?;
    let pid = child.id().unwrap_or_default();
    let mut stdin = child.stdin.take().expect("piped");
    shell::stay_awake(pid);

    // Claude reads further messages while it works. The others get one prompt.
    let (sender, mut receiver) = mpsc::unbounded_channel::<String>();
    let steerable = profile.kind == AgentKind::Claude;
    let _ = sender.send(if steerable { claude_message(id, &turn.prompt) } else { first_prompt(&turn) });
    tauri::async_runtime::spawn(async move {
        while let Some(text) = receiver.recv().await {
            if stdin.write_all(text.as_bytes()).await.is_err() || stdin.flush().await.is_err() {
                break;
            }
        }
    });
    if let Some(run) = app.state::<Runs>().lock().get_mut(id) {
        run.pid = Some(pid);
        run.input = steerable.then_some(sender);
    }
    // The request to stop may have come while the process was starting.
    if stopped.load(Ordering::Relaxed) {
        shell::stop_tree(pid);
    }

    let resumed = turn.session.is_some();
    let (app, id) = (app.clone(), id.to_owned());
    let log = turn.project.join(format!(".studio/logs/{}.jsonl", id));
    tauri::async_runtime::spawn(async move {
        let errors = shell::tail(child.stderr.take());
        let mut reader = Reader { format, ..Reader::default() };
        let mut output = BufReader::with_capacity(1 << 20, child.stdout.take().expect("piped"));
        let mut record = open_log(&log).await;
        loop {
            // Once a turn is over the process should exit by itself.
            let next = if reader.idle {
                match tokio::time::timeout(Duration::from_secs(20), next_line(&mut output)).await {
                    Ok(next) => next,
                    Err(_) => {
                        shell::stop_tree(pid);
                        break;
                    }
                }
            } else {
                next_line(&mut output).await
            };
            let Some(line) = next else { break };
            if let Some(file) = record.as_mut().filter(|_| !line.contains("\"stream_event\"")) {
                let _ = file.write_all(format!("{line}\n").as_bytes()).await;
            }
            for event in reader.read(&line) {
                let _ = events.send(event);
            }
            if reader.idle && let Some(run) = app.state::<Runs>().lock().get_mut(&id) {
                run.input = None;
            }
        }
        let status = tokio::time::timeout(Duration::from_secs(10), child.wait()).await;
        if status.is_err() {
            shell::stop_tree(pid);
        }
        app.state::<Runs>().lock().remove(&id);
        images::forget(&turn.project);
        let errors = tokio::time::timeout(Duration::from_secs(2), errors).await.ok().and_then(|r| r.ok()).unwrap_or_default();
        let finished = reader.idle || matches!(status, Ok(Ok(s)) if s.success());
        let (outcome, message) = if stopped.load(Ordering::Relaxed) {
            (Outcome::Stopped, None)
        } else if let Some(text) = reader.failure.take() {
            (classify(&text, resumed), Some(text))
        } else if finished {
            (Outcome::Done, None)
        } else {
            let text = clip(&errors);
            (classify(&text, resumed), Some(text))
        };
        let _ = events.send(AgentEvent::Finished { outcome, message });
    });
    Ok(())
}

/// Read one line. Tools on Windows do not always write UTF-8.
async fn next_line(output: &mut (impl AsyncBufRead + Unpin)) -> Option<String> {
    let mut bytes = Vec::new();
    match output.read_until(b'\n', &mut bytes).await {
        Ok(0) | Err(_) => None,
        Ok(_) => Some(String::from_utf8_lossy(&bytes).trim_end_matches(['\r', '\n']).to_owned()),
    }
}

async fn open_log(path: &Path) -> Option<tokio::fs::File> {
    tokio::fs::create_dir_all(path.parent()?).await.ok()?;
    tokio::fs::File::create(path).await.ok()
}

/// Add a request while the agent is drawing. Nothing happens when it cannot listen
/// now. The interface keeps the message until it was heard.
#[tauri::command]
pub fn agent_send(runs: State<Runs>, run: String, id: String, text: String) {
    if let Some(input) = runs.lock().get(&run).and_then(|r| r.input.as_ref()) {
        let _ = input.send(claude_message(&id, &text));
    }
}

/// Stop a run. The request to start it may still be on its way, so it is
/// remembered for that as well.
#[tauri::command]
pub fn agent_stop(runs: State<Runs>, id: String) {
    runs.stop(id);
}

/// Whether an agent is drawing that nobody has stopped.
pub fn at_work(app: &AppHandle) -> bool {
    app.state::<Runs>().lock().values().any(|run| !run.stopped.load(Ordering::Relaxed))
}

pub fn stop_all(app: &AppHandle) {
    for run in app.state::<Runs>().lock().values() {
        run.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(format: OutputFormat, lines: &[Value]) -> (Reader, Vec<AgentEvent>) {
        let mut reader = Reader { format, ..Reader::default() };
        let events = lines.iter().flat_map(|l| reader.read(&l.to_string())).collect();
        (reader, events)
    }

    #[test]
    fn claude_text_streams_into_one_message() {
        let (reader, events) = read(OutputFormat::Claude, &[
            json!({"type": "system", "subtype": "init", "session_id": "s1"}),
            json!({"type": "stream_event", "event": {"type": "content_block_start", "content_block": {"type": "text"}}, "parent_tool_use_id": null}),
            json!({"type": "stream_event", "event": {"type": "content_block_delta", "delta": {"text": "頬から"}}, "parent_tool_use_id": null}),
            json!({"type": "assistant", "message": {"content": [{"type": "text", "text": "頬から描きます"}]}, "parent_tool_use_id": null}),
            json!({"type": "result", "is_error": false, "result": "ok"}),
        ]);
        assert_eq!(events, vec![
            AgentEvent::Session { id: "s1".into() },
            AgentEvent::Delta { id: "t1".into(), text: "頬から".into() },
            AgentEvent::Text { id: "t1".into(), text: "頬から描きます".into() },
        ]);
        assert!(reader.idle && reader.failure.is_none());
    }

    #[test]
    fn a_refused_key_is_not_told_in_the_words_of_the_artist() {
        let text = "Invalid API key · Fix external API key";
        let (mut reader, events) = read(OutputFormat::Claude, &[
            json!({"type": "system", "subtype": "init", "session_id": "s1"}),
            json!({"type": "assistant", "error": "authentication_failed", "message": {"model": "<synthetic>", "content": [{"type": "text", "text": text}]}, "parent_tool_use_id": null}),
            json!({"type": "result", "subtype": "success", "is_error": true, "result": text}),
        ]);
        assert_eq!(events, vec![AgentEvent::Session { id: "s1".into() }]);
        assert_eq!(classify(&reader.failure.take().unwrap(), false), Outcome::Login);
    }

    #[test]
    fn a_message_counts_as_heard_once_it_comes_back() {
        let sent: Value = serde_json::from_str(&claude_message("m1", "葉っぱもつけて")).unwrap();
        let mut back = sent.clone();
        back["isReplay"] = true.into();
        let (_, events) = read(OutputFormat::Claude, &[back]);
        assert_eq!(events, vec![AgentEvent::Heard { id: "m1".into() }]);
    }

    #[test]
    fn claude_waits_for_background_commands() {
        let (mut reader, _) = read(OutputFormat::Claude, &[
            json!({"type": "system", "subtype": "task_started", "task_id": "a"}),
            json!({"type": "result", "is_error": false}),
        ]);
        assert!(!reader.idle);
        reader.read(&json!({"type": "system", "subtype": "task_notification", "task_id": "a"}).to_string());
        reader.read(&json!({"type": "result", "is_error": false}).to_string());
        assert!(reader.idle);
    }

    #[test]
    fn tools_start_and_end() {
        let (_, events) = read(OutputFormat::Claude, &[
            json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "x", "name": "Bash", "input": {"command": "drawing info"}}]}}),
            json!({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "x", "is_error": true, "content": [{"type": "text", "text": "no"}]}]}}),
        ]);
        assert_eq!(events[1], AgentEvent::ToolEnd { id: "x".into(), ok: false, output: "no".into() });
        let (reader, events) = read(OutputFormat::Codex, &[
            json!({"type": "thread.started", "thread_id": "t"}),
            json!({"type": "item.started", "item": {"id": "i1", "type": "command_execution", "command": "ls"}}),
            json!({"type": "item.completed", "item": {"id": "i1", "type": "command_execution", "exit_code": 0, "aggregated_output": "a"}}),
            json!({"type": "turn.completed"}),
        ]);
        assert_eq!(events.len(), 3);
        assert_eq!(events[2], AgentEvent::ToolEnd { id: "i1".into(), ok: true, output: "a".into() });
        assert!(reader.idle);
    }

    #[test]
    fn failures_say_what_to_do() {
        assert_eq!(classify("Invalid API key · Please run /login", true), Outcome::Login);
        assert_eq!(classify("unexpected status 401 Unauthorized", true), Outcome::Login);
        assert_eq!(classify("You've hit your limit · resets 3pm", true), Outcome::Limit);
        assert_eq!(classify("status 429: slow down", true), Outcome::Limit);
        assert_eq!(classify("socket closed", true), Outcome::Failed);
    }

    #[test]
    fn a_lost_conversation_is_not_taken_for_something_else() {
        for text in [
            "No conversation found with session ID: 84010c1e-4295-4401-9429-c0429a401f00",
            "Error: thread/resume: no rollout found for thread id 0198f401-0429-7401-8429-2b7e151628ae",
            "This session was started with an API key, and this run would send its history using your subscription",
        ] {
            assert_eq!(classify(text, true), Outcome::Forgotten, "{text}");
            assert_ne!(classify(text, false), Outcome::Forgotten, "{text}");
        }
    }

    #[test]
    fn a_run_can_be_given_up_before_it_starts() {
        let runs = Runs::default();
        runs.stop("late".into());
        assert!(runs.lock()["late"].stopped.load(Ordering::Relaxed));
    }

    #[test]
    fn a_message_taken_up_after_a_turn_is_waited_for() {
        let (reader, _) = read(OutputFormat::Claude, &[
            json!({"type": "result", "is_error": false}),
            json!({"type": "user", "uuid": "m1", "isReplay": true, "message": {"content": [{"type": "text", "text": "葉っぱもつけて"}]}}),
        ]);
        assert!(!reader.idle);
    }

    #[tokio::test]
    async fn lines_in_another_encoding_do_not_end_the_reading() {
        let mut output: &[u8] = b"one\r\n\x95\x60\n\nlast";
        assert_eq!(next_line(&mut output).await.as_deref(), Some("one"));
        assert!(next_line(&mut output).await.is_some_and(|l| !l.is_empty()));
        assert_eq!(next_line(&mut output).await.as_deref(), Some(""));
        assert_eq!(next_line(&mut output).await.as_deref(), Some("last"));
        assert_eq!(next_line(&mut output).await, None);
    }

    #[test]
    fn a_confined_agent_must_ask_before_editing_elsewhere() {
        assert!(!allowed_tools(true).contains("Write") && !allowed_tools(true).contains("Edit"));
        assert!(allowed_tools(false).ends_with("Edit,Write"));
    }

    #[test]
    fn long_output_is_clipped_on_a_character() {
        let text = "線".repeat(3000);
        assert!(clip(&text).len() < 4100);
    }
}
