use serde::Serialize;

/// An error shown to the person. The message is written for someone who does not
/// know how the app works, the detail is for reports.
#[derive(Debug, Clone, Serialize)]
pub struct Failure {
    pub message: String,
    pub detail: Option<String>,
}

pub type Result<T> = std::result::Result<T, Failure>;

impl Failure {
    pub fn new(message: impl Into<String>) -> Self {
        Self { message: message.into(), detail: None }
    }

    pub fn with(message: impl Into<String>, detail: impl ToString) -> Self {
        Self { message: message.into(), detail: Some(detail.to_string()) }
    }
}

impl<E: Into<anyhow::Error>> From<E> for Failure {
    fn from(error: E) -> Self {
        let error: anyhow::Error = error.into();
        Self { message: "処理を完了できませんでした".into(), detail: Some(format!("{error:#}")) }
    }
}
