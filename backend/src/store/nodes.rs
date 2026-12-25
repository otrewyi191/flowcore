use super::{access::Workspace, documents, mirrors, trash};
use crate::domain::{search::Term, *};
use rusqlite::{OptionalExtension, Row, params, params_from_iter};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

const SELECT: &str = "SELECT id,parent_id,sort_key,content,note,is_completed,is_collapsed,version,
    (SELECT count(*) FROM attachments a WHERE a.node_id=nodes.id AND a.owner_id=nodes.owner_id),layout,
    (SELECT state FROM node_documents d WHERE d.node_id=nodes.id),
    (SELECT value FROM node_meta m WHERE m.node_id=nodes.id),
    (parent_id IS NULL AND EXISTS(SELECT 1 FROM inbox_entries i WHERE i.node_id=nodes.id)),
    (SELECT period FROM calendar_notes c WHERE c.node_id=nodes.id AND c.owner_id=nodes.owner_id),
    (SELECT max(c.id) FROM node_comments c WHERE c.node_id=nodes.id),
    created_at,updated_at
    FROM nodes WHERE owner_id=?1 AND deleted_at IS NULL";
const SUBTREE: &str = "WITH RECURSIVE tree(id) AS (
    SELECT id FROM nodes WHERE owner_id=?1 AND deleted_at IS NULL AND id=?2
    UNION SELECT n.id FROM nodes n JOIN tree t ON n.parent_id=t.id
    WHERE n.owner_id=?1 AND n.deleted_at IS NULL)";

fn decode(row: &Row<'_>) -> rusqlite::Result<Node> {
    Ok(Node {
        inbox: row.get(12)?,
        calendar_key: row.get(13)?,
        last_comment: row.get(14)?,
        meta: super::tasks::decode(row)?,
        id: row.get(0)?,
        parent_id: row.get(1)?,
        sort_key: row.get(2)?,
        content: row.get(3)?,
        note: row.get(4)?,
        is_completed: row.get(5)?,
        is_collapsed: row.get(6)?,
        version: row.get(7)?,
        created_at: row.get(15)?,
        updated_at: row.get(16)?,
        attachment_count: row.get(8)?,
        layout: row.get(9)?,
        y_state: row.get(10)?,
    })
}

pub fn get(db: &Workspace<'_>, id: &str) -> Result<Node> {
    db.check(id)?;
    let mut node = db
        .prepare_cached(&format!("{SELECT} AND id=?2"))?
        .query_row([db.owner.as_str(), id], decode)
        .optional()?
        .ok_or(Error::Missing)?;
    if db.root.is_some() {
        node.inbox = false;
        node.calendar_key = None;
    }
    if db.root.as_deref() == Some(id) {
        node.parent_id = None;
    }
    Ok(node)
}

pub fn tree(db: &Workspace<'_>, root: Option<&str>) -> Result<Vec<Node>> {
    let root = root.or(db.root.as_deref());
    let order = "ORDER BY parent_id, sort_key";
    if let Some(id) = root {
        db.check(id)?;
        let sql = format!("{SUBTREE} {SELECT} AND id IN tree {order}");
        let nodes = db
            .prepare(&sql)?
            .query_map([db.owner.as_str(), id], decode)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if nodes.is_empty() {
            return Err(Error::Missing);
        }
        visible(db, nodes)
    } else {
        Ok(db
            .prepare(&format!("{SELECT} {order}"))?
            .query_map([db.owner.as_str()], decode)?
            .collect::<rusqlite::Result<_>>()?)
    }
}

fn visible(db: &Workspace<'_>, mut rows: Vec<Node>) -> Result<Vec<Node>> {
    if let Some(root) = &db.root {
        let mut result = Vec::new();
        for mut node in rows.drain(..) {
            match db.check(&node.id) {
                Ok(_) => {
                    node.inbox = false;
                    node.calendar_key = None;
                    if node.id == *root {
                        node.parent_id = None;
                    }
                    result.push(node);
                }
                Err(Error::Forbidden) => continue,
                Err(e) => return Err(e),
            }
        }
        return Ok(result);
    }
    Ok(rows)
}

