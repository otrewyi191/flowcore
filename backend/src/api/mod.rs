mod accounts;
mod comments;
mod files;
mod mirrors;
mod realtime;
mod shares;
mod trash;
use crate::store::access::Access;
use crate::{
    assets,
    domain::*,
    store::{Store, nodes},
};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, Query, State},
    handler::Handler,
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, post},
};
use axum::{
    extract::{FromRequestParts, Request},
    http::{HeaderMap, Method, header, request::Parts},
    middleware::{self, Next},
};
use serde::Deserialize;
use serde_json::json;
use std::collections::HashMap;
use tower_http::{compression::CompressionLayer, trace::TraceLayer};

impl IntoResponse for Error {
    fn into_response(self) -> Response {
        let status = match self {
            Self::Unauthorized | Self::Credentials => StatusCode::UNAUTHORIZED,
            Self::Forbidden => StatusCode::FORBIDDEN,
            Self::Locked => StatusCode::LOCKED,
            Self::Gone => StatusCode::GONE,
            Self::Missing => StatusCode::NOT_FOUND,
            Self::Invalid(_) => StatusCode::BAD_REQUEST,
            _ => {
                tracing::error!(error=%self,"database failure");
                StatusCode::INTERNAL_SERVER_ERROR
            }
        };
        let message = if status.is_server_error() {
            "数据库操作失败".to_string()
        } else {
            self.to_string()
        };
        (status, Json(json!({"error":message}))).into_response()
    }
}

#[derive(Deserialize)]
struct Subtree {
    root_id: Option<String>,
}
#[derive(Deserialize)]
struct Search {
    q: String,
}

#[derive(Deserialize)]
struct Target {
    id: String,
}

fn cookie(headers: &HeaderMap, name: &str) -> String {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|h| h.to_str().ok())
        .flat_map(|h| h.split(';'))
        .filter_map(|v| v.trim().split_once('='))
        .find(|(k, _)| *k == name)
        .map(|(_, v)| auth::digest(v.as_bytes()))
        .unwrap_or_default()
}

impl FromRequestParts<Store> for Access {
    type Rejection = Error;
    async fn from_request_parts(parts: &mut Parts, state: &Store) -> Result<Self> {
        let Path(mut values) = Path::<HashMap<String, String>>::from_request_parts(parts, state)
            .await
            .map_err(|_| Error::Forbidden)?;
        Ok(Self {
            session: cookie(&parts.headers, "flowcore_session"),
            grant: cookie(&parts.headers, "flowcore_share"),
            token: values.remove("token"),
        })
    }
}

// Same-origin forms and fetches only. CLI clients do not set Origin.
async fn same_origin(req: Request, next: Next) -> Response {
    let h = req.headers();
    if !matches!(*req.method(), Method::GET | Method::HEAD) || h.contains_key(header::UPGRADE) {
        if let Some(site) = h.get("sec-fetch-site")
            && site != "same-origin"
            && site != "none"
        {
            return Error::Forbidden.into_response();
        }
        if let Some(origin) = h.get(header::ORIGIN) {
            let authority = origin.to_str().ok().and_then(|v| {
                v.strip_prefix("https://")
                    .or_else(|| v.strip_prefix("http://"))
            });
            if authority.is_none() || authority != h.get(header::HOST).and_then(|v| v.to_str().ok())
            {
                return Error::Forbidden.into_response();
            }
        }
    }
    let mut response = next.run(req).await;
    response
        .headers_mut()
        .entry(header::CACHE_CONTROL)
        .or_insert("no-store".parse().unwrap());
    response
        .headers_mut()
        .insert(header::REFERRER_POLICY, "no-referrer".parse().unwrap());
    response
}

pub fn router(db: Store) -> Router {
    let nodes = Router::new()
        .route("/nodes", get(tree).post(create))
        .route("/nodes/{id}", get(one).patch(update).delete(remove))
        .route("/nodes/{id}/split", post(split))
        .route("/nodes/{id}/append", post(append))
        .route("/nodes/{id}/merge", post(merge))
        .route("/nodes/move", post(relocate))
        .route("/nodes/indent", post(indent))
        .route(
            "/nodes/import",
            post(import).layer(DefaultBodyLimit::max(32 * 1024 * 1024)),
        )
        .route("/search", get(search_nodes))
        .merge(files::routes())
        .merge(comments::routes())
        .merge(mirrors::routes())
        .merge(realtime::routes());
    Router::new()
        .route("/api/health", get(health))
        .route("/api/build", get(build_info))
        .route("/api/calendar/{day}", post(open_day))
        .merge(accounts::routes())
        .merge(shares::routes())
        .merge(trash::routes())
        .nest("/api", nodes.clone())
        .nest("/api/share/{token}", nodes)
        .fallback(assets::serve.layer(CompressionLayer::new()))
        .layer(TraceLayer::new_for_http())
        .layer(middleware::from_fn(same_origin))
        .with_state(db)
}

