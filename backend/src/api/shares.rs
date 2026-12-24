use super::*;
use crate::domain::auth::{self, GRANT_SECONDS};
use rusqlite::{OptionalExtension, Row, params};
use serde::Serialize;
use uuid::Uuid;

pub fn routes() -> Router<Store> {
    Router::new()
        .route("/api/shares", get(list).post(create_link))
        .route("/api/shares/quick", post(quick_link))
        .route(
            "/api/shares/{id}",
            axum::routing::patch(change_permission).delete(revoke),
        )
        .route("/api/share/{token}", get(info))
        .route("/api/share/{token}/unlock", post(unlock))
}

#[derive(Deserialize)]
struct LinkInput {
    root_node_id: String,
    permission: String,
    #[serde(default)]
    require_login: bool,
    password: Option<String>,
    expires_at: Option<i64>,
}

#[derive(Serialize)]
struct Link {
    id: String,
    token: String,
    root_node_id: String,
    permission: String,
    require_login: bool,
    protected: bool,
    expires_at: Option<i64>,
    title: String,
}
const LINKS:&str="SELECT s.id,s.token,s.root_node_id,s.permission,s.require_login,s.password_hash IS NOT NULL,s.expires_at,n.content
    FROM shares s JOIN nodes n ON s.root_node_id=n.id AND s.created_by=n.owner_id
    WHERE s.created_by=?1 AND s.is_revoked=0 AND n.deleted_at IS NULL";
fn decode(r: &Row<'_>) -> rusqlite::Result<Link> {
    Ok(Link {
        id: r.get(0)?,
        token: r.get(1)?,
        root_node_id: r.get(2)?,
        permission: r.get(3)?,
        require_login: r.get(4)?,
        protected: r.get(5)?,
        expires_at: r.get(6)?,
        title: r.get(7)?,
    })
}

async fn list(State(db): State<Store>, a: Access) -> Result<Json<Vec<Link>>> {
    db.read(move |c| {
        let owner = a.user(c)?.id;
        Ok(c.prepare(&format!("{LINKS} ORDER BY s.id DESC"))?
            .query_map([owner], decode)?
            .collect::<rusqlite::Result<_>>()?)
    })
    .await
    .map(Json)
}

async fn create_link(
    State(db): State<Store>,
    a: Access,
    Json(input): Json<LinkInput>,
) -> Result<Json<Link>> {
    if !matches!(input.permission.as_str(), "read" | "edit") {
        return Err(Error::Invalid("分享权限无效"));
    }
    let hash = if let Some(pass) = input.password {
        let access = a.clone();
        db.read(move |c| access.user(c)).await?;
        Some(auth::hash(pass).await?)
    } else {
        None
    };
    db.write(move|c|{
        let scope=a.scope(c,true)?;
        nodes::get(&scope,&input.root_node_id)?;
        let id=Uuid::now_v7().to_string();
        let count=c.execute("INSERT INTO shares(id,token,root_node_id,created_by,permission,require_login,password_hash,expires_at,created_at)
          SELECT ?1,?2,?3,?4,?5,?6,?7,?8,unixepoch() WHERE ?8 IS NULL OR ?8>unixepoch()",
          params![id,auth::share_token(),input.root_node_id,scope.owner,input.permission,input.require_login,hash,input.expires_at])?;
        if count==0{return Err(Error::Invalid("有效期必须晚于当前时间"));}
        Ok(c.query_row(&format!("{LINKS} AND s.id=?2"),[scope.owner,id],decode)?)
    }).await.map(Json)
}

#[derive(Deserialize)]
struct QuickLink {
    root_node_id: String,
}