pub fn search_nodes(db: &Workspace<'_>, q: &str) -> Result<Vec<Node>> {
    let Some((ancestor_query, item_query)) = search::nested_parts(q)? else {
        return search_matches(db, q);
    };
    if ancestor_query.is_empty() || item_query.is_empty() {
        return Ok(Vec::new());
    }
    let mut stack: Vec<_> = search_matches(db, ancestor_query)?
        .into_iter()
        .map(|node| node.id)
        .collect();
    if stack.is_empty() {
        return Ok(Vec::new());
    }
    let mut matches = search_matches(db, item_query)?;
    if matches.is_empty() {
        return Ok(matches);
    }
    let edges = "SELECT parent_id,id FROM nodes WHERE owner_id=?1 AND deleted_at IS NULL AND parent_id IS NOT NULL";
    let (sql, parameters) = match &db.root {
        Some(root) => (
            format!("{SUBTREE} {edges} AND id IN tree"),
            vec![&db.owner, root],
        ),
        None => (edges.to_owned(), vec![&db.owner]),
    };
    let mut statement = db.prepare(&sql)?;
    let mut children: HashMap<String, Vec<String>> = HashMap::new();
    for edge in statement.query_map(params_from_iter(parameters), |row| {
        Ok((row.get(0)?, row.get(1)?))
    })? {
        let (parent, child) = edge?;
        children.entry(parent).or_default().push(child);
    }
    let mut descendants = HashSet::new();
    while let Some(parent) = stack.pop() {
        for child in children.get(&parent).into_iter().flatten() {
            if descendants.insert(child.clone()) {
                stack.push(child.clone());
            }
        }
    }
    matches.retain(|node| descendants.contains(&node.id));
    Ok(matches)
}

fn search_matches(db: &Workspace<'_>, q: &str) -> Result<Vec<Node>> {
    let mut sql = SELECT.to_owned();
    let mut args = vec![db.owner.as_str().to_owned()];
    if let Some(root) = &db.root {
        sql = format!("{SUBTREE} {SELECT} AND id IN tree");
        args.push(root.clone());
    }
    let mut filters = Vec::new();
    for term in search::parse(q)? {
        match term {
            Term::Filter(filter, exclude) => filters.push((filter, exclude)),
            Term::Match(phrase, exclude) => {
                if exclude {
                    sql.push_str(" AND NOT");
                } else {
                    sql.push_str(" AND");
                }
                sql.push_str(" rowid IN (SELECT rowid FROM nodes_fts WHERE nodes_fts MATCH ?)");
                args.push(phrase);
            }
            Term::Like(pattern, exclude) => {
                if exclude {
                    sql.push_str(" AND NOT");
                } else {
                    sql.push_str(" AND");
                }
                sql.push_str(" (content LIKE ? ESCAPE '\\' OR note LIKE ? ESCAPE '\\')");
                args.push(pattern.clone());
                args.push(pattern);
            }
        }
    }
    let rows = db
        .prepare(&sql)?
        .query_map(params_from_iter(args), decode)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut rows = visible(db, rows)?;
    rows.retain(|row| {
        filters
            .iter()
            .all(|(filter, exclude)| filter.matches(row) != *exclude)
    });
    Ok(rows)
}

