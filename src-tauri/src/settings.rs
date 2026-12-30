//! Preferences, including the drawing models and image services a person can add.

use std::{collections::BTreeMap, path::PathBuf, sync::RwLock};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use crate::{
    error::{Failure, Result},
    paths,
};

/// How deeply an artist thinks unless the person chooses otherwise. Slower, but the picture comes first.
const EFFORT: &str = "max";

/// Goes up when a default changes, because settings are saved together with their defaults.
const REVISION: u32 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AgentKind {
    Claude,
    Codex,
    Custom,
}

/// How the output of a custom command is read.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OutputFormat {
    #[default]
    Text,
    Claude,
    Codex,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentProfile {
    pub id: String,
    pub name: String,
    pub kind: AgentKind,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
    /// Another executable, or the whole command line of a custom agent.
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default)]
    pub format: OutputFormat,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ImageKind {
    Codex,
    Openai,
    Gemini,
    Http,
    Command,
    None,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageProfile {
    pub id: String,
    pub name: String,
    pub kind: ImageKind,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub quality: Option<String>,
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    /// JSON body with placeholders for services without a dedicated adapter.
    #[serde(default)]
    pub body: Option<String>,
    /// Where the image is in the response, for example `data.0.b64_json`.
    #[serde(default)]
    pub result: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// The defaults that these settings know. Files from before have none.
    #[serde(default)]
    revision: u32,
    pub agents: Vec<AgentProfile>,
    pub images: Vec<ImageProfile>,
    pub agent: String,
    pub image: String,
    pub library: PathBuf,
    /// Another copy of the lets-drawing skill, for people who develop it.
    pub skill: Option<PathBuf>,
    /// Wishes that apply to every artwork.
    pub taste: Vec<String>,
    pub theme: String,
    pub welcomed: bool,
    /// Whether the app looks for newer versions and downloads them by itself.
    pub updates: bool,
}

/// A field of the settings that was emptied counts as not set.
pub fn filled(field: &Option<String>) -> Option<&str> {
    field.as_deref().map(str::trim).filter(|text| !text.is_empty())
}

fn agent(id: &str, name: &str, kind: AgentKind, model: Option<&str>) -> AgentProfile {
    AgentProfile {
        id: id.into(),
        name: name.into(),
        kind,
        model: model.map(Into::into),
        effort: Some(EFFORT.into()),
        command: None,
        args: vec![],
        env: BTreeMap::new(),
        format: OutputFormat::Text,
    }
}

fn image(id: &str, name: &str, kind: ImageKind, model: Option<&str>) -> ImageProfile {
    ImageProfile {
        id: id.into(),
        name: name.into(),
        kind,
        model: model.map(Into::into),
        url: None,
        quality: None,
        command: None,
        headers: BTreeMap::new(),
        body: None,
        result: None,
    }
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            revision: REVISION,
            agents: vec![
                agent("claude-opus", "Claude Opus 5.6", AgentKind::Claude, Some("claude-opus-5-6")),
                agent("claude-fable", "Claude Fable 5.2", AgentKind::Claude, Some("claude-fable-5-2")),
                agent("claude-sonnet", "Claude Sonnet 5.6", AgentKind::Claude, Some("claude-sonnet-5-6")),
                agent("codex", "Codex", AgentKind::Codex, None),
            ],
            images: vec![
                image("codex", "Codex の画像生成", ImageKind::Codex, None),
                image("openai", "OpenAI 画像 API", ImageKind::Openai, Some("gpt-image-2")),
                image("gemini", "Gemini 画像 API", ImageKind::Gemini, Some("gemini-3-pro-image")),
                image("none", "使わない", ImageKind::None, None),
            ],
            agent: "claude-opus".into(),
            image: "codex".into(),
            library: paths::default_library(),
            skill: None,
            taste: vec![],
            theme: "dark".into(),
            welcomed: false,
            updates: true,
        }
    }
}

