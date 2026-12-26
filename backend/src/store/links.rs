use super::{access::Workspace, nodes};
use crate::domain::{Error, Result};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Serialize)]
pub struct Link {
    pub id: String,
    pub source: String,
    pub target: String,
    pub offset: usize,
}
#[derive(Deserialize)]
pub struct NewLink {
    source: String,
    target: String,
    offset: usize,
    expected: Option<String>,
}

pub fn list(db: &Workspace<'_>) -> Result<Vec<Link>> {
    let mut q = db.prepare(
        "SELECT l.id,l.source,l.target,l.offset FROM node_links l
      JOIN nodes s ON s.id=l.source AND s.owner_id=?1 AND s.deleted_at IS NULL
      JOIN nodes t ON t.id=l.target AND t.owner_id=?1 AND t.deleted_at IS NULL
      ORDER BY l.offset,l.id",
    )?;
    let mut links = vec![];
    for row in q.query_map([&db.owner], |r| {
        Ok(Link {
            id: r.get(0)?,
            source: r.get(1)?,
            target: r.get(2)?,
            offset: r.get::<_, u32>(3)? as usize,
        })
    })? {
        let link = row?;
        match db.check(&link.source).and_then(|_| db.check(&link.target)) {
            Ok(_) => links.push(link),
            Err(Error::Forbidden) => continue,
            Err(e) => return Err(e),
        }
    }
    Ok(links)
}
pub fn add(db: &Workspace<'_>, input: NewLink) -> Result<()> {
    let n = nodes::get(db, &input.source)?;
    nodes::get(db, &input.target)?;
    if input.expected.is_some_and(|expected| expected != n.content) {
        return Err(Error::Invalid("笔记正文已变化，请重新选择链接位置"));
    }
    let text: Vec<u16> = n.content.encode_utf16().collect();
    if input.source == input.target
        || input.offset > text.len()
        || text
            .get(input.offset)
            .is_some_and(|x| (0xdc00..=0xdfff).contains(x))
    {
        return Err(Error::Invalid("链接位置无效，请重试"));
    }
    insert(db, &input.source, &input.target, input.offset)
}
pub fn insert(db: &Workspace<'_>, source: &str, target: &str, offset: usize) -> Result<()> {
    db.execute(
        "INSERT INTO node_links(id,source,target,offset) VALUES(?1,?2,?3,?4)",
        params![Uuid::now_v7().to_string(), source, target, offset as i64],
    )?;
    Ok(())
}
pub fn remove(db: &Workspace<'_>, id: &str) -> Result<()> {
    let (s, t): (String, String) = db
        .query_row(
            "SELECT source,target FROM node_links WHERE id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .ok_or(Error::Missing)?;
    nodes::get(db, &s)?;
    nodes::get(db, &t)?;
    db.execute("DELETE FROM node_links WHERE id=?1", [id])?;
    Ok(())
}

// Map inline anchors through a text edit, in the same UTF-16 units as the editor.
fn edit_range(old: &str, new: &str) -> (usize, usize, usize) {
    let prefix = old
        .chars()
        .zip(new.chars())
        .take_while(|(a, b)| a == b)
        .count();
    let head = old.chars().take(prefix).map(char::len_utf16).sum::<usize>();
    let suffix = old
        .chars()
        .rev()
        .zip(new.chars().rev())
        .take_while(|(a, b)| a == b)
        .map(|(c, _)| c.len_utf16())
        .sum::<usize>();
    let a = old.encode_utf16().count();
    let b = new.encode_utf16().count();
    let tail = suffix.min(a - head).min(b - head);
    (head, a - tail, b - tail)
}

pub fn remap(db: &Workspace<'_>, node: &crate::domain::Node, new: &str, note: &str) -> Result<()> {
    let mut meta = node.meta.clone();
    if node.content != new {
        let (head, end, new_end) = edit_range(&node.content, new);
        super::tasks::remap(&mut meta.marks, head, end, new_end);
        db.prepare_cached("UPDATE node_links SET offset=CASE WHEN offset>=?2 THEN offset+?3 ELSE ?4 END WHERE source=?1 AND offset>?4")?.execute(params![node.id,end as i64,new_end as i64-end as i64,head as i64])?;
    }
    if !meta.note_links.is_empty() && node.note != note {
        let (head, end, new_end) = edit_range(&node.note, note);
        super::tasks::remap(&mut meta.note_links, head, end, new_end);
    }
    if node.meta != meta {
        super::tasks::save(db, &node.id, &meta, new, note)?;
    }
    Ok(())
}
