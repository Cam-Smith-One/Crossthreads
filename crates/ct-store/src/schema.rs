//! SQLite schema: the single index DB (ADR-007).
//!
//! One file holds conversations, messages, and an FTS5 index over message
//! content. `sqlite-vec` embeddings will join this same DB later — keeping one
//! store to back up, sync, or purge.

/// Bumped when the schema changes; the store refuses to open a newer version.
pub const SCHEMA_VERSION: i64 = 17;

/// Executed once on open. Idempotent (`IF NOT EXISTS`); FTS5 stays in sync with
/// `messages` via triggers so callers only ever touch the base table.
pub const SCHEMA_SQL: &str = r#"
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS conversations (
    id                 TEXT PRIMARY KEY,
    tool               TEXT NOT NULL,
    kind               TEXT NOT NULL DEFAULT 'thread',
    project            TEXT,
    model              TEXT,
    started_at         TEXT,
    ended_at           TEXT,
    git_branch         TEXT,
    git_commit         TEXT,
    source_path        TEXT NOT NULL,
    source_offset      INTEGER,
    source_fingerprint TEXT NOT NULL,
    content_hash       TEXT NOT NULL UNIQUE,
    title              TEXT,
    message_count      INTEGER NOT NULL,
    indexed_at         TEXT NOT NULL,
    -- Legacy (schema v4) flag columns. User state now lives in `user_state`
    -- keyed by `session_key`; these remain only so old rows still read.
    bookmarked         INTEGER NOT NULL DEFAULT 0,
    pinned             INTEGER NOT NULL DEFAULT 0,
    -- Stable identity for user state: constant as a conversation grows, unlike
    -- the content-hash `id`. See ct_core::hash::session_key.
    session_key        TEXT NOT NULL DEFAULT '',
    -- v9: machine-independent repository identity (ct_core::repo), so sessions
    -- group by repository across devices and worktrees. NULL until resolved.
    repo_key           TEXT
);

-- Indexes on columns that have existed since v1. Indexes on columns added by
-- migration (`kind`, `session_key`) are created in code AFTER those ALTERs run,
-- because on an upgrading DB the column does not exist yet at this point.
CREATE INDEX IF NOT EXISTS idx_conversations_tool    ON conversations(tool);
CREATE INDEX IF NOT EXISTS idx_conversations_project ON conversations(project);

-- Durable user state (bookmarks, pins), kept SEPARATE from the rebuildable
-- index and keyed by the stable `session_key`. Deleting/rebuilding the index
-- does not touch this table, and a continuing conversation keeps its flags.
CREATE TABLE IF NOT EXISTS user_state (
    session_key TEXT PRIMARY KEY,
    bookmarked  INTEGER NOT NULL DEFAULT 0,
    pinned      INTEGER NOT NULL DEFAULT 0,
    updated_at  TEXT NOT NULL,
    note        TEXT NOT NULL DEFAULT '',
    tags        TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS messages (
    rowid           INTEGER PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    seq             INTEGER NOT NULL,
    role            TEXT NOT NULL,
    content         TEXT NOT NULL,
    timestamp       TEXT,
    -- v8: agent actions in this message — a JSON array of tool-call names
    -- (e.g. ["Edit","Bash"]). Connectors parse these; persisted for the
    -- behavioral metrics (delegation signal). NULL on pre-v8 rows until reindex.
    tool_calls      TEXT
);

CREATE INDEX IF NOT EXISTS idx_messages_convo ON messages(conversation_id);

-- External-content FTS5 over message bodies; kept in sync by the triggers below.
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
    content,
    content='messages',
    content_rowid='rowid'
);

CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
    INSERT INTO messages_fts(rowid, content) VALUES (new.rowid, new.content);
END;

CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
    INSERT INTO messages_fts(messages_fts, rowid, content) VALUES('delete', old.rowid, old.content);
END;

CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE ON messages BEGIN
    INSERT INTO messages_fts(messages_fts, rowid, content) VALUES('delete', old.rowid, old.content);
    INSERT INTO messages_fts(rowid, content) VALUES (new.rowid, new.content);
END;

-- Semantic vectors, one per message, in the same DB (ADR-007). Stored as raw
-- little-endian f32 BLOBs; brute-force cosine KNN for now, with sqlite-vec ANN
-- as a drop-in once corpora outgrow a linear scan.
CREATE TABLE IF NOT EXISTS embeddings (
    message_rowid INTEGER PRIMARY KEY REFERENCES messages(rowid) ON DELETE CASCADE,
    model         TEXT NOT NULL,
    dim           INTEGER NOT NULL,
    vec           BLOB NOT NULL
);

-- Tombstones for "forget this thread" (FR-PRIV). Keyed by the stable
-- session_key so a forgotten conversation stays forgotten across re-indexing,
-- even though its source file still exists on disk.
CREATE TABLE IF NOT EXISTS forgotten (
    session_key  TEXT PRIMARY KEY,
    forgotten_at TEXT NOT NULL
);

