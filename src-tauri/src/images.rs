//! Generate rough references with the service the person selected.

use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::Duration,
};

use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

use crate::{
    error::{Failure, Result},
    paths,
    project::{self, Opened},
    settings::{self, ImageKind, ImageProfile, filled},
    shell,
};

#[derive(Debug, Clone, Deserialize)]
pub struct ImageRequest {
    pub prompt: String,
    #[serde(default)]
    pub references: Vec<PathBuf>,
    pub output: PathBuf,
    #[serde(default)]
    pub size: Option<(u32, u32)>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ImageStatus {
    project: PathBuf,
    id: String,
    state: &'static str,
    output: PathBuf,
    error: Option<String>,
}

/// Watch for requests that agents leave in the artwork folder. Files work the
/// same inside every sandbox and need no open port.
pub fn serve(app: AppHandle, project: PathBuf) {
    forget(&project);
    tauri::async_runtime::spawn(async move {
        let inbox = project.join(".studio/requests");
        let slots = Arc::new(tokio::sync::Semaphore::new(3));
        let mut seen = HashSet::new();
        while project::is_watched(&app.state::<Opened>(), &project) {
            for entry in std::fs::read_dir(&inbox).into_iter().flatten().flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                let Some(id) = name.strip_suffix(".json").filter(|id| !id.contains('.')) else { continue };
                if !seen.insert(id.to_owned()) {
                    continue;
                }
                let (app, project, id, path, slots) = (app.clone(), project.clone(), id.to_owned(), entry.path(), slots.clone());
                tauri::async_runtime::spawn(async move {
                    let _slot = slots.acquire_owned().await;
                    answer(&app, &project, &id, &path).await;
                });
            }
            tokio::time::sleep(Duration::from_millis(400)).await;
        }
    });
}

/// Drop requests that nobody waits for any more. Images in progress stop as well.
pub fn forget(project: &Path) {
    for entry in std::fs::read_dir(project.join(".studio/requests")).into_iter().flatten().flatten() {
        let _ = std::fs::remove_file(entry.path());
    }
}

async fn removed(path: &Path) {
    while path.exists() {
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
}

async fn answer(app: &AppHandle, project: &Path, id: &str, path: &Path) {
    // The person may have cancelled while the request was waiting.
    let Ok(bytes) = std::fs::read(path) else { return };
    let result = match &serde_json::from_slice::<ImageRequest>(&bytes) {
        Err(e) => Err(Failure::with("依頼の内容を読めませんでした", e)),
        Ok(request) if !inside(project, &request.output) => Err(Failure::new("保存先が作品フォルダの外です")),
        Ok(request) => {
            let status = |state, error| ImageStatus {
                project: project.to_owned(),
                id: id.to_owned(),
                state,
                output: request.output.clone(),
                error,
            };
            let _ = app.emit("image", status("started", None));
            let work = async {
                match profile_for(app, project) {
                    Some(profile) => generate(app, &profile, request).await,
                    None => Err(Failure::new("画像生成サービスが選ばれていません")),
                }
            };
            let result = tokio::select! {
                result = work => result,
                () = removed(path) => {
                    let _ = app.emit("image", status("cancelled", None));
                    return;
                }
            };
            let error = result.as_ref().err().map(explain);
            let _ = app.emit("image", status(if result.is_ok() { "done" } else { "failed" }, error));
            result
        }
    };
    let body = match &result {
        Ok(()) => json!({"ok": true}),
        Err(e) => json!({"ok": false, "error": explain(e)}),
    };
    let done = path.with_extension("done.json");
    let _ = paths::write_atomic(&done, body.to_string().as_bytes());
    let _ = std::fs::remove_file(path);
}

fn explain(failure: &Failure) -> String {
    match &failure.detail {
        Some(detail) => format!("{}: {detail}", failure.message),
        None => failure.message.clone(),
    }
}

fn inside(project: &Path, output: &Path) -> bool {
    let folder = output.parent().and_then(|p| dunce::canonicalize(p).ok());
    folder.is_some_and(|f| f.starts_with(project))
}

fn profile_for(app: &AppHandle, project: &Path) -> Option<ImageProfile> {
    let settings = settings::current(app);
    let chosen = std::fs::read(project.join(project::STATE))
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .and_then(|v| v["image"].as_str().map(str::to_owned))
        .unwrap_or(settings.image);
    settings.images.into_iter().find(|p| p.id == chosen)
}

pub async fn generate(app: &AppHandle, profile: &ImageProfile, request: &ImageRequest) -> Result<()> {
    let bytes = match profile.kind {
        ImageKind::None => return Err(Failure::new("画像生成を使わない設定です")),
        ImageKind::Codex => codex(profile, request).await?,
        ImageKind::Openai => openai(profile, request, &key(profile)?).await?,
        ImageKind::Gemini => gemini(profile, request, &key(profile)?).await?,
        ImageKind::Http => http(profile, request, &settings::secret(&profile.id).unwrap_or_default()).await?,
        ImageKind::Command => {
            let key = settings::secret(&profile.id).unwrap_or_default();
            return command(&paths::data(app)?, profile, request, &key).await;
        }
    };
    if !is_image(&bytes) {
        return Err(Failure::with("画像ではないデータが返ってきました", String::from_utf8_lossy(&bytes[..bytes.len().min(200)])));
    }
    paths::write_atomic(&request.output, &bytes)?;
    Ok(())
}

fn is_image(bytes: &[u8]) -> bool {
    bytes.starts_with(b"\x89PNG") || bytes.starts_with(b"\xff\xd8\xff") || (bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"))
}

fn mime(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or_default().to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        _ => "image/png",
    }
}

fn client() -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder().timeout(Duration::from_secs(600)).build()?)
}

