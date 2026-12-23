//! One Yjs V1 document per canonical node. The FTS projection and the CRDT
//! state always commit together, including for HTTP split/merge and legacy PATCH.
use super::{access::Workspace, nodes};
use crate::domain::{Error, Node, Patch, Result};
use base64::{Engine, engine::general_purpose::STANDARD};
use rusqlite::params;
use yrs::{Doc, GetString, ReadTxn, StateVector, Text, Transact, Update, updates::decoder::Decode};

const BAD: Error = Error::Invalid("协同数据无效，请重新加载节点");
const MAX_STATE: usize = 4 * 1024 * 1024;

fn apply(doc: &Doc, encoded: &str) -> Result<()> {
    if encoded.len() > MAX_STATE {
        return Err(BAD);
    }
    let data = STANDARD.decode(encoded).map_err(|_| BAD)?;
    let update = Update::decode_v1(&data).map_err(|_| BAD)?;
    doc.transact_mut().apply_update(update).map_err(|_| BAD)?;
    let tx = doc.transact();
    if tx.store().pending_update().is_some()
        || tx.store().pending_ds().is_some()
        || tx
            .root_refs()
            .any(|(key, _)| !matches!(key, "content" | "note"))
    {
        return Err(BAD);
    }
    Ok(())
}

fn encode(doc: &Doc) -> String {
    STANDARD.encode(
        doc.transact()
            .encode_state_as_update_v1(&StateVector::default()),
    )
}

fn load(node: &Node) -> Result<Doc> {
    let doc = Doc::with_client_id(rand::random::<u32>() as u64 + 2);
    if let Some(state) = &node.y_state {
        apply(&doc, state)?;
    } else {
        // Both peers seed pre-P2 text with the same reserved client and field order.
        let seed = Doc::with_client_id(1);
        for (key, value) in [("content", &node.content), ("note", &node.note)] {
            let text = seed.get_or_insert_text(key);
            if !value.is_empty() {
                text.insert(&mut seed.transact_mut(), 0, value);
            }
        }
        apply(&doc, &encode(&seed))?;
    }
    Ok(doc)
}

fn replace(doc: &Doc, key: &str, value: &str) {
    let text = doc.get_or_insert_text(key);
    let mut tx = doc.transact_mut();
    let old = text.get_string(&tx);
    if old == value {
        return;
    }
    let prefix = old
        .chars()
        .zip(value.chars())
        .take_while(|(a, b)| a == b)
        .map(|(ch, _)| ch.len_utf8())
        .sum::<usize>();
    let suffix = old[prefix..]
        .chars()
        .rev()
        .zip(value[prefix..].chars().rev())
        .take_while(|(a, b)| a == b)
        .map(|(ch, _)| ch.len_utf8())
        .sum::<usize>();
    let len = old.len() - prefix - suffix;
    if len > 0 {
        text.remove_range(&mut tx, prefix as u32, len as u32);
    }
    let inserted = &value[prefix..value.len() - suffix];
    if !inserted.is_empty() {
        text.insert(&mut tx, prefix as u32, inserted);
    }
}

fn persist(db: &Workspace<'_>, node: &Node, state: &str) -> Result<()> {
    if state.len() > MAX_STATE {
        return Err(Error::Invalid("单个协同节点超过容量限制"));
    }
    db.execute(
        "INSERT INTO node_documents(node_id,state) VALUES(?1,?2)
      ON CONFLICT(node_id) DO UPDATE SET state=excluded.state",
        params![node.id, state],
    )?;
    Ok(())
}

pub fn patch(db: &Workspace<'_>, id: &str, p: &Patch) -> Result<()> {
    let node = nodes::get(db, id)?;
    let doc = load(&node)?;
    super::links::remap(
        db,
        &node,
        p.content.as_deref().unwrap_or(&node.content),
        p.note.as_deref().unwrap_or(&node.note),
    )?;
    if let Some(text) = &p.content {
        replace(&doc, "content", text);
    }
    if let Some(note) = &p.note {
        replace(&doc, "note", note);
    }
    persist(db, &node, &encode(&doc))
}

pub fn merge_update(db: &Workspace<'_>, id: &str, encoded: &str) -> Result<Node> {
    let node = nodes::get(db, id)?;
    // Malformed input must not take down the single writer.
    let (doc, content, note) = std::panic::catch_unwind(|| -> Result<_> {
        let doc = load(&node)?;
        apply(&doc, encoded)?;
        let content = doc.get_or_insert_text("content");
        let note = doc.get_or_insert_text("note");
        let (a, b) = {
            let tx = doc.transact();
            (content.get_string(&tx), note.get_string(&tx))
        };
        Ok((doc, a, b))
    })
    .map_err(|_| BAD)??;
    let state = encode(&doc);
    if node.y_state.as_deref() == Some(&state) {
        return Ok(node);
    }
    super::links::remap(db, &node, &content, &note)?;
    persist(db, &node, &state)?;
    db.execute(
        "UPDATE nodes SET content=?3,note=?4,version=version+1,updated_at=unixepoch()
        WHERE owner_id=?1 AND id=?2 AND deleted_at IS NULL",
        params![db.owner, id, content, note],
    )?;
    nodes::get(db, id)
}
