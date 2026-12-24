use super::access::Workspace;
use crate::domain::{Error, Mark, Meta, Node, Patch, Result};
use rusqlite::params;

pub fn decode(row: &rusqlite::Row<'_>) -> rusqlite::Result<Meta> {
    match row.get::<_, Option<String>>(11)? {
        None => Ok(Meta::default()),
        Some(text) => serde_json::from_str(&text).map_err(|e| {
            rusqlite::Error::FromSqlConversionFailure(11, rusqlite::types::Type::Text, Box::new(e))
        }),
    }
}

pub(super) fn validate_date(db: &Workspace<'_>, day: &str) -> Result<()> {
    if day.len() != 10 || !day.is_ascii() || day.contains('\0') {
        return Err(Error::Invalid("无效日期"));
    }
    let valid: bool = db.query_row(
        "SELECT ?1 GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
         AND date(?1,'+0 days') IS ?1 AND ?1>='0001-01-01'",
        [day],
        |r| r.get(0),
    )?;
    if !valid {
        return Err(Error::Invalid("无效日期"));
    }
    Ok(())
}

fn validate_marks(marks: &[Mark], content: &str) -> Result<()> {
    if marks.is_empty() {
        return Ok(());
    }
    let units = content.encode_utf16().collect::<Vec<_>>();
    let valid =
        |i| i <= units.len() && !units.get(i).is_some_and(|x| (0xdc00..=0xdfff).contains(x));
    if marks.len() > 1024
        || marks.iter().any(|m| {
            !matches!(
                m.style.as_str(),
                "bold"
                    | "italic"
                    | "underline"
                    | "strike"
                    | "code"
                    | "link"
                    | "highlight"
                    | "red"
                    | "green"
                    | "blue"
                    | "purple"
                    | "color"
                    | "background"
                    | "font"
            ) || match (&*m.style, m.href.as_deref()) {
                ("link", Some(url)) => {
                    url.len() > 4096
                        || url.chars().any(char::is_whitespace)
                        || url.chars().any(char::is_control)
                        || !url.parse::<axum::http::Uri>().is_ok_and(|uri| {
                            matches!(uri.scheme_str(), Some("http" | "https"))
                                && uri.host().is_some()
                        })
                }
                ("link", None) | (_, Some(_)) => true,
                (_, None) => false,
            } || match (m.style.as_str(), m.value.as_deref()) {
                ("color" | "background", Some(value)) => {
                    !value.strip_prefix('#').is_some_and(|hex| {
                        matches!(hex.len(), 6 | 8) && hex.bytes().all(|ch| ch.is_ascii_hexdigit())
                    })
                }
                ("font", Some(value)) => {
                    value.is_empty()
                        || value.chars().count() > 180
                        || !value.chars().all(|ch| {
                            ch.is_alphanumeric() || matches!(ch, ' ' | ',' | '\'' | '"' | '-' | '_')
                        })
                }
                ("color" | "background" | "font", None) | (_, Some(_)) => true,
                (_, None) => false,
            } || !valid(m.from)
                || !valid(m.to)
                || m.from >= m.to
        })
    {
        return Err(Error::Invalid("文本样式或选区无效"));
    }

    Ok(())
}

pub fn save(db: &Workspace<'_>, id: &str, meta: &Meta, content: &str, note: &str) -> Result<()> {
    if !matches!(
        meta.kind.as_str(),
        "bullet"
            | "todo"
            | "heading"
            | "heading2"
            | "heading3"
            | "code"
            | "number"
            | "ai"
            | "paragraph"
            | "quote"
            | "divider"
    ) || !matches!(
        meta.repeat.as_str(),
        "" | "daily" | "weekly" | "monthly" | "yearly" | "weekday"
    ) || (!meta.repeat.is_empty() && (meta.kind != "todo" || meta.date.is_empty()))
    {
        return Err(Error::Invalid("无效的节点类型或重复规则"));
    }
    if !meta.date.is_empty() {
        validate_date(db, &meta.date)?;
    }
    validate_marks(&meta.marks, content)?;
    validate_marks(&meta.note_links, note)?;
    if *meta == Meta::default() {
        db.execute("DELETE FROM node_meta WHERE node_id=?1", [id])?;
    } else {
        let json = serde_json::to_string(meta).map_err(|_| Error::Invalid("无效样式"))?;
        db.execute("INSERT INTO node_meta VALUES(?1,?2) ON CONFLICT(node_id) DO UPDATE SET value=excluded.value",params![id,json])?;
    }
    Ok(())
}
pub fn patch(db: &Workspace<'_>, n: &Node, p: &mut Patch) -> Result<()> {
    if let Some(meta) = &p.meta {
        save(
            db,
            &n.id,
            meta,
            p.content.as_deref().unwrap_or(&n.content),
            p.note.as_deref().unwrap_or(&n.note),
        )?;
    } else if p.is_completed == Some(true) && !n.is_completed && !n.meta.repeat.is_empty() {
        let mut meta = n.meta.clone();
        let next:Option<String>=db.query_row("SELECT date(?1,CASE ?2
     WHEN 'daily' THEN '+1 day' WHEN 'weekly' THEN '+7 days' WHEN 'monthly' THEN '+1 month' WHEN 'yearly' THEN '+1 year'
     WHEN 'weekday' THEN CASE strftime('%w',?1) WHEN '5' THEN '+3 days' WHEN '6' THEN '+2 days' ELSE '+1 day' END END,'floor')",
     params![meta.date,meta.repeat],|r|r.get(0))?;
        meta.date = next.ok_or(Error::Invalid("日期超出范围"))?;
        save(
            db,
            &n.id,
            &meta,
            p.content.as_deref().unwrap_or(&n.content),
            p.note.as_deref().unwrap_or(&n.note),
        )?;
        p.is_completed = Some(false);
    }
    Ok(())
}
// Ranges use UTF-16 offsets, matching TipTap and Y.Text. Text edits outside
// a span only shift it. An edit inside it keeps the existing formatting.
pub fn remap(marks: &mut Vec<Mark>, head: usize, end: usize, new_end: usize) {
    for m in marks.iter_mut() {
        if m.to <= head {
            continue;
        }
        if m.from >= end {
            m.from = m.from - end + new_end
        } else if m.from > head {
            m.from = new_end
        }
        if m.to >= end {
            m.to = m.to - end + new_end
        } else {
            m.to = head
        }
    }
    marks.retain(|m| m.to > m.from);
}
