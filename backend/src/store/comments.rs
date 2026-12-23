use super::{access::Workspace, nodes};
use crate::domain::{Error, Result};
use rusqlite::params;
use uuid::Uuid;

#[derive(serde::Serialize)]
pub struct Comment {
    id: String,
    shared: bool,
    body: String,
    created_at: i64,
}

pub fn list(db: &Workspace<'_>, node: &str, before: Option<&str>) -> Result<Vec<Comment>> {
    nodes::get(db, node)?;
    let mut stmt = db.prepare_cached(
        "SELECT id,shared,body,created_at FROM node_comments
         WHERE node_id=?1 AND (?2 IS NULL OR id<?2) ORDER BY id DESC LIMIT 50",
    )?;
    let rows = stmt.query_map(params![node, before], |row| {
        Ok(Comment {
            id: row.get(0)?,
            shared: row.get(1)?,
            body: row.get(2)?,
            created_at: row.get(3)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn post(db: &Workspace<'_>, node: &str, body: &str) -> Result<String> {
    nodes::get(db, node)?;
    let body = body.trim();
    if body.is_empty() || body.len() > 16384 {
        return Err(Error::Invalid("请填写评论，最多 16 KB"));
    }
    let id = Uuid::now_v7().to_string();
    db.execute(
        "INSERT INTO node_comments(id,node_id,shared,body) VALUES(?1,?2,?3,?4)",
        params![id, node, db.root.is_some(), body],
    )?;
    Ok(id)
}
