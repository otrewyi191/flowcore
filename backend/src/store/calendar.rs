use super::{access::Workspace, nodes, tasks};
use crate::domain::{Changes, Create, Error, Position, Result, Text};
use rusqlite::{OptionalExtension, params};

const MONTHS: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];
const WEEKDAYS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// All four lookups and any missing nodes are handled by one writer transaction.
// Keep the user's collapse state. A removed or relocated branch is never moved
// back automatically, and restoring it cannot claim a replacement's identity.
pub fn open(db: &Workspace<'_>, day: &str) -> Result<Changes> {
    if db.root.is_some() {
        return Err(Error::Forbidden);
    }
    tasks::validate_date(db, day)?;
    let (month, weekday, number): (u8, u8, u8) = db.query_row(
        "SELECT CAST(strftime('%m',?1) AS INTEGER), CAST(strftime('%w',?1) AS INTEGER),
         CAST(strftime('%d',?1) AS INTEGER)",
        [day],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let month_name = MONTHS[usize::from(month - 1)];
    let title = format!(
        "{}, {} {}",
        WEEKDAYS[usize::from(weekday)],
        month_name,
        number
    );
    let mut changes = Changes::default();
    let mut parent: Option<String> = None;
    for (period, content) in [
        ("calendar", "Calendar"),
        (&day[..4], &day[..4]),
        (&day[..7], month_name),
        (day, title.as_str()),
    ] {
        let existing: Option<String> = db
            .query_row(
                "SELECT n.id FROM calendar_notes c JOIN nodes n ON n.id=c.node_id
             WHERE c.owner_id=?1 AND n.owner_id=?1 AND c.period=?2
             AND n.parent_id IS ?3 AND n.deleted_at IS NULL",
                params![db.owner, period, parent],
                |row| row.get(0),
            )
            .optional()?;
        let id = if let Some(id) = existing {
            id
        } else {
            let before_id = db
                .query_row(
                    "SELECT n.id FROM calendar_notes c JOIN nodes n ON n.id=c.node_id
                 WHERE c.owner_id=?1 AND n.owner_id=?1 AND c.period>?2
                   AND n.parent_id IS ?3 AND n.deleted_at IS NULL ORDER BY c.period LIMIT 1",
                    params![db.owner, period, parent],
                    |r| r.get(0),
                )
                .optional()?;
            let mut created = nodes::create_child(
                db,
                Create {
                    position: Position {
                        parent_id: parent,
                        before_id,
                    },
                    text: Text {
                        content: content.into(),
                        is_collapsed: period != day,
                        ..Default::default()
                    },
                },
                false,
            )?;
            let id = created.focus.ok_or(Error::Missing)?;
            db.execute(
                "INSERT INTO calendar_notes(owner_id,period,node_id) VALUES(?1,?2,?3)
                 ON CONFLICT(owner_id,period) DO UPDATE SET node_id=excluded.node_id",
                params![db.owner, period, id],
            )?;
            // Include any siblings whose fractional keys were rebalanced.
            created.nodes.retain(|n| n.id != id);
            changes.nodes.extend(created.nodes);
            id
        };
        changes.nodes.push(nodes::get(db, &id)?);
        parent = Some(id);
    }
    changes.focus = parent;
    Ok(changes)
}
