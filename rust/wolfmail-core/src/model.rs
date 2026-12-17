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
