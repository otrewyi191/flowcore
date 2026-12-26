use super::{access::Workspace, nodes};
use crate::domain::*;
use rusqlite::{OptionalExtension, Row, params};
use uuid::Uuid;

const SELECT: &str = "SELECT m.id,m.parent_id,m.target_node_id,m.sort_key FROM node_mirrors m
    JOIN nodes t ON t.id=m.target_node_id AND t.owner_id=m.owner_id AND t.deleted_at IS NULL
    LEFT JOIN nodes p ON p.id=m.parent_id AND p.owner_id=m.owner_id
    WHERE m.owner_id=?1 AND (m.parent_id IS NULL OR (p.id IS NOT NULL AND p.deleted_at IS NULL))";

fn decode(r: &Row<'_>) -> rusqlite::Result<Mirror> {
    Ok(Mirror {
        id: r.get(0)?,
        parent_id: r.get(1)?,
        target_node_id: r.get(2)?,
        sort_key: r.get(3)?,
    })
}
fn check(db: &Workspace<'_>, m: &Mirror) -> Result<()> {
    db.check(&m.target_node_id)?;
    db.parent(m.parent_id.as_deref())?;
    Ok(())
}
pub fn get(db: &Workspace<'_>, id: &str) -> Result<Mirror> {
    let m = db
        .query_row(
            &format!("{SELECT} AND m.id=?2"),
            params![db.owner, id],
            decode,
        )
        .optional()?
        .ok_or(Error::Missing)?;
    check(db, &m)?;
    Ok(m)
}
pub fn list(db: &Workspace<'_>) -> Result<Vec<Mirror>> {
    let mut output = Vec::new();
    let mut query = db.prepare(SELECT)?;
    for row in query.query_map([&db.owner], decode)? {
        let m = row?;
        match check(db, &m) {
            Ok(()) => output.push(m),
            Err(Error::Forbidden) => continue,
            Err(e) => return Err(e),
        }
    }
    Ok(output)
}

// Walk inbound real AND mirror edges. UNION de-duplicates paths, so even
// a pre-existing invalid graph cannot trap the query in a loop.
pub fn validate_edge(db: &Workspace<'_>, parent: Option<&str>, target: &str) -> Result<()> {
    let Some(parent) = parent else { return Ok(()) };
    let cycle: bool = db.query_row(
        "WITH RECURSIVE ancestors(id) AS (
        SELECT ?2
        UNION SELECT n.parent_id FROM nodes n JOIN ancestors a ON n.id=a.id
            WHERE n.owner_id=?1 AND n.deleted_at IS NULL AND n.parent_id IS NOT NULL
        UNION SELECT m.parent_id FROM node_mirrors m JOIN ancestors a ON m.target_node_id=a.id
            JOIN nodes p ON p.id=m.parent_id AND p.deleted_at IS NULL
            WHERE m.owner_id=?1
        ) SELECT EXISTS(SELECT 1 FROM ancestors WHERE id=?3)",
        params![db.owner, parent, target],
        |r| r.get(0),
    )?;
    if cycle {
        return Err(Error::Invalid("此操作会形成镜像循环"));
    }
    Ok(())
}

pub fn put(db: &Workspace<'_>, id: Option<&str>, input: NewMirror) -> Result<Mirror> {
    let target = &input.target_node_id;
    let pos = input.position;
    let parent = pos.parent_id.as_deref();
    nodes::get(db, target)?;
    if db.parent(parent)? >= 256 {
        return Err(Error::Forbidden);
    }
    if let Some(id) = id {
        let old = get(db, id)?;
        if old.target_node_id != *target || pos.before_id.as_deref() == Some(id) {
            return Err(Error::Invalid("镜像位置无效"));
        }
    }
    if let Some(parent) = parent {
        nodes::get(db, parent)?;
    }
    validate_edge(db, parent, target)?;
    let id = id
        .map(str::to_owned)
        .unwrap_or_else(|| Uuid::now_v7().to_string());
    let key = nodes::allocate(
        db,
        &pos,
        1,
        &std::collections::HashSet::from([&id]),
        &mut Changes::default(),
    )?;
    db.execute(
        "INSERT INTO node_mirrors(id,owner_id,parent_id,target_node_id,sort_key,created_at)
        VALUES(?1,?2,?3,?4,?5,unixepoch()) ON CONFLICT(id) DO UPDATE SET
        parent_id=excluded.parent_id,sort_key=excluded.sort_key",
        params![id, db.owner, parent, target, key[0]],
    )?;
    get(db, &id)
}
pub fn remove(db: &Workspace<'_>, id: &str) -> Result<()> {
    get(db, id)?;
    db.execute(
        "DELETE FROM node_mirrors WHERE id=?1 AND owner_id=?2",
        params![id, db.owner],
    )?;
    Ok(())
}