async fn quick_link(
    State(db): State<Store>,
    a: Access,
    Json(input): Json<QuickLink>,
) -> Result<Json<Link>> {
    db.write(move |c| {
        let scope = a.scope(c, true)?;
        nodes::get(&scope, &input.root_node_id)?;
        let existing = c.query_row(
            &format!("{LINKS} AND s.root_node_id=?2 AND s.permission='read'
                AND (s.expires_at IS NULL OR s.expires_at>unixepoch()) ORDER BY s.id DESC LIMIT 1"),
            params![scope.owner, input.root_node_id],
            decode,
        ).optional()?;
        if let Some(link) = existing {
            return Ok(link);
        }

        // Inherit the current edit link's access requirements when making a read-only copy.
        let restrictions: Option<(bool, Option<String>, Option<i64>)> = c.query_row(
            "SELECT require_login,password_hash,expires_at FROM shares
             WHERE created_by=?1 AND root_node_id=?2 AND permission='edit' AND is_revoked=0
             AND (expires_at IS NULL OR expires_at>unixepoch()) ORDER BY id DESC LIMIT 1",
            params![scope.owner, input.root_node_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        ).optional()?;
        let (login, password, expires) = restrictions.unwrap_or_default();
        let id = Uuid::now_v7().to_string();
        c.execute(
            "INSERT INTO shares(id,token,root_node_id,created_by,permission,require_login,password_hash,expires_at,created_at)
             VALUES (?1,?2,?3,?4,'read',?5,?6,?7,unixepoch())",
            params![id, auth::share_token(), input.root_node_id, scope.owner, login, password, expires],
        )?;
        Ok(c.query_row(&format!("{LINKS} AND s.id=?2"), params![scope.owner, id], decode)?)
    }).await.map(Json)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Permission {
    permission: String,
}

async fn change_permission(
    State(db): State<Store>,
    a: Access,
    Path(id): Path<String>,
    Json(input): Json<Permission>,
) -> Result<Json<Link>> {
    if !matches!(input.permission.as_str(), "read" | "edit") {
        return Err(Error::Invalid("分享权限无效"));
    }
    db.edit(a, None, String::new(), move |scope| {
        let link = scope
            .query_row(
                &format!(
                    "{LINKS} AND s.id=?2 AND (s.expires_at IS NULL OR s.expires_at>unixepoch())"
                ),
                params![scope.owner, id],
                decode,
            )
            .optional()?
            .ok_or(Error::Missing)?;
        scope.execute(
            "UPDATE shares SET permission=?1 WHERE id=?2",
            params![input.permission, id],
        )?;
        Ok(Link {
            permission: input.permission,
            ..link
        })
    })
    .await
    .map(Json)
}

async fn revoke(State(db): State<Store>, a: Access, Path(id): Path<String>) -> Result<Json<()>> {
    // Publish the change after commit so open share sockets immediately
    // recheck their scope, including idle tabs with no edits in flight.
    db.edit(a, None, String::new(), move |c| {
        if c.execute(
            "UPDATE shares SET is_revoked=1 WHERE id=?1 AND created_by=?2",
            params![id, c.owner],
        )? == 0
        {
            return Err(Error::Missing);
        }
        c.execute("DELETE FROM share_grants WHERE share_id=?1", [id])?;
        Ok(())
    })
    .await
    .map(Json)
}

async fn info(State(db): State<Store>, a: Access) -> Result<Json<serde_json::Value>> {
    db.read(move |c| {
        let scope = a.scope(c, false)?;
        Ok(json!({"root_node_id":scope.root,"editable":a.share(c)?.editable}))
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
struct Password {
    password: String,
}
async fn unlock(
    State(db): State<Store>,
    a: Access,
    headers: HeaderMap,
    Json(input): Json<Password>,
) -> Result<Response> {
    let access = a.clone();
    let share = db.read(move |c| access.share(c)).await?;
    let encoded = share.password.ok_or(Error::Invalid("此链接无需密码"))?;
    if !auth::verify(input.password, encoded).await? {
        return Err(Error::Locked);
    }
    let token = a.token.clone().ok_or(Error::Gone)?;
    let grant = auth::token();
    let digest = auth::digest(grant.as_bytes());
    db.write(move |c| {
        let current = a.share(c)?;
        if current.id != share.id {
            return Err(Error::Gone);
        }
        c.execute("DELETE FROM share_grants WHERE expires_at<=unixepoch()", [])?;
        c.execute(
            "INSERT INTO share_grants(token_hash,share_id,expires_at) VALUES(?1,?2,unixepoch()+?3)",
            params![digest, current.id, GRANT_SECONDS],
        )?;
        Ok(())
    })
    .await?;
    Ok(accounts::with_cookie(
        &headers,
        "flowcore_share",
        &grant,
        &format!("/api/share/{token}"),
        GRANT_SECONDS,
        (),
    ))
}