fn key(profile: &ImageProfile) -> Result<String> {
    settings::secret(&profile.id).ok_or_else(|| Failure::new(format!("{} のキーが設定されていません", profile.name)))
}

async fn check(response: reqwest::Response) -> Result<reqwest::Response> {
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    let text = response.text().await.unwrap_or_default();
    let message = match status.as_u16() {
        401 | 403 => "画像生成サービスのキーが正しくないようです",
        429 => "画像生成サービスの利用上限に達しました。時間をおいてお試しください",
        _ => "画像生成サービスがエラーを返しました",
    };
    Err(Failure::with(message, format!("{status} {}", text.chars().take(600).collect::<String>())))
}

/// Ask Codex for one image and take it from the folder where Codex keeps them.
async fn codex(profile: &ImageProfile, request: &ImageRequest) -> Result<Vec<u8>> {
    let program = shell::find(filled(&profile.command).unwrap_or("codex"))
        .await
        .ok_or_else(|| Failure::new("Codex が見つかりません"))?;
    let mut command = shell::command(program).await;
    command.args(["exec", "--json", "--skip-git-repo-check", "--ignore-user-config", "-s", "read-only"]);
    command.args(["-c", "approval_policy=never", "-c", "model_reasoning_effort=low"]);
    if let Some(model) = filled(&profile.model) {
        command.args(["-m", model]);
    }
    for reference in &request.references {
        command.arg("-i").arg(reference);
    }
    command.args(["--", "-"]).current_dir(std::env::temp_dir()).stdin(Stdio::piped());
    let mut child = command.spawn()?;
    let leash = shell::Leash::on(&child);
    let errors = shell::tail(child.stderr.take());
    let shape = request.size.map(|size| format!("縦横比は {} にします。", aspect(size))).unwrap_or_default();
    let prompt = format!(
        "$imagegen スキルの組み込み image_gen ツールで、画像を1枚だけ生成してください。添付画像があれば必ず参照入力として渡します。{shape}\
         ファイルの保存やコピー、コマンドの実行は不要です。生成できたら「完了」とだけ答えてください。\n\n{}",
        request.prompt
    );
    let mut stdin = child.stdin.take().expect("piped");
    stdin.write_all(prompt.as_bytes()).await?;
    drop(stdin);
    let mut lines = BufReader::new(child.stdout.take().expect("piped")).lines();
    let (mut thread, mut last, mut failure) = (None, String::new(), None);
    let reading = async {
        while let Ok(Some(line)) = lines.next_line().await {
            let Ok(event) = serde_json::from_str::<Value>(&line) else { continue };
            match event["type"].as_str() {
                Some("thread.started") => thread = event["thread_id"].as_str().map(str::to_owned),
                Some("item.completed") if event["item"]["type"] == "agent_message" => {
                    last = event["item"]["text"].as_str().unwrap_or_default().to_owned();
                }
                Some("turn.failed" | "error") => {
                    let error = if event["error"]["message"].is_string() { &event["error"]["message"] } else { &event["message"] };
                    failure = error.as_str().map(str::to_owned);
                }
                _ => {}
            }
        }
        child.wait().await
    };
    if tokio::time::timeout(Duration::from_secs(900), reading).await.is_err() {
        return Err(Failure::new("画像生成に時間がかかりすぎたため中止しました"));
    }
    leash.release();
    let home = std::env::var_os("CODEX_HOME").map(PathBuf::from).unwrap_or_else(|| dirs::home_dir().unwrap_or_default().join(".codex"));
    let folder = thread.map(|t| home.join("generated_images").join(t));
    let newest = folder
        .and_then(|f| std::fs::read_dir(f).ok())
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "png" || x == "webp" || x == "jpg"))
        .max_by_key(|e| e.metadata().and_then(|m| m.modified()).ok());
    match newest {
        Some(entry) => Ok(std::fs::read(entry.path())?),
        None => {
            let detail = match failure {
                Some(text) => text,
                None if !last.is_empty() => last,
                None => errors.await.unwrap_or_default(),
            };
            Err(Failure::with("Codex が画像を作れませんでした", detail))
        }
    }
}

