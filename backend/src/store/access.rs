use crate::domain::{Error, Result, auth::*};
use rusqlite::{Connection, OptionalExtension, Row, params};
use std::ops::Deref;

#[derive(Clone, Default)]
pub struct Access {
    pub session: String,
    pub token: Option<String>,
    pub grant: String,
}

pub struct Workspace<'a> {
    pub db: &'a Connection,
    pub owner: String,
    pub root: Option<String>,
}
impl Deref for Workspace<'_> {
    type Target = Connection;
    fn deref(&self) -> &Connection {
        self.db
    }
}
impl<'a> Workspace<'a> {
    pub fn personal(db: &'a Connection, owner: String) -> Self {
        Self {
            db,
            owner,
            root: None,
        }
    }

    // Resolve each supplied target upwards. Stop at the share root, including
    // the root itself in the active-owner and soft-deletion checks.
    pub fn check(&self, id: &str) -> Result<usize> {
        let Some(root) = &self.root else { return Ok(0) };
        self.db
            .prepare_cached(
                "WITH RECURSIVE ancestors(id,parent_id,depth) AS (
            SELECT id,parent_id,0 FROM nodes WHERE owner_id=?1 AND id=?2 AND deleted_at IS NULL
            UNION ALL
            SELECT n.id,n.parent_id,a.depth+1 FROM nodes n JOIN ancestors a ON n.id=a.parent_id
            WHERE n.owner_id=?1 AND n.deleted_at IS NULL AND a.depth<256 AND a.id<>?3
          ) SELECT depth FROM ancestors WHERE id=?3",
            )?
            .query_row(params![self.owner, id, root], |r| {
                Ok(r.get::<_, u16>(0)? as usize)
            })
            .optional()?
            .ok_or(Error::Forbidden)
    }

    pub fn movable(&self, id: &str) -> Result<()> {
        if self.root.as_deref() == Some(id) {
            return Err(Error::Forbidden);
        }
        self.check(id)?;
        Ok(())
    }

    pub fn parent(&self, parent: Option<&str>) -> Result<usize> {
        match parent {
            Some(id) => self.check(id),
            None if self.root.is_some() => Err(Error::Forbidden),
            None => Ok(0),
        }
    }
}

pub fn trial_id(db: &Connection) -> Result<Option<String>> {
    Ok(db
        .query_row(
            "SELECT id FROM users WHERE username='test' AND password_hash=?1
             AND role='user' AND is_active=1",
            [TRIAL_MARKER],
            |r| r.get(0),
        )
        .optional()?)
}

pub fn decode_user(row: &Row<'_>) -> rusqlite::Result<User> {
    Ok(User {
        id: row.get(0)?,
        username: row.get(1)?,
        display_name: row.get(2)?,
        role: row.get(3)?,
        is_active: row.get(4)?,
        is_trial: row.get(5)?,
    })
}

pub struct Share {
    pub id: String,
    pub owner: String,
    pub root: String,
    pub editable: bool,
    pub password: Option<String>,
}

impl Access {
    pub fn user(&self, db: &Connection) -> Result<User> {
        db.query_row("SELECT u.id,u.username,u.display_name,u.role,u.is_active,u.password_hash=?2 FROM sessions s
            JOIN users u ON u.id=s.user_id WHERE token_hash=?1 AND expires_at>unixepoch() AND u.is_active=1",
            [self.session.as_str(),TRIAL_MARKER],decode_user).optional()?.ok_or(Error::Unauthorized)
    }

    pub fn admin(&self, db: &Connection) -> Result<User> {
        let u = self.user(db)?;
        if u.role != "admin" || u.is_trial {
            return Err(Error::Forbidden);
        }
        Ok(u)
    }

    pub fn share(&self, db: &Connection) -> Result<Share> {
        let token = self.token.as_deref().ok_or(Error::Gone)?;
        let (share,login)=db.query_row("SELECT s.id,s.created_by,s.root_node_id,s.permission,s.password_hash,s.require_login
          FROM shares s JOIN users u ON s.created_by=u.id AND u.is_active=1
          JOIN nodes n ON n.id=s.root_node_id AND n.owner_id=s.created_by AND n.deleted_at IS NULL
          WHERE s.token=?1 AND s.is_revoked=0 AND (s.expires_at IS NULL OR s.expires_at>unixepoch())",
          [token],|r| Ok((Share{id:r.get(0)?,owner:r.get(1)?,root:r.get(2)?,
            editable:r.get::<_,String>(3)?=="edit",password:r.get(4)?},r.get::<_,bool>(5)?)))
          .optional()?.ok_or(Error::Gone)?;
        if login && self.user(db)?.is_trial {
            return Err(Error::Unauthorized);
        }
        Ok(share)
    }

    pub fn scope<'a>(&self, db: &'a Connection, write: bool) -> Result<Workspace<'a>> {
        if self.token.is_none() {
            return Ok(Workspace::personal(db, self.user(db)?.id));
        }
        let share = self.share(db)?;
        if share.password.is_some() {
            let valid: bool = db.query_row(
                "SELECT EXISTS(SELECT 1 FROM share_grants WHERE share_id=?1
                AND token_hash=?2 AND expires_at>unixepoch())",
                params![share.id, self.grant],
                |r| r.get(0),
            )?;
            if !valid {
                return Err(Error::Locked);
            }
        }
        if write && !share.editable {
            return Err(Error::Forbidden);
        }
        Ok(Workspace {
            db,
            owner: share.owner,
            root: Some(share.root),
        })
    }
}
