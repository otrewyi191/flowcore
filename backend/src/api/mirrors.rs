use super::*;
use crate::store::actions;
use crate::store::{links, mirrors};

pub fn routes() -> Router<Store> {
    Router::new()
        .route("/mirrors", get(list).post(create))
        .route("/mirrors/{id}", axum::routing::patch(update).delete(remove))
        .route("/mirrors/{id}/detach", axum::routing::post(detach))
        .route("/nodes/{id}/duplicate", axum::routing::post(duplicate))
        .route("/links", post(link))
        .route("/links/{id}", axum::routing::delete(unlink))
        .route("/actions", post(batch))
        .route("/bookmarks", post(bookmark))
        .route("/snapshot", get(snapshot).layer(CompressionLayer::new()))
}

#[derive(serde::Serialize)]
pub(super) struct Snapshot {
    nodes: Vec<Node>,
    mirrors: Vec<Mirror>,
    links: Vec<links::Link>,
    bookmarks: Vec<actions::Bookmark>,
}
pub(super) fn read_snapshot(scope: &crate::store::access::Workspace<'_>) -> Result<Snapshot> {
    Ok(Snapshot {
        nodes: nodes::tree(scope, None)?,
        mirrors: mirrors::list(scope)?,
        links: links::list(scope)?,
        bookmarks: actions::list(scope)?,
    })
}
async fn snapshot(a: Access, State(db): State<Store>) -> Result<Json<Snapshot>> {
    db.read(move |c| read_snapshot(&a.scope(c, false)?))
        .await
        .map(Json)
}
async fn list(a: Access, State(db): State<Store>) -> Result<Json<Vec<Mirror>>> {
    db.read(move |c| mirrors::list(&a.scope(c, false)?))
        .await
        .map(Json)
}
#[derive(serde::Deserialize)]
struct CreateMirror {
    #[serde(flatten)]
    input: NewMirror,
    replace_id: Option<String>,
}
async fn create(
    a: Access,
    State(db): State<Store>,
    Json(input): Json<CreateMirror>,
) -> Result<Json<Mirror>> {
    db.edit(a, None, String::new(), move |c| {
        mirrors::create(c, input.input, input.replace_id.as_deref())
    })
    .await
    .map(Json)
}
async fn update(
    a: Access,
    State(db): State<Store>,
    Path(Target { id }): Path<Target>,
    Json(input): Json<NewMirror>,
) -> Result<Json<Mirror>> {
    db.edit(a, None, String::new(), move |c| {
        mirrors::put(c, Some(&id), input)
    })
    .await
    .map(Json)
}
async fn remove(
    a: Access,
    State(db): State<Store>,
    Path(Target { id }): Path<Target>,
) -> Result<Json<()>> {
    db.edit(a, None, String::new(), move |c| mirrors::remove(c, &id))
        .await
        .map(Json)
}

async fn detach(
    a: Access,
    State(db): State<Store>,
    Path(Target { id }): Path<Target>,
) -> Result<Json<Node>> {
    copy(a, db, id, true).await
}
async fn duplicate(
    a: Access,
    State(db): State<Store>,
    Path(Target { id }): Path<Target>,
) -> Result<Json<Node>> {
    copy(a, db, id, false).await
}
async fn copy(a: Access, db: Store, id: String, detach: bool) -> Result<Json<Node>> {
    let uploads = db.uploads.clone();
    db.edit(a, None, String::new(), move |c| {
        let location = detach.then(|| mirrors::get(c, &id)).transpose()?;
        let source = location.as_ref().map_or(&id, |m| &m.target_node_id);
        let mut created = Vec::new();
        let result = mirrors::duplicate(c, source, location.as_ref(), |from, to| {
            super::files::duplicate(c, &uploads, from, to, &mut created)
        });
        if result.is_err() {
            for path in created {
                let _ = std::fs::remove_file(path);
            }
        }
        result
    })
    .await
    .map(Json)
}

async fn link(
    a: Access,
    State(db): State<Store>,
    Json(input): Json<links::NewLink>,
) -> Result<Json<()>> {
    db.edit(a, None, String::new(), move |c| links::add(c, input))
        .await
        .map(Json)
}
async fn unlink(
    a: Access,
    State(db): State<Store>,
    Path(Target { id }): Path<Target>,
) -> Result<Json<()>> {
    db.edit(a, None, String::new(), move |c| links::remove(c, &id))
        .await
        .map(Json)
}

async fn bookmark(
    a: Access,
    State(db): State<Store>,
    Json(b): Json<actions::Bookmark>,
) -> Result<Json<()>> {
    db.edit(a, None, String::new(), move |c| actions::bookmark(c, b))
        .await
        .map(Json)
}
async fn batch(
    a: Access,
    State(db): State<Store>,
    Json(ops): Json<Vec<actions::Action>>,
) -> Result<Json<Vec<actions::Action>>> {
    let uploads = db.uploads.clone();
    db.edit(a, None, String::new(), move |c| {
        let mut created = vec![];
        let result = actions::apply(c, ops, |from, to| {
            super::files::duplicate(c, &uploads, from, to, &mut created)
        });
        if result.is_err() {
            for path in created {
                let _ = std::fs::remove_file(path);
            }
        }
        result
    })
    .await
    .map(Json)
}