impl Settings {
    /// Settings of an earlier version take over the new defaults wherever they still have
    /// the old ones. Anything else was chosen by the person and stays.
    fn renewed(mut self) -> Self {
        if self.revision < 1 {
            for agent in self.agents.iter_mut().filter(|a| a.kind != AgentKind::Custom) {
                let before = if agent.id == "claude-sonnet" { None } else { Some("high") };
                if filled(&agent.effort) == before {
                    agent.effort = Some(EFFORT.into());
                }
            }
        }
        self.revision = REVISION;
        self
    }
}

pub struct Store {
    file: PathBuf,
    value: RwLock<Settings>,
}

impl Store {
    pub fn open(app: &AppHandle) -> Result<Self> {
        let file = paths::data(app)?.join("settings.json");
        let value = match std::fs::read(&file) {
            Ok(bytes) => match serde_json::from_slice::<Settings>(&bytes) {
                Ok(settings) => settings.renewed(),
                Err(_) => {
                    // Keep an unreadable file for recovery instead of overwriting it.
                    let _ = std::fs::rename(&file, file.with_extension("broken.json"));
                    Settings::default()
                }
            },
            Err(_) => Settings::default(),
        };
        Ok(Self { file, value: RwLock::new(value) })
    }

    pub fn get(&self) -> Settings {
        self.value.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn set(&self, mut value: Settings) -> Result<()> {
        value.revision = REVISION;
        paths::write_atomic(&self.file, &serde_json::to_vec_pretty(&value)?)?;
        *self.value.write().unwrap_or_else(|e| e.into_inner()) = value;
        Ok(())
    }
}

pub fn current(app: &AppHandle) -> Settings {
    app.state::<Store>().get()
}

#[tauri::command]
pub fn settings_get(store: State<Store>) -> Settings {
    store.get()
}

#[tauri::command]
pub fn settings_set(store: State<Store>, value: Settings) -> Result<()> {
    store.set(value)
}

const SERVICE: &str = "dev.letsdrawing.studio";

/// API keys live in the system's credential store, never in the settings file.
pub fn secret(id: &str) -> Option<String> {
    keyring::Entry::new(SERVICE, id).ok()?.get_password().ok()
}

#[tauri::command]
pub async fn secret_set(id: String, value: String) -> Result<()> {
    let entry = keyring::Entry::new(SERVICE, &id).map_err(|e| Failure::with("キーの保管場所を開けませんでした", e))?;
    entry.set_password(value.trim()).map_err(|e| Failure::with("キーを保存できませんでした", e))
}

#[tauri::command]
pub async fn secret_exists(id: String) -> bool {
    secret(&id).is_some()
}

#[tauri::command]
pub async fn secret_delete(id: String) -> Result<()> {
    match keyring::Entry::new(SERVICE, &id).and_then(|e| e.inner.delete_credential()) {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(Failure::with("キーを削除できませんでした", e)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn efforts(settings: &Settings) -> Vec<Option<&str>> {
        settings.agents.iter().map(|a| a.effort.as_deref()).collect()
    }

    #[test]
    fn artists_think_as_deeply_as_they_can_unless_told_otherwise() {
        assert_eq!(efforts(&Settings::default()), [Some("max"); 4]);
        // Saved by an earlier version, in which the person had only changed Codex. It also has an option that is gone.
        let saved = r#"{"agent": "claude-opus", "confine": true, "agents": [
            {"id": "claude-opus", "name": "A", "kind": "claude", "effort": "high"},
            {"id": "claude-sonnet", "name": "B", "kind": "claude", "effort": null},
            {"id": "codex", "name": "C", "kind": "codex", "effort": "medium"},
            {"id": "own", "name": "D", "kind": "custom", "effort": "high"}]}"#;
        let old: Settings = serde_json::from_str(saved).unwrap();
        let mut settings = old.renewed();
        // What it did not know is as for a new person.
        assert!(settings.updates);
        assert_eq!(efforts(&settings), [Some("max"), Some("max"), Some("medium"), Some("high")]);
        // From now on the former default is a choice like any other.
        settings.agents[0].effort = Some("high".into());
        settings.agents[1].effort = None;
        let again: Settings = serde_json::from_str(&serde_json::to_string(&settings).unwrap()).unwrap();
        assert_eq!(efforts(&again.renewed()), [Some("high"), None, Some("medium"), Some("high")]);
    }
}
