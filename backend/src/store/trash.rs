use super::{access::Workspace, mirrors, nodes};
use crate::domain::{Error, Node, Result};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use uuid::Uuid;

#[derive(Serialize)]
pub struct Entry {
    pub id: String,
    pub content: String,
    pub deleted_at: i64,
    pub count: i64,
    pub parent: Option<String>,
    pub missing_parent: bool,
    pub legacy: bool,
}

// P2 only stored second-resolution timestamps. A different timestamp at a
// parent boundary marks a separate deletion. Legacy batch IDs use the root ID.
pub(super) fn migrate(db: &Connection) -> Result<()> {
    db.execute_batch(
        "WITH RECURSIVE groupset(node_id,root_id,owner,stamp) AS (
          SELECT n.id,n.id,n.owner_id,n.deleted_at FROM nodes n
          LEFT JOIN nodes p ON p.id=n.parent_id AND p.owner_id=n.owner_id
          WHERE n.deleted_at IS NOT NULL AND p.deleted_at IS NOT n.deleted_at
          UNION ALL
          SELECT n.id,g.root_id,g.owner,g.stamp FROM groupset g JOIN nodes n
          ON n.parent_id=g.node_id AND n.owner_id=g.owner AND n.deleted_at=g.stamp
        )
        INSERT INTO trash_members(node_id,root_id,batch_id)
          SELECT node_id,root_id,root_id FROM groupset;",
    )?;
    Ok(())
}

pub(super) fn record(db: &Workspace<'_>, root: &str, ids: &[String]) -> Result<String> {
    let batch = Uuid::now_v7().to_string();
    let mut insert =
        db.prepare_cached("INSERT INTO trash_members(node_id,root_id,batch_id) VALUES(?1,?2,?3)")?;
    for id in ids {
        insert.execute(params![id, root, batch])?;
    }
    Ok(batch)
}

pub fn list(db: &Workspace<'_>) -> Result<Vec<Entry>> {
    if db.root.is_some() {
        return Err(Error::Forbidden);
    }
    let mut stmt = db.prepare(
        "SELECT t.batch_id,substr(n.content,1,180),n.deleted_at,
         (SELECT count(*) FROM trash_members x WHERE x.batch_id=t.batch_id),
         substr(p.content,1,100),n.parent_id IS NOT NULL AND p.id IS NULL,t.batch_id=t.root_id
        FROM nodes n JOIN trash_members t ON t.node_id=n.id AND t.root_id=n.id
        LEFT JOIN nodes p ON p.id=n.parent_id AND p.owner_id=n.owner_id AND p.deleted_at IS NULL
        WHERE n.owner_id=?1 AND n.deleted_at IS NOT NULL
        ORDER BY n.deleted_at DESC,t.batch_id DESC",
    )?;
    Ok(stmt
        .query_map([&db.owner], |r| {
            Ok(Entry {
                id: r.get(0)?,
                content: r.get(1)?,
                deleted_at: r.get(2)?,
                count: r.get(3)?,
                parent: r.get(4)?,
                missing_parent: r.get(5)?,
                legacy: r.get(6)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?)
}

// Restore changes both endpoints' visibility. Validate the newly visible
// references inside the same writer transaction before any notification.
fn restore_mirrors(db: &Workspace<'_>, batch: &str) -> Result<()> {
    let ids = db
        .prepare(
            "SELECT m.id FROM node_mirrors m
         JOIN nodes t ON m.target_node_id=t.id AND t.deleted_at IS NULL AND t.owner_id=m.owner_id
         LEFT JOIN nodes p ON p.id=m.parent_id AND p.owner_id=m.owner_id AND p.deleted_at IS NULL
         WHERE m.owner_id=?1 AND (m.parent_id IS NULL OR p.id IS NOT NULL)
          AND (m.target_node_id IN (SELECT node_id FROM trash_members WHERE batch_id=?2)
           OR m.parent_id IN (SELECT node_id FROM trash_members WHERE batch_id=?2))
         ORDER BY m.id",
        )?
        .query_map(params![db.owner, batch], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for id in ids {
        let m = mirrors::get(db, &id)?;
        let parent = m.parent_id.as_deref();
        mirrors::validate_edge(db, parent, &m.target_node_id)?;
        let key = nodes::restore_position(db, &id, parent, &m.sort_key, false)?;
        if key != m.sort_key {
            db.execute(
                "UPDATE node_mirrors SET sort_key=?3 WHERE owner_id=?1 AND id=?2",
                params![db.owner, id, key],
            )?;
        }
    }
    Ok(())
}

pub fn restore(db: &Workspace<'_>, batch: &str, top_level: bool) -> Result<Node> {
    if db.root.is_some() {
        return Err(Error::Forbidden);
    }
    let (id, original, parent, key) = db
        .query_row(
            "SELECT n.id,n.parent_id,p.id,n.sort_key FROM trash_members t
         JOIN nodes n ON t.node_id=n.id AND n.id=t.root_id
         LEFT JOIN nodes p ON p.id=n.parent_id AND p.owner_id=n.owner_id AND p.deleted_at IS NULL
         WHERE t.batch_id=?2 AND n.owner_id=?1 AND n.deleted_at IS NOT NULL",
            params![db.owner, batch],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, String>(3)?,
                ))
            },
        )
        .optional()?
        .ok_or(Error::Missing)?;
    let destination = if top_level { None } else { parent };
    let key = nodes::restore_position(
        db,
        &id,
        destination.as_deref(),
        &key,
        original != destination,
    )?;
    db.execute(
        "UPDATE nodes SET parent_id=?3,sort_key=?4 WHERE owner_id=?1 AND id=?2",
        params![db.owner, id, destination, key],
    )?;
    db.execute(
        "UPDATE nodes SET deleted_at=NULL,updated_at=unixepoch(),version=version+1
         WHERE owner_id=?1 AND deleted_at IS NOT NULL AND id IN
            (SELECT node_id FROM trash_members WHERE batch_id=?2)",
        params![db.owner, batch],
    )?;
    restore_mirrors(db, batch)?;

    // A link that became inaccessible on deletion must not silently reopen.
    db.execute(
        "UPDATE shares SET is_revoked=1 WHERE created_by=?1 AND root_node_id IN
        (SELECT node_id FROM trash_members WHERE batch_id=?2)",
        params![db.owner, batch],
    )?;
    db.execute(
        "DELETE FROM share_grants WHERE share_id IN
        (SELECT s.id FROM shares s JOIN trash_members t ON s.root_node_id=t.node_id
         WHERE s.created_by=?1 AND t.batch_id=?2)",
        params![db.owner, batch],
    )?;
    db.execute(
        "DELETE FROM trash_members WHERE batch_id=?1 AND root_id=?2",
        params![batch, id],
    )?;
    nodes::get(db, &id)
}
