# Project Specification: FlowCore (Intranet Offline WorkFlowy Clone)

## 1. 目标与硬性约束
构建一个对标 WorkFlowy 核心体验的**企业内网纯离线多用户大纲笔记系统**，满足：
- **高性能**：Rust 后端 + SQLite WAL + 虚拟列表，支持单用户数万节点毫秒级 Zoom 与瞬时搜索。
- **跨平台**：同一套代码可编译为 Linux / Windows / macOS 单二进制；最终交付纯离线 Docker 镜像（兼容 amd64 / arm64）。
- **零外部依赖（硬规则）**：禁止任何运行时外链（禁止 Google Fonts、外链 CDN、外部图标 URL、在线遥测或统计脚本）；所有字体/图标/JS/CSS 必须本地打包并通过 `rust-embed` 内嵌进后端二进制。
- **简洁架构**：前端构建产物位于 `frontend/dist`，后端服务同时托管 API、WebSocket 与 SPA fallback。

## 2. 技术栈
- **Backend (`backend/`)**：
  - Rust stable, `axum`, `tokio`, `tower-http`, `serde`, `serde_json`, `tracing`, `tracing-subscriber`
  - `rusqlite`（启用 `bundled`，并在启动测试中校验 FTS5 `trigram` 可用，必要时启用 `bundled-full`）
  - 读操作走连接池（如 `r2d2_sqlite` / 多只读连接），写操作通过 `tokio::sync::mpsc` 发送至单一专用写线程事务执行（Single-Writer Actor），消除 `SQLITE_BUSY`
  - `rust-embed` + `mime_guess`（静态资源内嵌与 SPA fallback）
  - `argon2`, `sha2`, `rand`, `uuid`（ID 使用 UUIDv7 或 ULID）
  - P2 阶段引入 `yrs`（与前端 `yjs` 协议兼容）处理节点级协同与广播
  - 所有依赖由 Cargo 解析当前兼容的稳定版本，并提交 `Cargo.lock`
- **Frontend (`frontend/`)**：
  - React + TypeScript + Vite + Tailwind CSS + `lucide-react`（本地打包）
  - `@tiptap/react` + ProseMirror 负责单个节点正文编辑（严禁手写裸 `contentEditable`）
  - `@tanstack/react-virtual` 负责大纲虚拟滚动
  - 状态管理：`zustand`（规范化扁平 `Map<NodeId, Node>` + `childrenByParent: Map<NodeId | null, NodeId[]>`）
  - 导入导出：OPML 2.0 / Markdown（纯本地解析生成）
  - 提交 `pnpm-lock.yaml`

## 3. 核心数据库 Schema（SQLite WAL + FTS5）
启动时必须执行：
`PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;`

```sql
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

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, -- SHA-256(raw_token)，禁止明文落盘
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_exp ON sessions(expires_at);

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

-- P2 预留：镜像节点引用表（保持 nodes 为严格单父树）
CREATE TABLE IF NOT EXISTS node_mirrors (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES nodes(id) ON DELETE CASCADE,
  target_node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  sort_key TEXT NOT NULL COLLATE BINARY,
  created_at INTEGER NOT NULL
);
```

## 4. 关键算法与边界规则
1. **Fractional Indexing (`sort_key`)**：
   - 使用 Base62 字符串生成相邻中点；拖拽/插入同级节点时只更新目标节点 1 行。
   - 若生成的新 `sort_key` 长度超过 64 字符，自动在同一事务内对该 `parent_id` 下所有子节点执行等间距重排（Rebalance）。
2. **中文搜索路由**：
   - 支持组合语法：`#tag`、`@mention`、`is:completed`、`-is:completed`、`"精确短语"`。
   - 关键词长度 >= 3 字符走 `nodes_fts MATCH`（转义双引号，防 FTS 语法注入）；长度 1–2 字符走绑定 `owner_id` + `deleted_at IS NULL` 的参数化 `LIKE`（使用 `ESCAPE '\'`）。
3. **分享子树越权防护（Zero-Trust）**：
   - 访问或修改 `/api/share/:token/...` 时，必须检查 `is_revoked = 0`、未过期、`require_login` 与 `password_hash`（密码验证通过后签发限定该 `share_id` 的短期 HttpOnly Cookie）。
   - 对任意 `target_node_id` 的读写，必须通过 SQL `WITH RECURSIVE` 向上追溯父链（带 `depth < 256` 环路保护），确认其可达 `shares.root_node_id` 且链路无软删除节点。
   - 在分享编辑模式下，移动/重排节点的 `node_id` 与新 `parent_id` 必须**同时**属于 `root_node_id` 子树；禁止跨出分享边界挂接或窃取外部节点。
4. **中文输入法（IME）与键盘交互**：
   - TipTap 回调中严格检查 `event.isComposing`（或 `keyCode === 229`），处于 IME 组合态时绝不触发节点拆分（Enter）、合并（Backspace）、缩进（Tab）。
   - 核心快捷键：`Enter` 拆分节点、`Tab`/`Shift+Tab` 缩进/反缩进、`Backspace` 行首合并至前一可见节点、`Ctrl/Cmd+Enter` 切换完成状态、`Alt+Shift+上下` 移动节点、点击圆点 Zoom-in、顶部面包屑导航、`Esc` 聚焦搜索框。
5. **附件安全**：
   - 支持任意文件类型，单文件上限 25 MiB。按内容识别 PNG/JPEG/WebP/GIF 以提供图片预览。其他附件仅下载，未知类型使用 `application/octet-stream`，下载使用 `Content-Disposition: attachment` 与 `X-Content-Type-Options: nosniff`。
6. **镜像环路检测（P2）**：
   - 新增/移动 `node_mirrors` 时必须检查 `parent_id` 的祖先链中不包含 `target_node_id`（防无限递归展开）。
7. **跨平台与运行配置**：
   - 所有配置通过环境变量注入：`FLOWCORE_BIND`（默认 `0.0.0.0:8080`）、`FLOWCORE_DATA_DIR`（默认 `./data`，含 `flowcore.db` 与 `uploads/`）、`FLOWCORE_ADMIN_USER` / `FLOWCORE_ADMIN_PASS`（仅首次初始化创建管理员）。
   - 提供 CLI 子命令 `flowcore healthcheck`，供 Docker `HEALTHCHECK` 调用（适配无 `curl`/`wget` 的精简镜像）。

## 5. 代码质量与验收基线
- 后端：`cargo fmt --check`、`cargo clippy -- -D warnings`、`cargo test`（含并发写压测、分享越权拦截测试、Fractional Indexing 重排测试）。
- 前端：`pnpm typecheck`、`pnpm build`、`Playwright` E2E 核心路径用例全部通过。
- 严格采用模块化分层：`api/`（HTTP/WS）、`domain/`（业务规则与排序/鉴权）、`store/`（Single-Writer + 读池）、`assets.rs`（`rust-embed`）。