/// Sizes accepted by the service that stay close to the shape of the canvas.
fn openai_size(model: &str, (width, height): (u32, u32)) -> String {
    let ratio = f64::from(width) / f64::from(height);
    if model.starts_with("gpt-image-2") {
        let edge = 2048.0;
        let (w, h) = if ratio < 1.0 { (edge * ratio, edge) } else { (edge, edge / ratio) };
        let snap = |v: f64| ((v / 16.0).round() as u32 * 16).max(688);
        return format!("{}x{}", snap(w), snap(h));
    }
    let size = if ratio < 0.9 { "1024x1536" } else if ratio > 1.1 { "1536x1024" } else { "1024x1024" };
    size.into()
}

async fn openai(profile: &ImageProfile, request: &ImageRequest, key: &str) -> Result<Vec<u8>> {
    let base = filled(&profile.url).unwrap_or("https://api.openai.com/v1").trim_end_matches('/');
    let model = filled(&profile.model).unwrap_or("gpt-image-2").to_owned();
    let size = openai_size(&model, request.size.unwrap_or((3, 4)));
    let quality = filled(&profile.quality).unwrap_or("high").to_owned();
    let client = client()?;
    let builder = if request.references.is_empty() {
        let body = json!({"model": model, "prompt": request.prompt, "size": size, "quality": quality});
        client.post(format!("{base}/images/generations")).json(&body)
    } else {
        let mut form = reqwest::multipart::Form::new()
            .text("model", model)
            .text("prompt", request.prompt.clone())
            .text("size", size)
            .text("quality", quality);
        for (i, path) in request.references.iter().enumerate() {
            let extension = path.extension().map_or("png".into(), |e| e.to_string_lossy().into_owned());
            let part = reqwest::multipart::Part::bytes(std::fs::read(path)?).file_name(format!("{i}.{extension}")).mime_str(mime(path))?;
            form = form.part("image[]", part);
        }
        client.post(format!("{base}/images/edits")).multipart(form)
    };
    let response: Value = check(builder.bearer_auth(key).send().await?).await?.json().await?;
    fetch(&client, response["data"][0]["b64_json"].as_str().or(response["data"][0]["url"].as_str())).await
}

fn aspect((width, height): (u32, u32)) -> &'static str {
    let ratio = f64::from(width) / f64::from(height);
    let choices = [("9:16", 0.5625), ("2:3", 0.6667), ("3:4", 0.75), ("4:5", 0.8), ("1:1", 1.0), ("5:4", 1.25), ("4:3", 1.3333), ("3:2", 1.5), ("16:9", 1.7778)];
    choices.iter().min_by(|a, b| (a.1 - ratio).abs().total_cmp(&(b.1 - ratio).abs())).map_or("3:4", |c| c.0)
}