async fn open_day(
    access: Access,
    State(db): State<Store>,
    Path(day): Path<String>,
) -> Result<Json<Changes>> {
    db.edit(access, None, String::new(), move |c| {
        crate::store::calendar::open(c, &day)
    })
    .await
    .map(Json)
}

async fn health(State(db): State<Store>) -> Result<&'static str> {
    db.read(|c| {
        c.query_row(
            "SELECT id FROM users WHERE role='admin' AND is_active=1 LIMIT 1",
            [],
            |_| Ok(()),
        )?;
        Ok("ok")
    })
    .await
}

async fn build_info() -> Json<serde_json::Value> {
    let revision = std::env::var("FLOWCORE_BUILD_REVISION")
        .ok()
        .filter(|value| value.len() == 40 && value.bytes().all(|c| c.is_ascii_hexdigit()));
    let built_at = std::env::var("FLOWCORE_BUILT_AT")
        .ok()
        .and_then(|value| value.parse::<i64>().ok())
        .filter(|&secs| (1..=253_402_300_799).contains(&secs));
    Json(json!({
        "version": env!("CARGO_PKG_VERSION"),
        "revision": revision,
        "built_at": built_at,
    }))
}

async fn tree(
    access: Access,
    State(db): State<Store>,
    Query(query): Query<Subtree>,
) -> Result<Json<Vec<Node>>> {
    db.read(move |c| nodes::tree(&access.scope(c, false)?, query.root_id.as_deref()))
        .await
        .map(Json)
}

async fn one(
    access: Access,
    State(db): State<Store>,
    Path(Target { id }): Path<Target>,
) -> Result<Json<Node>> {
    db.read(move |c| nodes::get(&access.scope(c, false)?, &id))
        .await
        .map(Json)
}

async fn search_nodes(
    access: Access,
    State(db): State<Store>,
    Query(query): Query<Search>,
) -> Result<Json<Vec<Node>>> {
    db.read(move |c| nodes::search_nodes(&access.scope(c, false)?, &query.q))
        .await
        .map(Json)
}

async fn create(
    access: Access,
    State(db): State<Store>,
    Json(input): Json<Create>,
) -> Result<Json<Changes>> {
    db.edit(access, None, String::new(), move |c| {
        nodes::create(c, input)
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
struct Append {
    new_id: String,
}

async fn append(
    access: Access,
    State(db): State<Store>,
    Path(Target { id }): Path<Target>,
    Json(input): Json<Append>,
) -> Result<Json<Changes>> {
    if access.token.is_some() {
        return Err(Error::Forbidden);
    }
    let new_id = uuid::Uuid::parse_str(&input.new_id)
        .ok()
        .filter(|id| id.get_version_num() == 7 && id.to_string() == input.new_id)
        .ok_or(Error::Invalid("无效的新节点标识"))?;
    db.edit(access, None, String::new(), move |scope| {
        nodes::append(scope, &id, new_id)
    })
    .await
    .map(Json)
}

async fn update(
    access: Access,
    State(db): State<Store>,
    Path(Target { id }): Path<Target>,
    Json(input): Json<Patch>,
) -> Result<Json<Node>> {
    db.edit(access, Some(id.clone()), String::new(), move |c| {
        nodes::patch(c, &id, input)
    })
    .await
    .map(Json)
}

async fn remove(
    access: Access,
    State(db): State<Store>,
    Path(Target { id }): Path<Target>,
) -> Result<Json<Changes>> {
    db.edit(access, None, String::new(), move |c| nodes::delete(c, &id))
        .await
        .map(Json)
}

async fn split(
    access: Access,
    State(db): State<Store>,
    Path(Target { id }): Path<Target>,
    Json(input): Json<Split>,
) -> Result<Json<Changes>> {
    db.edit(access, None, String::new(), move |c| {
        nodes::split(c, &id, input)
    })
    .await
    .map(Json)
}

async fn merge(
    access: Access,
    State(db): State<Store>,
    Path(Target { id }): Path<Target>,
    Json(input): Json<Merge>,
) -> Result<Json<Changes>> {
    db.edit(access, None, String::new(), move |c| {
        nodes::merge(c, &id, input)
    })
    .await
    .map(Json)
}

async fn relocate(
    access: Access,
    State(db): State<Store>,
    Json(input): Json<Move>,
) -> Result<Json<Changes>> {
    db.edit(access, None, String::new(), move |c| {
        nodes::move_nodes(c, input)
    })
    .await
    .map(Json)
}

async fn indent(
    access: Access,
    State(db): State<Store>,
    Json(input): Json<Indent>,
) -> Result<Json<Changes>> {
    db.edit(access, None, String::new(), move |c| {
        nodes::indent(c, input)
    })
    .await
    .map(Json)
}

async fn import(
    access: Access,
    State(db): State<Store>,
    Json(input): Json<Import>,
) -> Result<Json<Changes>> {
    db.edit(access, None, String::new(), move |c| {
        nodes::import(c, input)
    })
    .await
    .map(Json)
}
