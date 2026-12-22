use super::{access::Workspace, mirrors, nodes, trash};
use crate::domain::*;
use rusqlite::params;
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
    Set {
        id: String,
        fields: Patch,
        expected: Option<Patch>,
    },
    Move {
        id: String,
        position: Position,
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
}
fn previous(n: &Node, p: &Patch) -> Patch {
    Patch {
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
            Set {
                id,
                fields,
                expected,
            } => {
                let n = nodes::get(db, &id)?;
                if let Some(p) = expected
                    && (p.content.as_ref().is_some_and(|x| x != &n.content)
                        || p.note.as_ref().is_some_and(|x| x != &n.note)
                        || p.layout.as_ref().is_some_and(|x| x != &n.layout)
                        || p.is_completed.is_some_and(|x| x != n.is_completed)
                        || p.is_collapsed.is_some_and(|x| x != n.is_collapsed))
                {
                    return Err(Error::Invalid("节点已被修改，无法安全撤销"));
                }
                let old = previous(&n, &fields);
                let changed = nodes::patch(db, &id, fields)?;
                let expected = Some(previous(&changed, &old));
                Set {
                    id,
                    fields: old,
                    expected,
                }
            }
            Move { id, position } => {
                let n = nodes::get(db, &id)?;
                let old = nodes::position_after(db, &n)?;
                nodes::move_nodes(
                    db,
                    crate::domain::Move {
                        ids: vec![id.clone()],
                        position,
                    },
                )?;
                Move { id, position: old }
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
        };
        undo.push(op);
    }
    undo.reverse();
    Ok(undo)
}