async fn gemini(profile: &ImageProfile, request: &ImageRequest, key: &str) -> Result<Vec<u8>> {
    let base = filled(&profile.url).unwrap_or("https://generativelanguage.googleapis.com/v1beta").trim_end_matches('/');
    let model = filled(&profile.model).unwrap_or("gemini-3-pro-image");
    let mut parts = vec![json!({"text": request.prompt})];
    for path in &request.references {
        parts.push(json!({"inline_data": {"mime_type": mime(path), "data": BASE64.encode(std::fs::read(path)?)}}));
    }
    let body = json!({
        "contents": [{"parts": parts}],
        "generationConfig": {
            "responseModalities": ["TEXT", "IMAGE"],
            "imageConfig": {"aspectRatio": aspect(request.size.unwrap_or((3, 4))), "imageSize": "2K"}
        }
    });
    let client = client()?;
    let request = client.post(format!("{base}/models/{model}:generateContent")).header("x-goog-api-key", key).json(&body);
    let response: Value = check(request.send().await?).await?.json().await?;
    let parts = response["candidates"][0]["content"]["parts"].as_array().cloned().unwrap_or_default();
    let data = parts.iter().filter(|p| p["thought"] != true).find_map(|p| p["inlineData"]["data"].as_str().or(p["inline_data"]["data"].as_str()));
    match data {
        Some(data) => fetch(&client, Some(data)).await,
        None => Err(Failure::with("Gemini が画像を返しませんでした", response.to_string().chars().take(600).collect::<String>())),
    }
}

/// Fill placeholders in a JSON template. A lone placeholder keeps its own type.
fn fill(template: &Value, values: &serde_json::Map<String, Value>) -> Value {
    match template {
        Value::String(text) => {
            let name = text.strip_prefix("{{").and_then(|t| t.strip_suffix("}}")).map(str::trim);
            if let Some(value) = name.and_then(|n| values.get(n)) {
                return value.clone();
            }
            let mut text = text.clone();
            for (name, value) in values {
                let plain = value.as_str().map_or_else(|| value.to_string(), str::to_owned);
                text = text.replace(&format!("{{{{{name}}}}}"), &plain);
            }
            Value::String(text)
        }
        Value::Array(items) => Value::Array(items.iter().map(|v| fill(v, values)).collect()),
        Value::Object(map) => Value::Object(map.iter().map(|(k, v)| (k.clone(), fill(v, values))).collect()),
        other => other.clone(),
    }
}

fn dig<'a>(value: &'a Value, path: &str) -> Option<&'a Value> {
    path.split('.').filter(|p| !p.is_empty()).try_fold(value, |v, part| match part.parse::<usize>() {
        Ok(i) if v.is_array() => v.get(i),
        _ => v.get(part),
    })
}