pub fn create(db: &Workspace<'_>, input: NewMirror, replace: Option<&str>) -> Result<Mirror> {
    if let Some(id) = replace {
        db.movable(id)?;
        let row = nodes::get(db, id)?;
        if row.parent_id != input.position.parent_id
            || id == input.target_node_id
            || input.position.before_id.as_deref() != Some(id)
        {
            return Err(Error::Invalid("插入位置已变化，请重试"));
        }
    }
    let result = put(db, None, input)?;
    if let Some(id) = replace {
        // Consume only a pristine placeholder. Recheck inside the writer transaction,
        // including references that might be invisible through a shared link.
        let changed = db.execute(
            "UPDATE nodes SET deleted_at=unixepoch(),version=version+1
          WHERE id=?1 AND owner_id=?2 AND deleted_at IS NULL AND content='' AND note=''
          AND is_completed=0 AND layout='list' AND color IS NULL
          AND NOT EXISTS(SELECT 1 FROM nodes WHERE parent_id=?1)
          AND NOT EXISTS(SELECT 1 FROM node_mirrors WHERE parent_id=?1 OR target_node_id=?1)
          AND NOT EXISTS(SELECT 1 FROM attachments WHERE node_id=?1)
          AND NOT EXISTS(SELECT 1 FROM attachment_deletions WHERE node_id=?1)
          AND NOT EXISTS(SELECT 1 FROM node_links WHERE source=?1 OR target=?1)
          AND NOT EXISTS(SELECT 1 FROM node_meta WHERE node_id=?1)
          AND NOT EXISTS(SELECT 1 FROM shares WHERE root_node_id=?1)",
            params![id, db.owner],
        )?;
        if changed != 1 {
            return Err(Error::Invalid("空行已有内容或引用，请新建一行再试"));
        }
    }
    Ok(result)
}

// Copy real descendants in parent-first order. New nodes start independent
// collaboration documents. Share grants never follow the copy.
pub fn duplicate(
    db: &Workspace<'_>,
    source: &str,
    location: Option<&Mirror>,
    mut copy_files: impl FnMut(&str, &str) -> Result<()>,
) -> Result<Node> {
    use std::collections::{HashMap, HashSet};
    let original = nodes::get(db, source)?;
    let (parent, key) = if let Some(m) = location {
        (m.parent_id.clone(), m.sort_key.clone())
    } else {
        db.movable(source)?;
        let pos = nodes::position_after(db, &original)?;
        let keys = nodes::allocate(db, &pos, 1, &HashSet::new(), &mut Changes::default())?;
        (pos.parent_id, keys[0].clone())
    };
    let depth = db.parent(parent.as_deref())?;
    nodes::check_height(db, source, (depth + 1).max(db.check(source)?))?;
    let branch = nodes::tree(db, Some(source))?;
    let mut children: HashMap<&str, Vec<&Node>> = HashMap::new();
    let mut ids = HashMap::new();
    for n in &branch {
        ids.insert(n.id.as_str(), Uuid::now_v7().to_string());
        if let Some(p) = &n.parent_id {
            children.entry(p).or_default().push(n);
        }
    }
    let mut stack = vec![(&original, parent.as_deref(), key.as_str())];
    let mut insert=db.prepare("INSERT INTO nodes(id,owner_id,parent_id,sort_key,content,note,is_completed,is_collapsed,color,layout,created_at,updated_at)
        SELECT ?1,owner_id,?2,?3,content,note,is_completed,is_collapsed,color,layout,unixepoch(),unixepoch()
        FROM nodes WHERE id=?4 AND owner_id=?5 AND deleted_at IS NULL")?;
    while let Some((n, p, k)) = stack.pop() {
        let new_id = &ids[n.id.as_str()];
        insert.execute(params![new_id, p, k, n.id, db.owner])?;
        if n.meta != Meta::default() {
            super::tasks::save(db, new_id, &n.meta, &n.content, &n.note)?;
        }
        if n.attachment_count > 0 {
            copy_files(&n.id, new_id)?;
        }
        if let Some(items) = children.get(n.id.as_str()) {
            for child in items {
                stack.push((child, Some(new_id), &child.sort_key));
            }
        }
    }
    for l in super::links::list(db)? {
        if let Some(source) = ids.get(l.source.as_str()) {
            let target = ids.get(l.target.as_str()).unwrap_or(&l.target);
            super::links::insert(db, source, target, l.offset)?;
        }
    }
    // Redirect internal mirrors into the copy. Keep explicit links to other
    // trees only where both endpoints are visible in this access scope.
    for m in list(db)? {
        let Some(p) = m.parent_id.as_deref().and_then(|p| ids.get(p)) else {
            continue;
        };
        let target = ids
            .get(m.target_node_id.as_str())
            .unwrap_or(&m.target_node_id);
        validate_edge(db, Some(p), target)?;
        db.execute(
            "INSERT INTO node_mirrors(id,owner_id,parent_id,target_node_id,sort_key,created_at)
         VALUES(?1,?2,?3,?4,?5,unixepoch())",
            params![Uuid::now_v7().to_string(), db.owner, p, target, m.sort_key],
        )?;
    }
    if let Some(m) = location {
        remove(db, &m.id)?;
    }
    nodes::get(db, &ids[source])
}
