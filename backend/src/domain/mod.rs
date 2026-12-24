pub mod attachment;
pub mod auth;
pub mod search;
pub mod sort_key;

use serde::{Deserialize, Serialize};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("请先登录")]
    Unauthorized,
    #[error("用户名或密码错误，或账号已被停用")]
    Credentials,
    #[error("无权执行此操作")]
    Forbidden,
    #[error("分享已失效或不存在")]
    Gone,
    #[error("请输入正确的分享密码")]
    Locked,
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error("节点不存在")]
    Missing,
    #[error("{0}")]
    Invalid(&'static str),
    #[error(transparent)]
    Sql(#[from] rusqlite::Error),
    #[error("数据库服务不可用")]
    Unavailable,
}
pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, Serialize)]
pub struct Node {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub calendar_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_comment: Option<String>,
    pub inbox: bool,
    pub meta: Meta,
    pub id: String,
    pub parent_id: Option<String>,
    pub sort_key: String,
    pub content: String,
    pub note: String,
    pub is_completed: bool,
    pub is_collapsed: bool,
    pub version: i64,
    pub created_at: i64,
    pub updated_at: i64,
    pub attachment_count: i64,
    pub layout: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub y_state: Option<String>,
}

#[derive(Default, Deserialize, Serialize)]
pub struct Position {
    pub parent_id: Option<String>,
    pub before_id: Option<String>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Text {
    pub content: String,
    pub note: String,
    pub is_completed: bool,
    pub is_collapsed: bool,
}

#[derive(Default, Deserialize)]
pub struct Create {
    #[serde(flatten)]
    pub position: Position,
    #[serde(flatten)]
    pub text: Text,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Patch {
    pub meta: Option<Meta>,
    pub layout: Option<String>,
    pub content: Option<String>,
    pub note: Option<String>,
    pub is_completed: Option<bool>,
    pub is_collapsed: Option<bool>,
}

#[derive(Deserialize)]
pub struct Move {
    pub ids: Vec<String>,
    #[serde(flatten)]
    pub position: Position,
}

#[derive(Deserialize)]
pub struct Indent {
    pub ids: Vec<String>,
    #[serde(default)]
    pub outdent: bool,
}

#[derive(Deserialize)]
pub struct ImportRow {
    pub meta: Option<Meta>,
    pub depth: usize,
    #[serde(flatten)]
    pub text: Text,
}

#[derive(Deserialize)]
pub struct Import {
    #[serde(default)]
    pub capture: bool,
    pub after_id: Option<String>,
    #[serde(default)]
    pub reuse_empty: bool,
    pub parent_id: Option<String>,
    pub rows: Vec<ImportRow>,
}

#[derive(Deserialize)]
pub struct Split {
    pub day: Option<String>,
    pub expected: Option<String>,
    pub left: String,
    pub right: String,
}

#[derive(Deserialize)]
pub struct Merge {
    pub previous_id: String,
}

#[derive(Default, Serialize, Debug)]
pub struct Changes {
    pub nodes: Vec<Node>,
    pub removed: Vec<String>,
    pub focus: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trash_id: Option<String>,
}

#[derive(Serialize, Debug)]
pub struct Mirror {
    pub id: String,
    pub parent_id: Option<String>,
    pub target_node_id: String,
    pub sort_key: String,
}
#[derive(Deserialize)]
pub struct NewMirror {
    pub target_node_id: String,
    #[serde(flatten)]
    pub position: Position,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default, deny_unknown_fields)]
pub struct Meta {
    pub kind: String,
    pub marks: Vec<Mark>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub note_links: Vec<Mark>,
    pub date: String,
    pub repeat: String,
    pub template: bool,
}
impl Default for Meta {
    fn default() -> Self {
        Self {
            kind: "bullet".into(),
            marks: vec![],
            note_links: vec![],
            date: String::new(),
            repeat: String::new(),
            template: false,
        }
    }
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Mark {
    pub from: usize,
    pub to: usize,
    pub style: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub href: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
}
