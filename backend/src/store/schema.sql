CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS user_preferences (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  writing_font TEXT NOT NULL CHECK (writing_font IN ('zhenkai', 'wenkai', 'courier', 'system'))
);

CREATE TABLE IF NOT EXISTS nodes (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES nodes(id) ON DELETE CASCADE, -- NULL 表示顶层节点
  sort_key TEXT NOT NULL COLLATE BINARY, -- Fractional Indexing (Base62)
  content TEXT NOT NULL DEFAULT '',      -- 行内纯文本或受控轻量标记
  note TEXT NOT NULL DEFAULT '',         -- 节点备注
  is_completed INTEGER NOT NULL DEFAULT 0,
  is_collapsed INTEGER NOT NULL DEFAULT 0,
  color TEXT,                            -- 可选颜色标记
  layout TEXT NOT NULL DEFAULT 'list' CHECK (layout IN ('list', 'board')),
  version INTEGER NOT NULL DEFAULT 1,
  deleted_at INTEGER,                    -- 软删除时间戳（回收站）
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_nodes_parent_sort
  ON nodes(owner_id, parent_id, sort_key) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_nodes_owner_deleted
  ON nodes(owner_id, deleted_at);

-- 全文索引：使用 trigram 原生支持中文任意 3 字以上子串匹配
CREATE VIRTUAL TABLE IF NOT EXISTS nodes_fts USING fts5(
  content,
  note,
  content='nodes',
  content_rowid='rowid',
  tokenize='trigram'
);

CREATE TRIGGER IF NOT EXISTS nodes_ai AFTER INSERT ON nodes BEGIN
  INSERT INTO nodes_fts(rowid, content, note) VALUES (new.rowid, new.content, new.note);
END;
CREATE TRIGGER IF NOT EXISTS nodes_ad AFTER DELETE ON nodes BEGIN
  INSERT INTO nodes_fts(nodes_fts, rowid, content, note) VALUES ('delete', old.rowid, old.content, old.note);
END;
CREATE TRIGGER IF NOT EXISTS nodes_au AFTER UPDATE OF content, note ON nodes BEGIN
  INSERT INTO nodes_fts(nodes_fts, rowid, content, note) VALUES ('delete', old.rowid, old.content, old.note);
  INSERT INTO nodes_fts(rowid, content, note) VALUES (new.rowid, new.content, new.note);
END;

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, -- SHA-256(raw_token)，禁止明文落盘
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_exp ON sessions(expires_at);

-- 节点级分享链接（支持只读 / 编辑、可选密码与过期时间）
CREATE TABLE IF NOT EXISTS shares (
  id TEXT PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,            -- >= 24 字节 CSPRNG Base64URL（供创建者重新复制链接）
  root_node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission TEXT NOT NULL CHECK (permission IN ('read', 'edit')),
  require_login INTEGER NOT NULL DEFAULT 0,
  password_hash TEXT,                    -- 可选 Argon2 密码
  expires_at INTEGER,                    -- NULL = 永不过期
  is_revoked INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shares_root ON shares(root_node_id);

-- 本地附件（防路径穿越与 XSS）
CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  node_id TEXT REFERENCES nodes(id) ON DELETE SET NULL,
  storage_name TEXT NOT NULL UNIQUE,     -- 仅使用 UUID + 受控扩展名，禁止拼接用户文件名
  original_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,                  -- 支持内容去重
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_attachments_node ON attachments(owner_id,node_id,sha256);
CREATE TABLE IF NOT EXISTS attachment_deletions (
  attachment_id TEXT PRIMARY KEY REFERENCES attachments(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  deletion_id TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_attachment_deletions_node ON attachment_deletions(node_id);
CREATE INDEX IF NOT EXISTS idx_shares_creator ON shares(created_by);
CREATE TABLE IF NOT EXISTS share_grants (
  token_hash TEXT PRIMARY KEY,
  share_id TEXT NOT NULL REFERENCES shares(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);



CREATE TABLE IF NOT EXISTS attachment_thumbnails (
  attachment_id TEXT PRIMARY KEY REFERENCES attachments(id) ON DELETE CASCADE,
  mime_type TEXT NOT NULL,
  data BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS attachment_large_thumbnails (
  attachment_id TEXT PRIMARY KEY REFERENCES attachments(id) ON DELETE CASCADE,
  mime_type TEXT NOT NULL,
  data BLOB NOT NULL
);

CREATE TABLE IF NOT EXISTS node_mirrors (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES nodes(id) ON DELETE CASCADE,
  target_node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  sort_key TEXT NOT NULL COLLATE BINARY,
  created_at INTEGER NOT NULL
);


CREATE INDEX IF NOT EXISTS idx_mirror_parent ON node_mirrors(owner_id, parent_id, sort_key);
CREATE INDEX IF NOT EXISTS idx_mirror_target ON node_mirrors(owner_id, target_node_id);

-- Yjs V1 full state, created lazily so existing plain-text nodes need no conversion.
CREATE TABLE IF NOT EXISTS node_documents (
  node_id TEXT PRIMARY KEY REFERENCES nodes(id) ON DELETE CASCADE,
  state TEXT NOT NULL
);

-- Membership records the exact subtree affected by one delete operation.
CREATE TABLE IF NOT EXISTS trash_members (
    node_id TEXT PRIMARY KEY REFERENCES nodes(id) ON DELETE CASCADE,
    root_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    batch_id TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trash_batch ON trash_members(batch_id);
CREATE INDEX IF NOT EXISTS idx_trash_root ON trash_members(root_id) WHERE node_id=root_id;


-- Keep references out of the shared plain text and collaboration stream.
CREATE TABLE IF NOT EXISTS node_links (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    target TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    offset INTEGER NOT NULL CHECK(offset>=0)
);
CREATE INDEX IF NOT EXISTS idx_links_source ON node_links(source);
CREATE INDEX IF NOT EXISTS idx_links_target ON node_links(target);


CREATE TABLE IF NOT EXISTS bookmarks(
 owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('node','search')),
 value TEXT NOT NULL,
 PRIMARY KEY(owner,kind,value)
);


CREATE TABLE IF NOT EXISTS node_meta (
    node_id TEXT PRIMARY KEY REFERENCES nodes(id) ON DELETE CASCADE,
    value TEXT NOT NULL CHECK (json_valid(value))
);


-- Owner-only filing state. Soft deletion and undo retain the association.
CREATE TABLE IF NOT EXISTS inbox_entries (
    node_id TEXT PRIMARY KEY REFERENCES nodes(id) ON DELETE CASCADE
);

-- Calendar periods identify ordinary, renameable outline nodes. A manually
-- written title is never used as a key, even when it looks like a date.
CREATE TABLE IF NOT EXISTS calendar_notes (
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    period TEXT NOT NULL,
    node_id TEXT NOT NULL UNIQUE REFERENCES nodes(id) ON DELETE CASCADE,
    PRIMARY KEY(owner_id, period)
);

CREATE TABLE IF NOT EXISTS node_comments (
    id TEXT PRIMARY KEY,
    node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    shared INTEGER NOT NULL CHECK(shared IN (0,1)),
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS comment_thread ON node_comments(node_id, id);
