use super::*;
use crate::{
    domain::auth::*,
    store::access::{decode_user, trial_id},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use uuid::Uuid;

pub fn routes() -> Router<Store> {
    Router::new()
        .route("/api/auth/login", post(login))
        .route("/api/auth/trial", get(trial_available).post(trial_login))
        .route("/api/auth/logout", post(logout))
        .route("/api/auth/me", get(me))
        .route(
            "/api/auth/bootstrap",
            get(bootstrap).layer(CompressionLayer::new()),
        )
        .route(
            "/api/auth/preferences",
            axum::routing::patch(save_preferences),
        )
        .route("/api/auth/password", post(change_password))
        .route("/api/admin/users", get(list).post(create_user))
        .route("/api/admin/users/{id}", axum::routing::patch(update_user))
}

pub fn with_cookie(
    headers: &HeaderMap,
    name: &str,
    value: &str,
    path: &str,
    seconds: i64,
    data: impl Serialize,
) -> Response {
    let secure = if headers
        .get(header::ORIGIN)
        .is_some_and(|s| s.as_bytes().starts_with(b"https://"))
    {
        "; Secure"
    } else {
        ""
    };
    let cookie =
        format!("{name}={value}; Path={path}; HttpOnly; SameSite=Lax; Max-Age={seconds}{secure}");
    ([(header::SET_COOKIE, cookie)], Json(data)).into_response()
}

enum Login {
    Password { id: String, encoded: String },
    Trial,
}

async fn trial_available(State(db): State<Store>) -> Result<Json<bool>> {
    db.read(|c| Ok(trial_id(c)?.is_some())).await.map(Json)
}

async fn trial_login(State(db): State<Store>, headers: HeaderMap, a: Access) -> Result<Response> {
    start_session(db, headers, a, Login::Trial).await
}

async fn login(
    State(db): State<Store>,
    headers: HeaderMap,
    a: Access,
    Json(input): Json<Credentials>,
) -> Result<Response> {
    let (id, encoded) = db
        .read(move |c| {
            c.query_row(
                "SELECT id,password_hash FROM users WHERE username=?1 AND is_active=1",
                [input.username.trim()],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()?
            .ok_or(Error::Credentials)
        })
        .await?;
    if encoded == TRIAL_MARKER || !verify(input.password, encoded.clone()).await? {
        return Err(Error::Credentials);
    }
    start_session(db, headers, a, Login::Password { id, encoded }).await
}

async fn start_session(db: Store, headers: HeaderMap, a: Access, login: Login) -> Result<Response> {
    let raw = token();
    let hash = digest(raw.as_bytes());
    let user = db
        .write(move |c| {
            // Recheck eligibility in the same transaction that creates the session.
            let id = match login {
                Login::Trial => trial_id(c)?.ok_or(Error::Forbidden)?,
                Login::Password { id, encoded } => c
                    .query_row(
                        "SELECT id FROM users WHERE id=?1 AND password_hash=?2 AND is_active=1",
                        [id, encoded],
                        |r| r.get(0),
                    )
                    .optional()?
                    .ok_or(Error::Credentials)?,
            };
            c.execute(
                "DELETE FROM sessions WHERE token_hash=?1 OR expires_at<=unixepoch()",
                [a.session],
            )?;
            c.execute(
                "INSERT INTO sessions(token_hash,user_id,expires_at,created_at)
                 VALUES(?1,?2,unixepoch()+?3,unixepoch())",
                params![hash, id, SESSION_SECONDS],
            )?;
            get_user(c, &id)
        })
        .await?;
    Ok(with_cookie(
        &headers,
        "flowcore_session",
        &raw,
        "/",
        SESSION_SECONDS,
        user,
    ))
}

async fn logout(State(db): State<Store>, headers: HeaderMap, a: Access) -> Result<Response> {
    db.write(move |c| {
        c.execute("DELETE FROM sessions WHERE token_hash=?1", [a.session])?;
        Ok(())
    })
    .await?;
    Ok(with_cookie(&headers, "flowcore_session", "", "/", 0, ()))
}
#[derive(Serialize)]
struct Profile {
    #[serde(flatten)]
    user: User,
    writing_font: String,
}

async fn me(State(db): State<Store>, a: Access) -> Result<Json<Profile>> {
    db.read(move |c| profile(c, a.user(c)?)).await.map(Json)
}

fn profile(c: &Connection, user: User) -> Result<Profile> {
    let writing_font = c
        .query_row(
            "SELECT writing_font FROM user_preferences WHERE user_id=?1",
            [&user.id],
            |row| row.get(0),
        )
        .optional()?
        .unwrap_or_else(|| "zhenkai".to_owned());
    Ok(Profile { user, writing_font })
}

#[derive(Serialize)]
struct Bootstrap {
    user: Profile,
    snapshot: super::mirrors::Snapshot,
}

async fn bootstrap(State(db): State<Store>, a: Access) -> Result<Json<Bootstrap>> {
    db.read(move |c| {
        let user = a.user(c)?;
        let scope = crate::store::access::Workspace::personal(c, user.id.clone());
        Ok(Bootstrap {
            user: profile(c, user)?,
            snapshot: super::mirrors::read_snapshot(&scope)?,
        })
    })
    .await
    .map(Json)
}

#[derive(Deserialize, Serialize)]
struct Preferences {
    writing_font: String,
}

async fn save_preferences(
    State(db): State<Store>,
    a: Access,
    Json(input): Json<Preferences>,
) -> Result<Json<Preferences>> {
    if !matches!(
        input.writing_font.as_str(),
        "zhenkai" | "wenkai" | "courier" | "system"
    ) {
        return Err(Error::Invalid("不支持此笔记字体"));
    }
    db.write(move |c| {
        let user = a.user(c)?;
        if user.is_trial {
            return Err(Error::Forbidden);
        }
        c.execute(
            "INSERT INTO user_preferences(user_id,writing_font) VALUES (?1,?2)
             ON CONFLICT(user_id) DO UPDATE SET writing_font=excluded.writing_font",
            params![user.id, input.writing_font],
        )?;
        Ok(input)
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
struct Change {
    current_password: String,
    password: String,
}
async fn change_password(
    State(db): State<Store>,
    a: Access,
    headers: HeaderMap,
    Json(input): Json<Change>,
) -> Result<Response> {
    let access = a.clone();
    let old = db
        .read(move |c| {
            let user = access.user(c)?;
            if user.is_trial {
                return Err(Error::Forbidden);
            }
            Ok(c.query_row(
                "SELECT password_hash FROM users WHERE id=?1",
                [user.id],
                |r| r.get::<_, String>(0),
            )?)
        })
        .await?;
    if !verify(input.current_password, old).await? {
        return Err(Error::Invalid("原密码错误"));
    }
    let encoded = hash(input.password).await?;
    db.write(move |c| {
        let id = a.user(c)?.id;
        c.execute(
            "UPDATE users SET password_hash=?1,updated_at=unixepoch() WHERE id=?2",
            [&encoded, &id],
        )?;
        invalidate(c, &id)
    })
    .await?;
    Ok(with_cookie(&headers, "flowcore_session", "", "/", 0, ()))
}

fn invalidate(c: &Connection, id: &str) -> Result<()> {
    c.execute("DELETE FROM sessions WHERE user_id=?1", [id])?;
    Ok(())
}
fn get_user(c: &Connection, id: &str) -> Result<User> {
    c.query_row(
        "SELECT id,username,display_name,role,is_active,password_hash=?2 FROM users WHERE id=?1",
        [id, TRIAL_MARKER],
        decode_user,
    )
    .optional()?
    .ok_or(Error::Missing)
}

async fn list(State(db): State<Store>, a: Access) -> Result<Json<Vec<User>>> {
    db.read(move |c| {
        a.admin(c)?;
        Ok(c.prepare(
            "SELECT id,username,display_name,role,is_active,password_hash=?1 FROM users ORDER BY username",
        )?
        .query_map([TRIAL_MARKER], decode_user)?
        .collect::<rusqlite::Result<_>>()?)
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
struct NewUser {
    username: String,
    display_name: Option<String>,
    role: Option<String>,
    password: String,
}
fn role(value: &str) -> Result<&str> {
    match value {
        "user" | "admin" => Ok(value),
        _ => Err(Error::Invalid("无效角色")),
    }
}
async fn admin_hash(db: &Store, access: Access, password: String) -> Result<String> {
    db.read(move |c| access.admin(c)).await?;
    hash(password).await
}
async fn create_user(
    State(db): State<Store>,
    a: Access,
    Json(input): Json<NewUser>,
) -> Result<Json<User>> {
    let encoded = admin_hash(&db, a.clone(), input.password).await?;
    db.write(move |c| {
        a.admin(c)?;
        let id = Uuid::now_v7().to_string();
        let username = name(&input.username)?;
        let display = name(input.display_name.as_deref().unwrap_or(username))?;
        let role = role(input.role.as_deref().unwrap_or("user"))?;
        let inserted = c.execute(
            "INSERT INTO users(id,username,display_name,role,password_hash,created_at,updated_at)
            VALUES(?1,?2,?3,?4,?5,unixepoch(),unixepoch()) ON CONFLICT(username) DO NOTHING",
            params![id, username, display, role, encoded],
        )?;
        if inserted == 0 {
            return Err(Error::Invalid("用户名已存在"));
        }
        get_user(c, &id)
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UserPatch {
    display_name: Option<String>,
    password: Option<String>,
    role: Option<String>,
    is_active: Option<bool>,
}

async fn update_user(
    State(db): State<Store>,
    a: Access,
    Path(id): Path<String>,
    Json(p): Json<UserPatch>,
) -> Result<Json<User>> {
    let encoded = match p.password {
        Some(value) => Some(admin_hash(&db, a.clone(), value).await?),
        None => None,
    };
    db.write(move|c|{
        let actor=a.admin(c)?;
        let old=get_user(c,&id)?;
        if old.is_trial && (p.role.is_some() || p.display_name.is_some() || encoded.is_some()) {
            return Err(Error::Invalid("试用账号只允许启用或停用"));
        }
        let display=name(p.display_name.as_deref().unwrap_or(&old.display_name))?;
        let role=role(p.role.as_deref().unwrap_or(&old.role))?;
        let active=p.is_active.unwrap_or(old.is_active);
        if actor.id==id && (!active || role!="admin" || encoded.is_some()){
            return Err(Error::Invalid("不能停用或降级当前管理员，请在个人设置中修改自己的密码"))
        }
        c.execute("UPDATE users SET display_name=?1,role=?2,is_active=?3,password_hash=coalesce(?4,password_hash),
            updated_at=unixepoch() WHERE id=?5",params![display,role,active,encoded,id])?;
        if !active || encoded.is_some() || old.role!=role {invalidate(c,&id)?;}
        get_user(c,&id)
    }).await.map(Json)
}
