use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Address {
    pub name: String,
    pub email: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct NormalizedAttachment {
    pub name: String,
    pub mime: String,
    pub size: usize,
    pub cid: Option<String>,
    pub inline: bool,
    #[serde(skip)]
    pub data: Vec<u8>,
}

/// Mensaje normalizado, independiente del formato de origen (equivale a `NormalizedMessage` de types.ts).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NormalizedMessage {
    pub message_id: Option<String>,
    pub in_reply_to: Option<String>,
    pub references: Vec<String>,
    pub subject: String,
    pub from: Option<Address>,
    pub to: Vec<Address>,
    pub cc: Vec<Address>,
    pub bcc: Vec<Address>,
    /// Milisegundos UTC; `None` si la cabecera es ilegible (nunca "ahora").
    pub date: Option<i64>,
    pub text: String,
    pub html: Option<String>,
    pub headers: String,
    pub attachments: Vec<NormalizedAttachment>,
    pub folder: String,
    pub labels: Vec<String>,
    pub unread: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SourceKind { Eml, Msg, Mbox, Pst, Folder, Imap }

impl SourceKind {
    pub fn as_str(&self) -> &'static str {
        match self { Self::Eml => "eml", Self::Msg => "msg", Self::Mbox => "mbox", Self::Pst => "pst", Self::Folder => "folder", Self::Imap => "imap" }
    }
    pub fn parse(s: &str) -> Self {
        match s { "eml" => Self::Eml, "msg" => Self::Msg, "mbox" => Self::Mbox, "pst" => Self::Pst, "imap" => Self::Imap, _ => Self::Folder }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceInfo { pub id: i64, pub kind: SourceKind, pub name: String, pub path: Option<String>, pub added: i64, pub message_count: i64, pub temporary: bool }

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderInfo { pub id: i64, pub source_id: i64, pub path: String, pub name: String, pub depth: i64, pub count: i64, pub unread: i64 }

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentInfo { pub id: i64, pub message_id: i64, pub name: String, pub mime: String, pub size: i64, pub cid: Option<String>, pub inline: bool }

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageRow {
    pub id: i64, pub thread_id: String, pub source_id: i64, pub folder_id: i64, pub subject: String,
    pub from_name: String, pub from_email: String, pub to_text: String, pub date: Option<i64>, pub snippet: String,
    pub has_attachments: bool, pub unread: bool, pub thread_count: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageFull {
    #[serde(flatten)]
    pub row: MessageRow,
    pub to: Vec<Address>, pub cc: Vec<Address>, pub bcc: Vec<Address>,
    pub text: String, pub html: Option<String>, pub headers: String, pub folder_path: String,
    pub labels: Vec<String>,
    /// Etiquetas puestas por el usuario (locales).
    pub user_labels: Vec<String>,
    pub attachments: Vec<AttachmentInfo>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ListFilter {
    pub source_id: Option<i64>, pub folder_id: Option<i64>, pub query: Option<String>,
    pub unread_only: bool, pub with_attachments: bool, pub sort: Option<String>, pub grouped: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportProgress {
    pub job_id: i64, pub file: String, pub phase: String,
    pub processed: i64, pub added: i64, pub duplicates: i64, pub failed: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LabelCount { pub label: String, pub count: i64 }