async fn http(profile: &ImageProfile, request: &ImageRequest, key: &str) -> Result<Vec<u8>> {
    let url = filled(&profile.url).ok_or_else(|| Failure::new("サービスの URL が設定されていません"))?;
    let (width, height) = scaled(request.size.unwrap_or((3, 4)));
    let mut images = Vec::new();
    for path in &request.references {
        images.push(BASE64.encode(std::fs::read(path)?));
    }
    let urls: Vec<String> = images.iter().zip(&request.references).map(|(d, p)| format!("data:{};base64,{d}", mime(p))).collect();
    let values = json!({
        "prompt": request.prompt, "width": width, "height": height,
        "aspect": aspect((width, height)), "images": images, "image_urls": urls,
        "model": profile.model, "key": key,
    });
    let values = values.as_object().expect("object").clone();
    let template: Value = serde_json::from_str(filled(&profile.body).unwrap_or(r#"{"prompt":"{{prompt}}"}"#))
        .map_err(|e| Failure::with("送信内容の JSON を読めません", e))?;
    let client = client()?;
    let mut builder = client.post(url).json(&fill(&template, &values));
    for (name, value) in &profile.headers {
        builder = builder.header(name, value.replace("{{key}}", key));
    }
    let response = check(builder.send().await?).await?;
    let bytes = response.bytes().await?.to_vec();
    if is_image(&bytes) {
        return Ok(bytes);
    }
    let json: Value = serde_json::from_slice(&bytes)?;
    let place = filled(&profile.result).unwrap_or("data.0.b64_json");
    fetch(&client, dig(&json, place).and_then(Value::as_str)).await
}

fn scaled((width, height): (u32, u32)) -> (u32, u32) {
    let k = 1536.0 / f64::from(width.max(height));
    let snap = |v: u32| ((f64::from(v) * k / 64.0).round() as u32 * 64).max(64);
    (snap(width), snap(height))
}

async fn fetch(client: &reqwest::Client, value: Option<&str>) -> Result<Vec<u8>> {
    let value = value.ok_or_else(|| Failure::new("返事の中に画像が見つかりません"))?;
    if value.starts_with("http") {
        return Ok(check(client.get(value).send().await?).await?.bytes().await?.to_vec());
    }
    let data = value.split_once("base64,").map_or(value, |(_, d)| d);
    Ok(BASE64.decode(data.trim())?)
}

async fn command(folder: &Path, profile: &ImageProfile, request: &ImageRequest, key: &str) -> Result<()> {
    let line = filled(&profile.command).ok_or_else(|| Failure::new("コマンドが設定されていません"))?;
    let prompt = std::env::temp_dir().join(format!("prompt-{}.txt", uuid::Uuid::new_v4().simple()));
    std::fs::write(&prompt, &request.prompt)?;
    let (width, height) = scaled(request.size.unwrap_or((3, 4)));
    let mut command = shell::line(line).await;
    let references = request.references.iter().map(|p| paths::plain(p)).collect::<Vec<_>>().join("\n");
    command
        .env("PROMPT_FILE", &prompt)
        .env("OUTPUT", &request.output)
        .env("REFERENCES", references)
        .env("WIDTH", width.to_string())
        .env("HEIGHT", height.to_string())
        .env("API_KEY", key)
        .current_dir(folder);
    let child = command.spawn()?;
    let leash = shell::Leash::on(&child);
    let output = tokio::time::timeout(Duration::from_secs(900), child.wait_with_output()).await;
    let _ = std::fs::remove_file(&prompt);
    let output = output.map_err(|_| Failure::new("画像生成に時間がかかりすぎたため中止しました"))??;
    leash.release();
    if !output.status.success() || !request.output.is_file() {
        return Err(Failure::with("コマンドが画像を作れませんでした", String::from_utf8_lossy(&output.stderr)));
    }
    Ok(())
}

/// Try a service from the settings screen without touching any artwork.
#[tauri::command]
pub async fn image_try(app: AppHandle, profile: ImageProfile) -> Result<tauri::ipc::Response> {
    let output = std::env::temp_dir().join(format!("lets-drawing-{}.png", uuid::Uuid::new_v4().simple()));
    let request = ImageRequest {
        prompt: "無地の白背景に、赤いりんごを1個。フラットな塗りと細い暗色の輪郭だけ。影やハイライトなし。".into(),
        references: vec![],
        output: output.clone(),
        size: Some((3, 4)),
    };
    let result = generate(&app, &profile, &request).await;
    let bytes = std::fs::read(&output);
    let _ = std::fs::remove_file(&output);
    result?;
    Ok(tauri::ipc::Response::new(bytes?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn templates_keep_types_and_nested_text() {
        let values = json!({"prompt": "りんご", "width": 1152, "images": ["a", "b"]});
        let body = json!({"input": {"text": "絵: {{prompt}} {{width}}px", "w": "{{width}}", "refs": "{{images}}"}, "n": 1});
        let filled = fill(&body, values.as_object().unwrap());
        assert_eq!(filled, json!({"input": {"text": "絵: りんご 1152px", "w": 1152, "refs": ["a", "b"]}, "n": 1}));
    }

    #[test]
    fn results_are_found_by_path() {
        let value = json!({"data": [{"b64_json": "x"}], "output": {"url": "y"}});
        assert_eq!(dig(&value, "data.0.b64_json"), Some(&json!("x")));
        assert_eq!(dig(&value, "output.url"), Some(&json!("y")));
        assert_eq!(dig(&value, "data.3"), None);
    }

    #[test]
    fn sizes_follow_the_canvas() {
        assert_eq!(openai_size("gpt-image-2", (2400, 3200)), "1536x2048");
        assert_eq!(openai_size("gpt-image-1", (3200, 2400)), "1536x1024");
        assert_eq!(aspect((2400, 3200)), "3:4");
        assert_eq!(scaled((2400, 3200)), (1152, 1536));
    }

    // ---- services, played by a small local server

    const PICTURE: &[u8] = b"\x89PNG picture";

    /// Answers each connection with the next response and hands back what was asked.
    async fn service(answers: Vec<(u16, Vec<u8>)>) -> (String, tokio::task::JoinHandle<Vec<String>>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let task = tokio::spawn(async move {
            let mut asked = vec![];
            for (status, body) in answers {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut bytes = vec![];
                loop {
                    let mut chunk = [0; 4096];
                    let n = tokio::io::AsyncReadExt::read(&mut socket, &mut chunk).await.unwrap();
                    bytes.extend_from_slice(&chunk[..n]);
                    let text = String::from_utf8_lossy(&bytes).to_lowercase();
                    let Some(head) = text.find("\r\n\r\n") else { continue };
                    let length = text.split("content-length: ").nth(1).and_then(|t| t.split("\r\n").next()?.parse::<usize>().ok());
                    if bytes.len() >= head + 4 + length.unwrap_or(0) || n == 0 {
                        break;
                    }
                }
                asked.push(String::from_utf8_lossy(&bytes).into_owned());
                let head = format!("HTTP/1.1 {status} X\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len());
                socket.write_all(&[head.as_bytes(), &body].concat()).await.unwrap();
            }
            asked
        });
        (base, task)
    }

    fn profile(kind: ImageKind, model: &str, url: String) -> ImageProfile {
        let text = json!({"id": "x", "name": "x", "kind": kind, "model": model, "url": url});
        serde_json::from_value(text).unwrap()
    }

    fn request(references: Vec<PathBuf>) -> ImageRequest {
        ImageRequest { prompt: "月夜の階段".into(), references, output: "out.png".into(), size: Some((2400, 3200)) }
    }

    fn reference() -> PathBuf {
        let file = std::env::temp_dir().join(format!("reference-{}.png", uuid::Uuid::new_v4().simple()));
        std::fs::write(&file, b"\x89PNG reference").unwrap();
        file
    }

    #[tokio::test]
    async fn openai_draws_from_words_and_from_references() {
        let answer = || (200, json!({"data": [{"b64_json": BASE64.encode(PICTURE)}]}).to_string().into_bytes());
        let (base, task) = service(vec![answer(), answer()]).await;
        let profile = profile(ImageKind::Openai, "gpt-image-2", format!("{base}/v1/"));
        assert_eq!(openai(&profile, &request(vec![]), "secret").await.unwrap(), PICTURE);
        let file = reference();
        assert_eq!(openai(&profile, &request(vec![file.clone()]), "secret").await.unwrap(), PICTURE);
        std::fs::remove_file(file).unwrap();
        let asked = task.await.unwrap();
        assert!(asked[0].starts_with("POST /v1/images/generations "));
        assert!(asked[0].to_lowercase().contains("authorization: bearer secret"));
        assert!(asked[0].contains(r#""size":"1536x2048""#) && asked[0].contains("月夜の階段"));
        assert!(asked[1].starts_with("POST /v1/images/edits "));
        assert!(asked[1].contains(r#"name="image[]""#) && asked[1].contains("PNG reference"));
    }

    #[tokio::test]
    async fn gemini_skips_its_thoughts() {
        let thought = json!({"thought": true, "inlineData": {"data": BASE64.encode(b"\x89PNG draft")}});
        let picture = json!({"inlineData": {"mimeType": "image/png", "data": BASE64.encode(PICTURE)}});
        let body = json!({"candidates": [{"content": {"parts": [thought, {"text": "描きました"}, picture]}}]});
        let (base, task) = service(vec![(200, body.to_string().into_bytes())]).await;
        let file = reference();
        let profile = profile(ImageKind::Gemini, "gemini-3-pro-image", format!("{base}/v1beta"));
        assert_eq!(gemini(&profile, &request(vec![file.clone()]), "secret").await.unwrap(), PICTURE);
        std::fs::remove_file(file).unwrap();
        let asked = task.await.unwrap().remove(0);
        assert!(asked.starts_with("POST /v1beta/models/gemini-3-pro-image:generateContent "));
        assert!(asked.to_lowercase().contains("x-goog-api-key: secret"));
        assert!(asked.contains(r#""aspectRatio":"3:4""#) && asked.contains(r#""mime_type":"image/png""#));
    }

    #[tokio::test]
    async fn any_web_service_can_be_described() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let free = listener.local_addr().unwrap();
        drop(listener);
        let (files, download) = service(vec![(200, PICTURE.to_vec())]).await;
        let (base, task) = service(vec![(200, json!({"images": [{"url": format!("{files}/a.png")}]}).to_string().into_bytes())]).await;
        let mut profile = profile(ImageKind::Http, "any-model", format!("{base}/run"));
        profile.headers.insert("Authorization".into(), "Key {{key}}".into());
        profile.body = Some(r#"{"input": {"prompt": "{{prompt}}", "size": [ "{{width}}", "{{height}}" ], "model": "{{model}}"}}"#.into());
        profile.result = Some("images.0.url".into());
        assert_eq!(http(&profile, &request(vec![]), "secret").await.unwrap(), PICTURE);
        let asked = task.await.unwrap().remove(0);
        assert!(asked.to_lowercase().contains("authorization: key secret"));
        assert!(asked.contains(r#"{"input":{"prompt":"月夜の階段","size":[1152,1536],"model":"any-model"}}"#));
        assert!(download.await.unwrap()[0].starts_with("GET /a.png "));
        profile.url = Some(format!("http://{free}/"));
        assert!(http(&profile, &request(vec![]), "").await.is_err());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_command_can_make_the_picture() {
        let folder = std::env::temp_dir();
        let mut request = request(vec![reference()]);
        request.output = folder.join(format!("made-{}.png", uuid::Uuid::new_v4().simple()));
        let mut profile = profile(ImageKind::Command, "", String::new());
        profile.command = Some(r#"test "$WIDTH $API_KEY" = "1152 secret" && grep -q 月夜 "$PROMPT_FILE" && cp "$REFERENCES" "$OUTPUT""#.into());
        command(&folder, &profile, &request, "secret").await.unwrap();
        assert_eq!(std::fs::read(&request.output).unwrap(), std::fs::read(&request.references[0]).unwrap());
        std::fs::remove_file(&request.output).unwrap();
        std::fs::remove_file(&request.references[0]).unwrap();
        profile.command = Some("echo broken >&2; exit 3".into());
        assert_eq!(command(&folder, &profile, &request, "").await.unwrap_err().detail.unwrap().trim(), "broken");
    }

    #[tokio::test]
    async fn emptied_fields_fall_back_to_the_usual_values() {
        let answer = || (200, json!({"data": [{"b64_json": BASE64.encode(PICTURE)}]}).to_string().into_bytes());
        let (base, task) = service(vec![answer(), answer()]).await;
        let mut profile = profile(ImageKind::Openai, " ", base.clone());
        profile.quality = Some(String::new());
        assert_eq!(openai(&profile, &request(vec![]), "secret").await.unwrap(), PICTURE);
        (profile.kind, profile.body, profile.result) = (ImageKind::Http, Some(String::new()), Some(" ".into()));
        assert_eq!(http(&profile, &request(vec![]), "").await.unwrap(), PICTURE);
        let asked = task.await.unwrap();
        assert!(asked[0].contains(r#""model":"gpt-image-2""#) && asked[0].contains(r#""quality":"high""#), "{}", asked[0]);
        assert!(asked[1].ends_with(r#"{"prompt":"月夜の階段"}"#), "{}", asked[1]);
    }

    #[tokio::test]
    async fn a_refused_key_is_explained() {
        let (base, _) = service(vec![(401, b"{\"error\": \"bad key\"}".to_vec())]).await;
        let failure = openai(&profile(ImageKind::Openai, "gpt-image-2", base), &request(vec![]), "wrong").await.unwrap_err();
        assert!(failure.message.contains("キー"));
        assert!(failure.detail.unwrap().contains("bad key"));
    }
}