fn siblings(db: &Workspace<'_>, parent: Option<&str>) -> Result<Vec<String>> {
    Ok(db
        .prepare_cached(
            "SELECT id FROM nodes WHERE owner_id=?1 AND parent_id IS ?2
        AND deleted_at IS NULL ORDER BY sort_key",
        )?
        .query_map(params![db.owner.as_str(), parent], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?)
}

const SIBLINGS:&str="SELECT id,sort_key,0 AS mirror FROM nodes WHERE owner_id=?1 AND parent_id IS ?2 AND deleted_at IS NULL
    UNION ALL SELECT m.id,m.sort_key,1 FROM node_mirrors m JOIN nodes n ON n.id=m.target_node_id AND n.deleted_at IS NULL
    WHERE m.owner_id=?1 AND m.parent_id IS ?2";

fn next(db: &Workspace<'_>, node: &Node) -> Result<Option<String>> {
    Ok(db
        .query_row(
            &format!("SELECT id FROM ({SIBLINGS}) WHERE sort_key>?3 ORDER BY sort_key LIMIT 1"),
            params![db.owner.as_str(), node.parent_id, node.sort_key],
            |r| r.get(0),
        )
        .optional()?)
}

pub(super) fn position_after(db: &Workspace<'_>, node: &Node) -> Result<Position> {
    Ok(Position {
        parent_id: node.parent_id.clone(),
        before_id: next(db, node)?,
    })
}

fn expand(db: &Workspace<'_>, parent: Option<&str>, changes: &mut Changes) -> Result<()> {
    if let Some(id) = parent
        && get(db, id)?.is_collapsed
    {
        changes.nodes.push(patch(
            db,
            id,
            Patch {
                is_collapsed: Some(false),
                ..Default::default()
            },
        )?);
    }
    Ok(())
}

// Recursing on the two halves keeps a large batch logarithmic in key length.
fn divide(keys: &mut [String], left: Option<&str>, right: Option<&str>) {
    if keys.is_empty() {
        return;
    }
    let (before, rest) = keys.split_at_mut(keys.len() / 2);
    let (mid, after) = rest.split_first_mut().unwrap();
    *mid = sort_key::between(left, right);
    divide(before, left, Some(mid));
    divide(after, Some(mid), right);
}

pub(super) fn allocate(
    db: &Workspace<'_>,
    pos: &Position,
    count: usize,
    moving: &HashSet<&String>,
    changes: &mut Changes,
) -> Result<Vec<String>> {
    let right = if let Some(id) = &pos.before_id {
        let (parent, sort_key) = match mirrors::get(db, id) {
            Ok(m) => (m.parent_id, m.sort_key),
            Err(Error::Missing) => {
                let n = get(db, id)?;
                (n.parent_id, n.sort_key)
            }
            Err(e) => return Err(e),
        };
        if parent != pos.parent_id {
            return Err(Error::Invalid("定位节点不在目标层级"));
        }
        Some(sort_key)
    } else {
        None
    };
    let left: Option<String> = db
        .query_row(
            &format!("SELECT sort_key FROM ({SIBLINGS}) WHERE (?3 IS NULL OR sort_key<?3) ORDER BY sort_key DESC LIMIT 1"),
            params![db.owner.as_str(), pos.parent_id, right],
            |r| r.get(0),
        )
        .optional()?;
    let mut keys = vec![String::new(); count];
    divide(&mut keys, left.as_deref(), right.as_deref());
    if keys.iter().any(|k| k.len() > sort_key::MAX_LEN) {
        let mut ids = db
            .prepare(&format!("{SIBLINGS} ORDER BY sort_key"))?
            .query_map(params![db.owner, pos.parent_id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, bool>(2)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        // A move within the same parent must not reserve two slots for an id.
        ids.retain(|(id, _)| !moving.contains(id));
        let offset = ids
            .iter()
            .position(|(id, _)| Some(id) == pos.before_id.as_ref())
            .unwrap_or(ids.len());
        let total = ids.len() + count;
        for (i, (id, mirror)) in ids.iter().enumerate() {
            let index = if i < offset { i } else { i + count };
            let key = sort_key::spaced(index, total);
            if *mirror {
                mirrors::get(db, id)?;
                db.execute(
                    "UPDATE node_mirrors SET sort_key=?2 WHERE id=?1",
                    params![id, key],
                )?;
                continue;
            }
            relocate(db, id, pos.parent_id.as_deref(), &key)?;
            changes.nodes.push(get(db, id)?);
        }
        for (i, key) in keys.iter_mut().enumerate() {
            *key = sort_key::spaced(i + offset, total);
        }
    }
    Ok(keys)
}

fn insert(db: &Workspace<'_>, parent: Option<&str>, key: &str, text: &Text) -> Result<Node> {
    insert_with_id(db, parent, key, text, &Uuid::now_v7().to_string())
}

fn insert_with_id(
    db: &Workspace<'_>,
    parent: Option<&str>,
    key: &str,
    text: &Text,
    id: &str,
) -> Result<Node> {
    db.prepare_cached("INSERT INTO nodes (id,owner_id,parent_id,sort_key,content,note,is_completed,is_collapsed,created_at,updated_at)
        VALUES(?1,?2,?3,?4,?5,?6,?7,?8,unixepoch(),unixepoch())")?
        .execute(params![id,db.owner.as_str(),parent,key,text.content,text.note,text.is_completed,text.is_collapsed])?;
    get(db, id)
}

pub fn append(db: &Workspace<'_>, anchor: &str, new_id: Uuid) -> Result<Changes> {
    let id = new_id.to_string();
    // A repeated request after a lost response returns the already-saved row.
    match get(db, &id) {
        Ok(node) => {
            return Ok(Changes {
                focus: Some(id),
                nodes: vec![node],
                ..Default::default()
            });
        }
        Err(Error::Missing) => {}
        Err(error) => return Err(error),
    }
    let anchor = get(db, anchor)?;
    let position = position_after(db, &anchor)?;
    let mut changes = Changes::default();
    let keys = allocate(db, &position, 1, &HashSet::new(), &mut changes)?;
    let node = insert_with_id(
        db,
        position.parent_id.as_deref(),
        &keys[0],
        &Text::default(),
        &id,
    )?;
    changes.nodes.push(node);
    changes.focus = Some(id);
    Ok(changes)
}

pub fn create(db: &Workspace<'_>, input: Create) -> Result<Changes> {
    create_child(db, input, true)
}

pub(super) fn create_child(db: &Workspace<'_>, input: Create, reveal: bool) -> Result<Changes> {
    let mut changes = Changes::default();
    let parent = input.position.parent_id.as_deref();
    if db.parent(parent)? >= 256 {
        return Err(Error::Forbidden);
    }
    if reveal {
        expand(db, parent, &mut changes)?;
    }
    let keys = allocate(db, &input.position, 1, &HashSet::new(), &mut changes)?;
    let node = insert(db, parent, &keys[0], &input.text)?;
    changes.focus = Some(node.id.clone());
    changes.nodes.push(node);
    Ok(changes)
}

pub fn patch(db: &Workspace<'_>, id: &str, mut p: Patch) -> Result<Node> {
    db.check(id)?;
    let old = if p.meta.is_some() || p.is_completed == Some(true) {
        Some(get(db, id)?)
    } else {
        None
    };
    if let Some(layout) = &p.layout {
        if !matches!(layout.as_str(), "list" | "board") {
            return Err(Error::Invalid("无效布局"));
        }
        db.execute(
            "UPDATE nodes SET layout=?3 WHERE owner_id=?1 AND id=?2 AND deleted_at IS NULL",
            params![db.owner, id, layout],
        )?;
    }
    if p.content.is_some() || p.note.is_some() {
        documents::patch(db, id, &p)?;
        if let Some(n) = old.as_ref() {
            super::tasks::patch(db, n, &mut p)?;
        }
        db.execute("UPDATE nodes SET content=coalesce(?3,content),note=coalesce(?4,note),
            is_completed=coalesce(?5,is_completed),is_collapsed=coalesce(?6,is_collapsed),
            version=version+1,updated_at=unixepoch() WHERE owner_id=?1 AND id=?2 AND deleted_at IS NULL",
            params![db.owner.as_str(),id,p.content,p.note,p.is_completed,p.is_collapsed])?;
    } else {
        if let Some(n) = old.as_ref() {
            super::tasks::patch(db, n, &mut p)?;
        }
        db.execute("UPDATE nodes SET is_completed=coalesce(?3,is_completed),is_collapsed=coalesce(?4,is_collapsed),
            version=version+1,updated_at=unixepoch() WHERE owner_id=?1 AND id=?2 AND deleted_at IS NULL",
            params![db.owner.as_str(),id,p.is_completed,p.is_collapsed])?;
    }
    get(db, id)
}

pub fn delete(db: &Workspace<'_>, id: &str) -> Result<Changes> {
    let removed = soft_delete(db, id)?;
    let batch = trash::record(db, id, &removed)?;
    Ok(Changes {
        removed,
        trash_id: db.root.is_none().then_some(batch),
        ..Default::default()
    })
}

fn soft_delete(db: &Workspace<'_>, id: &str) -> Result<Vec<String>> {
    db.movable(id)?;
    check_height(db, id, db.check(id)?)?;
    let sql = format!(
        "{SUBTREE} UPDATE nodes SET deleted_at=unixepoch(),updated_at=unixepoch(),
        version=version+1 WHERE id IN tree RETURNING id"
    );
    let removed = db
        .prepare(&sql)?
        .query_map([db.owner.as_str(), id], |r| r.get(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if removed.is_empty() {
        return Err(Error::Missing);
    }
    Ok(removed)
}

// An insert may have reused the hidden entry's key. Preserve the original key
// whenever possible and use the normal fractional allocator for a collision.
pub(super) fn restore_position(
    db: &Workspace<'_>,
    id: &String,
    parent: Option<&str>,
    key: &str,
    append: bool,
) -> Result<String> {
    let before_id = if append {
        None
    } else {
        let conflict: Option<String> = db
            .query_row(
                &format!("SELECT id FROM ({SIBLINGS}) WHERE sort_key=?3 AND id<>?4 LIMIT 1"),
                params![db.owner, parent, key, id],
                |r| r.get(0),
            )
            .optional()?;
        if conflict.is_none() {
            return Ok(key.to_owned());
        }
        conflict
    };
    let pos = Position {
        parent_id: parent.map(str::to_owned),
        before_id,
    };
    let keys = allocate(db, &pos, 1, &HashSet::from([id]), &mut Changes::default())?;
    Ok(keys.into_iter().next().unwrap())
}

fn relocate(db: &Workspace<'_>, id: &str, parent: Option<&str>, key: &str) -> Result<()> {
    db.prepare_cached(
        "UPDATE nodes SET parent_id=?3,sort_key=?4,updated_at=unixepoch(),version=version+1
        WHERE owner_id=?1 AND id=?2 AND deleted_at IS NULL",
    )?
    .execute(params![db.owner.as_str(), id, parent, key])?;
    Ok(())
}

fn validate_path(
    db: &Workspace<'_>,
    mut parent: Option<String>,
    moving: &HashSet<&String>,
) -> Result<()> {
    while let Some(id) = parent {
        if moving.contains(&id) {
            return Err(Error::Invalid("不能移动到自身、子树或同时移动祖先与后代"));
        }
        parent = get(db, &id)?.parent_id;
    }
    Ok(())
}

// Shared edits cannot carry descendants beyond the maximum verifiable chain.
pub(super) fn check_height(db: &Workspace<'_>, id: &str, depth: usize) -> Result<()> {
    if db.root.is_none() {
        return Ok(());
    }
    if depth > 256 {
        return Err(Error::Forbidden);
    }
    let too_deep: bool = db.query_row(
        "WITH RECURSIVE branch(id,depth) AS (
      SELECT ?2, ?3 UNION ALL
      SELECT n.id,b.depth+1 FROM nodes n JOIN branch b ON n.parent_id=b.id
      WHERE n.owner_id=?1 AND n.deleted_at IS NULL AND b.depth<=256
    ) SELECT EXISTS(SELECT 1 FROM branch WHERE depth>256)",
        params![db.owner, id, depth as i64],
        |r| r.get(0),
    )?;
    if too_deep {
        return Err(Error::Forbidden);
    }
    Ok(())
}

pub fn move_nodes(db: &Workspace<'_>, input: Move) -> Result<Changes> {
    let Move { ids, position } = input;
    let moving: HashSet<_> = ids.iter().collect();
    if ids.is_empty()
        || moving.len() != ids.len()
        || position
            .before_id
            .as_ref()
            .is_some_and(|id| moving.contains(id))
    {
        return Err(Error::Invalid("无效的移动列表或目标位置"));
    }
    let depth = db.parent(position.parent_id.as_deref())?;
    validate_path(db, position.parent_id.clone(), &moving)?;
    for id in &ids {
        db.movable(id)?;
        mirrors::validate_edge(db, position.parent_id.as_deref(), id)?;
        check_height(db, id, (depth + 1).max(db.check(id)?))?;
        validate_path(db, get(db, id)?.parent_id, &moving)?;
    }
    let mut changes = Changes::default();
    let parent = position.parent_id.as_deref();
    expand(db, parent, &mut changes)?;
    let keys = allocate(db, &position, ids.len(), &moving, &mut changes)?;
    for (id, key) in ids.iter().zip(keys) {
        relocate(db, id, parent, &key)?;
        changes.nodes.push(get(db, id)?);
    }
    Ok(changes)
}

pub fn indent(db: &Workspace<'_>, input: Indent) -> Result<Changes> {
    let ids = input.ids;
    let first = get(db, ids.first().ok_or(Error::Invalid("请选择节点"))?)?;
    db.movable(&first.id)?;
    let all = siblings(db, first.parent_id.as_deref())?;
    let start = all
        .windows(ids.len())
        .position(|slice| slice == ids)
        .ok_or(Error::Invalid("缩进需要按顺序选择连续的同级节点"))?;
    let position = if input.outdent {
        let parent = first.parent_id.ok_or(Error::Invalid("已在顶层"))?;
        db.movable(&parent)?;
        position_after(db, &get(db, &parent)?)?
    } else {
        if start == 0 {
            return Err(Error::Invalid("没有可缩入的上一项"));
        }
        Position {
            parent_id: Some(all[start - 1].clone()),
            before_id: None,
        }
    };
    move_nodes(db, Move { ids, position })
}

pub fn split(db: &Workspace<'_>, id: &str, input: Split) -> Result<Changes> {
    split_node(db, id, input, true)
}

pub(super) fn split_node(
    db: &Workspace<'_>,
    id: &str,
    input: Split,
    insert_before_at_start: bool,
) -> Result<Changes> {
    db.movable(id)?;
    let original = get(db, id)?;
    if let Some(expected) = input.expected
        && expected != original.content
    {
        return Err(Error::Invalid("节点已被其他人更新，请在最新内容上重新拆分"));
    }
    if let Some(day) = &input.day
        && (day.is_empty() || day != &original.meta.date)
    {
        return Err(Error::Invalid("日期已变化，请重新选择节点"));
    }
    if insert_before_at_start
        && input.left.is_empty()
        && !input.right.is_empty()
        && input.right == original.content
    {
        let mut changes = create(
            db,
            Create {
                position: Position {
                    parent_id: original.parent_id,
                    before_id: Some(id.to_owned()),
                },
                ..Default::default()
            },
        )?;
        let new = changes.nodes.last_mut().ok_or(Error::Missing)?;
        let meta = Meta {
            date: input.day.unwrap_or_default(),
            kind: if original.meta.kind == "todo" {
                "todo".into()
            } else {
                Meta::default().kind
            },
            ..Default::default()
        };
        if meta != Meta::default() {
            super::tasks::save(db, &new.id, &meta, &new.content, &new.note)?;
            new.meta = meta;
        }
        return Ok(changes);
    }
    let cut = input.left.encode_utf16().count() as i64;
    let moving = db
        .prepare("SELECT id,offset FROM node_links WHERE source=?1 AND offset>?2")?
        .query_map(params![id, cut], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let current = patch(
        db,
        id,
        Patch {
            content: Some(input.left),
            ..Default::default()
        },
    )?;
    let child = db
        .query_row(
            "SELECT id FROM nodes WHERE owner_id=?1 AND parent_id=?2
        AND deleted_at IS NULL ORDER BY sort_key LIMIT 1",
            [db.owner.as_str(), id],
            |r| r.get::<_, String>(0),
        )
        .optional()?;
    let blank =
        original.content.is_empty() && original.note.is_empty() && original.attachment_count == 0;
    let position = if !blank && !current.is_collapsed && child.is_some() {
        Position {
            parent_id: Some(id.to_owned()),
            before_id: child,
        }
    } else {
        position_after(db, &current)?
    };
    let mut changes = create(
        db,
        Create {
            position,
            text: Text {
                content: input.right,
                ..Default::default()
            },
        },
    )?;
    if let Some(new) = changes
        .nodes
        .iter_mut()
        .find(|n| Some(&n.id) == changes.focus.as_ref())
    {
        let mut meta = Meta::default();
        // A sibling must stay visible in the daily outline. Children already
        // inherit their position from the parent and need no separate due date.
        if new.parent_id == original.parent_id
            && let Some(day) = input.day
        {
            meta.date = day;
        }
        if original.meta.kind == "todo" {
            meta.kind = "todo".into();
        }
        let max = new.content.encode_utf16().count();
        for mut mark in original.meta.marks {
            mark.from = mark.from.saturating_sub(cut as usize);
            mark.to = mark.to.saturating_sub(cut as usize).min(max);
            if mark.to > mark.from {
                meta.marks.push(mark);
            }
        }
        if meta != Meta::default() {
            super::tasks::save(db, &new.id, &meta, &new.content, &new.note)?;
            new.meta = meta;
        }
    }
    for (key, pos) in moving {
        db.execute(
            "UPDATE node_links SET source=?1,offset=?2 WHERE id=?3",
            params![changes.focus, pos - cut, key],
        )?;
    }
    if !changes.nodes.iter().any(|n| n.id == id) {
        changes.nodes.push(current);
    }
    Ok(changes)
}

pub fn merge(db: &Workspace<'_>, id: &str, input: Merge) -> Result<Changes> {
    db.movable(id)?;
    let previous = get(db, &input.previous_id)?;
    let current = get(db, id)?;
    validate_path(db, Some(previous.id.clone()), &HashSet::from([&current.id]))?;
    let children = siblings(db, Some(id))?;
    let mut changes = if children.is_empty() {
        Changes::default()
    } else {
        move_nodes(
            db,
            Move {
                ids: children,
                position: Position {
                    parent_id: Some(previous.id.clone()),
                    before_id: None,
                },
            },
        )?
    };
    let refs = db
        .prepare("SELECT id FROM node_mirrors WHERE parent_id=?1 AND owner_id=?2")?
        .query_map(params![id, db.owner], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for mid in refs {
        let m = mirrors::get(db, &mid)?;
        mirrors::put(
            db,
            Some(&mid),
            NewMirror {
                target_node_id: m.target_node_id,
                position: Position {
                    parent_id: Some(previous.id.clone()),
                    before_id: None,
                },
            },
        )?;
    }
    let note_join = previous.note.encode_utf16().count() + usize::from(!previous.note.is_empty());
    let note = [previous.note, current.note]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    db.execute(
        "UPDATE attachments SET node_id=?1 WHERE owner_id=?2 AND node_id=?3",
        params![previous.id, db.owner, id],
    )?;
    let join = previous.content.encode_utf16().count();
    let mut meta = previous.meta;
    for mut mark in current.meta.note_links {
        mark.from += note_join;
        mark.to += note_join;
        meta.note_links.push(mark);
    }
    for mut mark in current.meta.marks {
        mark.from += join;
        mark.to += join;
        meta.marks.push(mark);
    }
    if meta.date.is_empty() && !current.meta.date.is_empty() {
        meta.date = current.meta.date;
        meta.repeat = current.meta.repeat;
        if !meta.repeat.is_empty() {
            meta.kind = "todo".into();
        }
    }
    changes.nodes.retain(|n| n.id != previous.id);
    changes.nodes.push(patch(
        db,
        &previous.id,
        Patch {
            meta: Some(meta),
            content: Some(previous.content + &current.content),
            note: Some(note),
            ..Default::default()
        },
    )?);

    db.execute(
        "UPDATE node_links SET source=?1,offset=offset+?2 WHERE source=?3",
        params![previous.id, join as i64, id],
    )?;
    db.execute(
        "UPDATE node_links SET target=?1 WHERE target=?2",
        params![previous.id, id],
    )?;
    db.execute(
        "DELETE FROM node_links WHERE source=?1 AND target=?1",
        [&previous.id],
    )?;
    // A merge transfers the content and attachments to the surviving node.
    changes.removed = soft_delete(db, id)?;
    changes.focus = Some(previous.id);
    Ok(changes)
}

// Flat depth-first input avoids recursion limits, including in JSON decoders.
pub fn import(db: &Workspace<'_>, input: Import) -> Result<Changes> {
    let mut changes = Changes::default();
    if input.rows.is_empty() {
        return Err(Error::Invalid("文件没有大纲节点"));
    }
    if input.capture && (db.root.is_some() || input.parent_id.is_some() || input.after_id.is_some())
    {
        return Err(Error::Forbidden);
    }
    let depth = db.parent(input.parent_id.as_deref())?;
    let mut reuse = None;
    let before_id = if let Some(id) = input.after_id.as_deref() {
        db.movable(id)?;
        let anchor = get(db, id)?;
        if anchor.parent_id != input.parent_id {
            return Err(Error::Invalid("粘贴位置已移动，请重新选择"));
        }
        // Recheck the blank row inside the writer. Never overwrite a concurrent edit.
        if input.reuse_empty
            && anchor.content.is_empty()
            && anchor.note.is_empty()
            && !anchor.is_completed
            && !anchor.is_collapsed
            && anchor.attachment_count == 0
            && anchor.layout == "list"
            && anchor.meta == Meta::default()
            && db.query_row(
                "SELECT NOT EXISTS(SELECT 1 FROM nodes WHERE parent_id=?1 AND deleted_at IS NULL)
                AND NOT EXISTS(SELECT 1 FROM node_mirrors WHERE parent_id=?1 OR target_node_id=?1)
                AND NOT EXISTS(SELECT 1 FROM node_links WHERE source=?1 OR target=?1)
                AND NOT EXISTS(SELECT 1 FROM shares WHERE root_node_id=?1)",
                [id],
                |r| r.get::<_, bool>(0),
            )?
        {
            reuse = Some(id);
        }
        next(db, &anchor)?
    } else {
        None
    };
    let mut parents = Vec::new();
    let mut counts = HashMap::new();
    let mut path = Vec::new();
    for (i, row) in input.rows.iter().enumerate() {
        if row.depth > path.len() {
            return Err(Error::Invalid("导入层级不连续"));
        }
        if db.root.is_some() && depth + row.depth + 1 > 256 {
            return Err(Error::Forbidden);
        }
        path.truncate(row.depth);
        let parent = path.last().copied();
        *counts.entry(parent).or_insert(0usize) += 1;
        parents.push(parent);
        path.push(i);
    }
    expand(db, input.parent_id.as_deref(), &mut changes)?;
    let position = Position {
        parent_id: input.parent_id.clone(),
        before_id,
    };
    let roots = allocate(
        db,
        &position,
        counts[&None] - usize::from(reuse.is_some()),
        &HashSet::new(),
        &mut changes,
    )?;
    let mut indices = HashMap::new();
    let mut ids: Vec<String> = Vec::new();
    for (row, parent) in input.rows.iter().zip(parents) {
        if ids.is_empty()
            && let Some(id) = reuse
        {
            let n = patch(
                db,
                id,
                Patch {
                    content: Some(row.text.content.clone()),
                    note: Some(row.text.note.clone()),
                    is_completed: Some(row.text.is_completed),
                    is_collapsed: Some(row.text.is_collapsed),
                    meta: row.meta.clone(),
                    ..Default::default()
                },
            )?;
            ids.push(n.id.clone());
            changes.nodes.push(n);
            continue;
        }
        let index = indices.entry(parent).or_insert(0usize);
        let (parent_id, key) = match parent {
            Some(i) => (
                Some(ids[i].as_str()),
                sort_key::spaced(*index, counts[&parent]),
            ),
            None => (input.parent_id.as_deref(), roots[*index].clone()),
        };
        *index += 1;
        let mut node = insert(db, parent_id, &key, &row.text)?;
        if let Some(meta) = &row.meta {
            super::tasks::save(db, &node.id, meta, &node.content, &node.note)?;
            node.meta = meta.clone();
        }
        if input.capture && parent.is_none() {
            db.execute("INSERT INTO inbox_entries VALUES (?1)", [&node.id])?;
            node.inbox = true;
        }
        ids.push(node.id.clone());
        changes.nodes.push(node);
    }
    changes.focus = ids.pop();
    Ok(changes)
}
