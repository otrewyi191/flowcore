use super::{access::Workspace, mirrors, nodes, trash};
use crate::domain::*;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
pub struct Bookmark {
    kind: String,
    value: String,
}
pub fn list(db: &Workspace<'_>) -> Result<Vec<Bookmark>> {
    if db.root.is_some() {
        return Ok(vec![]);
    }
    Ok(db.prepare("SELECT kind,value FROM bookmarks WHERE owner=?1 AND (kind='search' OR EXISTS(SELECT 1 FROM nodes WHERE id=value AND owner_id=?1 AND deleted_at IS NULL)) ORDER BY rowid")?.query_map([&db.owner],|r|Ok(Bookmark{kind:r.get(0)?,value:r.get(1)?}))?.collect::<rusqlite::Result<_>>()?)
}
pub fn bookmark(db: &Workspace<'_>, b: Bookmark) -> Result<()> {
    if db.root.is_some() {
        return Err(Error::Forbidden);
    }
    match b.kind.as_str() {
        "node" => {
            nodes::get(db, &b.value)?;
        }
        "search" if !b.value.trim().is_empty() && b.value.len() <= 4096 => {}
        _ => return Err(Error::Invalid("收藏内容无效")),
    }
    let args = params![db.owner, b.kind, b.value];
    if db.execute(
        "DELETE FROM bookmarks WHERE owner=?1 AND kind=?2 AND value=?3",
        args,
    )? == 0
    {
        db.execute(
            "INSERT INTO bookmarks(owner,kind,value) VALUES(?1,?2,?3)",
            args,
        )?;
    }
    Ok(())
}

