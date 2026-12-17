CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS sources (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, path TEXT, added INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS folders (
  id INTEGER PRIMARY KEY, source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  path TEXT NOT NULL, name TEXT NOT NULL, depth INTEGER NOT NULL,
  UNIQUE (source_id, path)
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
  dedup_key TEXT NOT NULL,
  message_id TEXT, in_reply_to TEXT, thread_id TEXT NOT NULL, subject_norm TEXT NOT NULL,
  subject TEXT NOT NULL, from_name TEXT NOT NULL, from_email TEXT NOT NULL,
  to_text TEXT NOT NULL, cc_text TEXT NOT NULL,
  to_json TEXT NOT NULL, cc_json TEXT NOT NULL, bcc_json TEXT NOT NULL,
  date INTEGER, snippet TEXT NOT NULL, body_text TEXT NOT NULL, body_html TEXT,
  headers TEXT NOT NULL, labels TEXT NOT NULL,
  has_attachments INTEGER NOT NULL DEFAULT 0, unread INTEGER NOT NULL DEFAULT 0,
  UNIQUE (source_id, dedup_key)
);
CREATE INDEX IF NOT EXISTS idx_msg_folder_date ON messages (folder_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_msg_source_date ON messages (source_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_msg_thread ON messages (thread_id, date);
CREATE INDEX IF NOT EXISTS idx_msg_mid ON messages (message_id);
CREATE INDEX IF NOT EXISTS idx_msg_subj ON messages (subject_norm);
CREATE TABLE IF NOT EXISTS msg_refs (
  source_id INTEGER NOT NULL, message_id TEXT NOT NULL, thread_id TEXT NOT NULL, PRIMARY KEY (source_id, message_id, thread_id)
);
CREATE INDEX IF NOT EXISTS idx_refs_mid ON msg_refs (message_id);
CREATE TABLE IF NOT EXISTS attachments (
  id INTEGER PRIMARY KEY,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
  cid TEXT, inline INTEGER NOT NULL DEFAULT 0, hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_att_msg ON attachments (message_id);
CREATE TABLE IF NOT EXISTS user_labels (
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE, label TEXT NOT NULL,
  PRIMARY KEY (message_id, label)
);
CREATE INDEX IF NOT EXISTS idx_ulabel ON user_labels (label);
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  subject, sender, recipients, body, tokenize = 'unicode61 remove_diacritics 2'
);