-- Small key→value store for app state that should survive re-indexing but isn't
-- worth its own table (e.g. the cached weekly review). Additive; old binaries
-- simply ignore it.
CREATE TABLE IF NOT EXISTS meta_kv (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

-- v9: threads (SPEC §6.1). A thread is a piece of work: one or more sessions
-- linked across tools. Durable like `user_state` and keyed by `session_key`, so
-- rebuilding the index never loses them. A session with no row in
-- `thread_sessions` is a thread of one.
CREATE TABLE IF NOT EXISTS threads (
    id         TEXT PRIMARY KEY,
    title      TEXT,
    status     TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS thread_sessions (
    session_key TEXT PRIMARY KEY,
    thread_id   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_thread_sessions_thread ON thread_sessions(thread_id);

-- A typed edge between two sessions. `from_key` is the earlier session.
-- `state` is 'applied' (the sessions share a thread) or 'suggested' (shown to
-- the user, not yet acted on).
CREATE TABLE IF NOT EXISTS links (
    from_key   TEXT NOT NULL,
    to_key     TEXT NOT NULL,
    kind       TEXT NOT NULL,
    origin     TEXT NOT NULL,
    confidence REAL NOT NULL DEFAULT 1.0,
    state      TEXT NOT NULL DEFAULT 'applied',
    created_at TEXT NOT NULL,
    PRIMARY KEY (from_key, to_key)
);

-- Pairs the user has said are not the same work, so detection never proposes
-- them again. Stored with a_key < b_key.
CREATE TABLE IF NOT EXISTS link_rejections (
    a_key TEXT NOT NULL,
    b_key TEXT NOT NULL,
    PRIMARY KEY (a_key, b_key)
);

-- Sessions the link detector has already examined.
CREATE TABLE IF NOT EXISTS link_scans (
    session_key TEXT PRIMARY KEY,
    scanned_at  TEXT NOT NULL
);

-- v10: rooms (SPEC §6.4). Agents and the human exchange messages in a room;
-- durable, and separate from the rebuildable index. Times are epoch seconds.
CREATE TABLE IF NOT EXISTS room_messages (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    ts        INTEGER NOT NULL,
    room      TEXT NOT NULL,
    author    TEXT NOT NULL,
    recipient TEXT,
    text      TEXT NOT NULL,
    human     INTEGER NOT NULL DEFAULT 0,
    -- The device a message came from, and its id there. Both NULL for a
    -- message posted on this device (SPEC FR-ROOM-08).
    device     TEXT,
    origin_seq INTEGER
);
CREATE INDEX IF NOT EXISTS idx_room_messages_room ON room_messages(room, id);

-- Local provider preferences and idempotent receipts. Never store API keys here.
CREATE TABLE IF NOT EXISTS room_provider_config (
    provider TEXT PRIMARY KEY,
    model TEXT NOT NULL,
    base_url TEXT NOT NULL,
    stored_key INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS grok_room_routing (
    room TEXT PRIMARY KEY,
    url TEXT NOT NULL,
    bot TEXT NOT NULL,
    enabled_at INTEGER NOT NULL,
    existing_tasks INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS grok_payloads (
    remote_id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    brief TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS grok_jobs (
    task TEXT PRIMARY KEY,
    room TEXT NOT NULL,
    remote_id TEXT NOT NULL,
    url TEXT NOT NULL,
    bot TEXT NOT NULL,
    status TEXT NOT NULL,
    message TEXT NOT NULL,
    source_task TEXT NOT NULL,
    retry_request TEXT NOT NULL,
    polled INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS grok_pending ON grok_jobs(status, polled);
CREATE TABLE IF NOT EXISTS workspace_reviews (
    id TEXT PRIMARY KEY,
    room TEXT NOT NULL,
    task TEXT NOT NULL,
    head TEXT NOT NULL,
    base TEXT NOT NULL,
    reviewer TEXT NOT NULL,
    assignee TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'requested',
    answered INTEGER,
    response TEXT,
    request_id TEXT NOT NULL,
    UNIQUE(room,request_id)
);
CREATE INDEX IF NOT EXISTS workspace_reviews_task ON workspace_reviews(room,task);
CREATE INDEX IF NOT EXISTS workspace_reviews_pending ON workspace_reviews(room,reviewer) WHERE state='requested';
CREATE TRIGGER IF NOT EXISTS workspace_review_answer AFTER INSERT ON room_messages
WHEN NEW.human=0 AND NEW.recipient IN ('human','you')
AND (NEW.text LIKE 'APPROVE rv_%' OR NEW.text LIKE 'REQUEST_CHANGES rv_%')
BEGIN
  UPDATE workspace_reviews
     SET state=CASE WHEN substr(NEW.text,1,8)='APPROVE ' THEN 'approved' ELSE 'changes_requested' END,
         answered=NEW.ts, response=substr(NEW.text,1,8000)
   WHERE state='requested' AND room=NEW.room
     AND reviewer=CASE WHEN COALESCE(NEW.device,'')='' THEN NEW.author ELSE NEW.author||'@'||NEW.device END
     AND trim(substr(NEW.text,1,instr(NEW.text||char(10),char(10))-1),char(13)) IN
        ('APPROVE '||id||' '||head||' '||task, 'REQUEST_CHANGES '||id||' '||head||' '||task);
END;
CREATE TABLE IF NOT EXISTS workspace_task_receipts (
    room TEXT NOT NULL,
    request_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    PRIMARY KEY (room, request_id)
);
CREATE TABLE IF NOT EXISTS room_task_posts (
    message_id INTEGER NOT NULL REFERENCES room_messages(id) ON DELETE CASCADE,
    task_id TEXT NOT NULL,
    PRIMARY KEY(task_id,message_id)
);
CREATE INDEX IF NOT EXISTS idx_room_task_posts_message ON room_task_posts(message_id);
CREATE TABLE IF NOT EXISTS room_provider_turns (
    request_id TEXT PRIMARY KEY,
    fingerprint TEXT NOT NULL,
    user_id INTEGER NOT NULL REFERENCES room_messages(id) ON DELETE CASCADE,
    reply_id INTEGER NOT NULL REFERENCES room_messages(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_provider_turn_reply ON room_provider_turns(reply_id);

-- Who has taken part in a room, how far each has read, and (when a hook has
-- told us) which session each one is.
CREATE TABLE IF NOT EXISTS room_agents (
    room            TEXT NOT NULL,
    name            TEXT NOT NULL,
    cursor          INTEGER NOT NULL DEFAULT 0,
    seen            INTEGER NOT NULL DEFAULT 0,
    transcript_path TEXT,
    PRIMARY KEY (room, name)
);

-- v12: thread state shared with the user's other devices (SPEC §6.7). Only
-- the organisation travels: names, status, which sessions belong together and
-- notes. Transcripts stay on the device that has them. Each field carries the
-- time it was set (epoch ms) and the device that set it; the latest wins.
CREATE TABLE IF NOT EXISTS shared_threads (
    id        TEXT PRIMARY KEY,
    title     TEXT,
    title_at  INTEGER NOT NULL DEFAULT 0,
    title_by  TEXT NOT NULL DEFAULT '',
    status    TEXT,
    status_at INTEGER NOT NULL DEFAULT 0,
    status_by TEXT NOT NULL DEFAULT '',
    updated   INTEGER NOT NULL DEFAULT 0
);

-- "This device's thread `part` belongs to the shared thread `thread_id`."
-- Lets one piece of work span machines. `removed` undoes it.
CREATE TABLE IF NOT EXISTS shared_thread_parts (
    device    TEXT NOT NULL,
    part      TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    -- The device the thread it joins lives on.
    thread_device TEXT NOT NULL DEFAULT '',
    removed   INTEGER NOT NULL DEFAULT 0,
    at        INTEGER NOT NULL,
    by        TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (device, part)
);
CREATE INDEX IF NOT EXISTS idx_shared_parts_thread ON shared_thread_parts(thread_id);

-- Notes on a thread, written by the user or by agents: decisions, open todos,
-- context worth keeping. Shared with the user's other devices.
CREATE TABLE IF NOT EXISTS thread_notes (
    id        TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    kind      TEXT NOT NULL,
    text      TEXT NOT NULL,
    author    TEXT NOT NULL DEFAULT '',
    device    TEXT NOT NULL DEFAULT '',
    created   INTEGER NOT NULL,
    removed   INTEGER NOT NULL DEFAULT 0,
    updated   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_thread_notes_thread ON thread_notes(thread_id);

-- v14: a room's task board (SPEC §6.10). Shared with devices that may message.
CREATE TABLE IF NOT EXISTS room_tasks (
    id         TEXT PRIMARY KEY,
    room       TEXT NOT NULL,
    title      TEXT NOT NULL,
    brief      TEXT NOT NULL DEFAULT '',
    owner      TEXT NOT NULL DEFAULT '',
    status     TEXT NOT NULL,
    result     TEXT NOT NULL DEFAULT '',
    files      TEXT NOT NULL DEFAULT '[]',
    created_by TEXT NOT NULL DEFAULT '',
    device     TEXT NOT NULL DEFAULT '',
    created    INTEGER NOT NULL,
    updated    INTEGER NOT NULL,
    updated_by TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_room_tasks_room ON room_tasks(room, created);
CREATE INDEX IF NOT EXISTS idx_room_tasks_updated ON room_tasks(updated);

-- Time-limited reservations on files or folders (absolute paths on this device).
CREATE TABLE IF NOT EXISTS claims (
    path    TEXT PRIMARY KEY,
    holder  TEXT NOT NULL,
    room    TEXT NOT NULL,
    expires INTEGER NOT NULL
);
"#;