// Inverses are ordinary scoped operations. The writer validates the whole
// sequence again on undo, even if share permissions have changed since.
#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Action {
    Inbox {
        id: String,
        active: bool,
    },
    Set {
        id: String,
        fields: Patch,
        expected: Option<Box<Patch>>,
    },
    Join {
        day: Option<String>,
        id: String,
        next: String,
        left: String,
        right: String,
    },
    Separate {
        day: Option<String>,
        id: String,
        left: String,
        right: String,
        position: Position,
    },
    Move {
        id: String,
        position: Position,
    },
    Template {
        id: String,
        parent_id: Option<String>,
    },
    Task {
        content: String,
        parent_id: Option<String>,
        date: String,
    },
    Copy {
        id: String,
    },
    Mirror {
        id: String,
        position: Position,
    },
    Unmirror {
        id: String,
    },
    Delete {
        id: String,
    },
    Restore {
        batch: String,
    },
    Attachment {
        id: String,
        deletion: Option<String>,
    },
}
fn previous(n: &Node, p: &Patch) -> Patch {
    Patch {
        meta: (p.meta.is_some() || p.is_completed.is_some() && !n.meta.repeat.is_empty())
            .then(|| n.meta.clone()),
        content: p.content.as_ref().map(|_| n.content.clone()),
        note: p.note.as_ref().map(|_| n.note.clone()),
        layout: p.layout.as_ref().map(|_| n.layout.clone()),
        is_completed: p.is_completed.map(|_| n.is_completed),
        is_collapsed: p.is_collapsed.map(|_| n.is_collapsed),
    }
}
pub fn apply(
    db: &Workspace<'_>,
    actions: Vec<Action>,
    mut files: impl FnMut(&str, &str) -> Result<()>,
) -> Result<Vec<Action>> {
    use Action::*;
    if actions.is_empty() || actions.len() > 500 {
        return Err(Error::Invalid("每次请选择 1 至 500 项"));
    }
    let mut undo = vec![];
    for action in actions {
        let op = match action {
            Inbox { id, active } => {
                if db.root.is_some() {
                    return Err(Error::Forbidden);
                }
                let node = nodes::get(db, &id)?;
                if node.parent_id.is_some() {
                    return Err(Error::Invalid("只有顶层节点可加入收件箱"));
                }
                if node.inbox == active {
                    continue;
                }
                if active {
                    db.execute("INSERT INTO inbox_entries VALUES(?1)", [&id])?;
                } else {
                    db.execute("DELETE FROM inbox_entries WHERE node_id=?1", [&id])?;
                }
                Inbox {
                    id,
                    active: !active,
                }
            }
            Set {
                id,
                fields,
                expected,
            } => {
                let n = nodes::get(db, &id)?;
                if let Some(p) = expected
                    && (p.meta.as_ref().is_some_and(|x| x != &n.meta)
                        || p.content.as_ref().is_some_and(|x| x != &n.content)
                        || p.note.as_ref().is_some_and(|x| x != &n.note)
                        || p.layout.as_ref().is_some_and(|x| x != &n.layout)
                        || p.is_completed.is_some_and(|x| x != n.is_completed)
                        || p.is_collapsed.is_some_and(|x| x != n.is_collapsed))
                {
                    return Err(Error::Invalid("节点已被修改，无法安全撤销"));
                }
                let old = previous(&n, &fields);
                let changed = nodes::patch(db, &id, fields)?;
                let expected = Some(Box::new(previous(&changed, &old)));
                Set {
                    id,
                    fields: old,
                    expected,
                }
            }
            Join {
                day,
                id,
                next,
                left,
                right,
            } => {
                let a = nodes::get(db, &id)?;
                let b = nodes::get(db, &next)?;
                let attached: bool = db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM nodes WHERE parent_id=?1 AND deleted_at IS NULL)
                 OR EXISTS(SELECT 1 FROM node_mirrors WHERE parent_id=?1 OR target_node_id=?1)
                 OR EXISTS(SELECT 1 FROM node_links WHERE target=?1)
                 OR EXISTS(SELECT 1 FROM shares WHERE root_node_id=?1)",
                    [&next],
                    |r| r.get(0),
                )?;
                if id == next
                    || a.content != left
                    || b.content != right
                    || !b.note.is_empty()
                    || b.attachment_count > 0
                    || b.is_completed
                    || b.meta.template
                    || !b.meta.repeat.is_empty()
                    || b.meta.date != day.as_deref().unwrap_or_default()
                    || (day.is_some() && (a.meta.date != b.meta.date || a.parent_id != b.parent_id))
                    || attached
                    || b.layout != "list"
                    || !matches!(b.meta.kind.as_str(), "todo" | "bullet")
                    || (b.parent_id != a.parent_id && b.parent_id.as_deref() != Some(&id))
                {
                    return Err(Error::Invalid("节点结构已变化，无法安全合并"));
                }
                let position = nodes::position_after(db, &b)?;
                // Avoid returning a hidden sibling's id in a shared workspace.
                if db.root.is_some() {
                    return Err(Error::Forbidden);
                }
                nodes::merge(
                    db,
                    &next,
                    Merge {
                        previous_id: id.clone(),
                    },
                )?;
                Separate {
                    day,
                    id,
                    left,
                    right,
                    position,
                }
            }
            Separate {
                day,
                id,
                left,
                right,
                position,
            } => {
                if db.root.is_some() {
                    return Err(Error::Forbidden);
                }
                // Restoring a merge keeps the original node on the left, even if it was empty.
                let result = nodes::split_node(
                    db,
                    &id,
                    Split {
                        day: day.clone(),
                        expected: Some(format!("{left}{right}")),
                        left: left.clone(),
                        right: right.clone(),
                    },
                    false,
                )?;
                let next = result.focus.ok_or(Error::Missing)?;
                if let Some(expected) = &day
                    && &nodes::get(db, &next)?.meta.date != expected
                {
                    return Err(Error::Invalid("节点结构已变化，无法恢复日期"));
                }
                nodes::move_nodes(
                    db,
                    crate::domain::Move {
                        ids: vec![next.clone()],
                        position,
                    },
                )?;
                Join {
                    day,
                    id,
                    next,
                    left,
                    right,
                }
            }
            Move { id, position } => {
                let n = nodes::get(db, &id)?;
                let mut old = nodes::position_after(db, &n)?;
                if db.root.is_some()
                    && let Some(anchor) = old.before_id.as_deref()
                    && nodes::get(db, anchor).is_err()
                    && mirrors::get(db, anchor).is_err()
                {
                    old.before_id = None;
                }
                nodes::move_nodes(
                    db,
                    crate::domain::Move {
                        ids: vec![id.clone()],
                        position,
                    },
                )?;
                Move { id, position: old }
            }
            Template { id, parent_id } => {
                if !nodes::get(db, &id)?.meta.template {
                    return Err(Error::Invalid("请选择可用模板"));
                }
                let copy = mirrors::duplicate(db, &id, None, &mut files)?;
                nodes::move_nodes(
                    db,
                    crate::domain::Move {
                        ids: vec![copy.id.clone()],
                        position: Position {
                            parent_id,
                            before_id: None,
                        },
                    },
                )?;
                for mut n in nodes::tree(db, Some(&copy.id))? {
                    n.meta.template = false;
                    nodes::patch(
                        db,
                        &n.id,
                        Patch {
                            meta: Some(n.meta),
                            is_completed: Some(false),
                            ..Default::default()
                        },
                    )?;
                }
                Delete { id: copy.id }
            }
            Task {
                content,
                parent_id,
                date,
            } => {
                let id = nodes::create(
                    db,
                    Create {
                        position: Position {
                            parent_id,
                            before_id: None,
                        },
                        text: Text {
                            content,
                            ..Default::default()
                        },
                    },
                )?
                .focus
                .ok_or(Error::Missing)?;
                nodes::patch(
                    db,
                    &id,
                    Patch {
                        meta: Some(Meta {
                            kind: "todo".into(),
                            date,
                            ..Default::default()
                        }),
                        ..Default::default()
                    },
                )?;
                Delete { id }
            }
            Copy { id } => Delete {
                id: mirrors::duplicate(db, &id, None, &mut files)?.id,
            },
            Mirror { id, position } => Unmirror {
                id: mirrors::put(
                    db,
                    None,
                    NewMirror {
                        target_node_id: id,
                        position,
                    },
                )?
                .id,
            },
            Unmirror { id } => {
                let m = mirrors::get(db, &id)?;
                mirrors::remove(db, &id)?;
                Mirror {
                    id: m.target_node_id,
                    position: Position {
                        parent_id: m.parent_id,
                        before_id: None,
                    },
                }
            }
            Delete { id } => {
                let Some(batch) = nodes::delete(db, &id)?.trash_id else {
                    continue;
                };
                Restore { batch }
            }
            Restore { batch } => Delete {
                id: trash::restore(db, &batch, false)?.id,
            },
            Attachment { id, deletion } => {
                let node: String = db
                    .query_row(
                        "SELECT coalesce(a.node_id,d.node_id) FROM attachments a
                         LEFT JOIN attachment_deletions d ON d.attachment_id=a.id
                         WHERE a.id=?1 AND a.owner_id=?2 AND (a.node_id IS NOT NULL OR d.node_id IS NOT NULL)",
                        params![id, db.owner],
                        |r| r.get(0),
                    )
                    .optional()?
                    .ok_or(Error::Missing)?;
                nodes::get(db, &node)?;
                let deletion = if let Some(deletion) = deletion {
                    if db.execute(
                        "DELETE FROM attachment_deletions WHERE attachment_id=?1 AND deletion_id=?2",
                        params![id, deletion],
                    )? == 0
                    {
                        return Err(Error::Invalid("附件删除记录已变化，无法撤销"));
                    }
                    db.execute(
                        "UPDATE attachments SET node_id=?2 WHERE id=?1",
                        params![id, node],
                    )?;
                    None
                } else {
                    let deletion = uuid::Uuid::now_v7().to_string();
                    if db.execute(
                        "INSERT OR IGNORE INTO attachment_deletions VALUES(?1,?2,?3)",
                        params![id, node, deletion],
                    )? == 0
                    {
                        return Err(Error::Missing);
                    }
                    db.execute("UPDATE attachments SET node_id=NULL WHERE id=?1", [&id])?;
                    Some(deletion)
                };
                Attachment { id, deletion }
            }
        };
        undo.push(op);
    }
    undo.reverse();
    Ok(undo)
}
