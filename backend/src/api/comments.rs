use super::*;
use crate::store::comments;
use axum::extract::Query;

pub fn routes() -> Router<Store> {
    Router::new().route("/nodes/{id}/comments", get(list).post(add))
}

#[derive(Deserialize)]
struct Page {
    before: Option<String>,
}
#[derive(Deserialize)]
struct Message {
    body: String,
}

async fn list(
    a: Access,
    State(db): State<Store>,
    Path(Target { id }): Path<Target>,
    Query(page): Query<Page>,
) -> Result<Json<Vec<comments::Comment>>> {
    db.read(move |c| comments::list(&a.scope(c, false)?, &id, page.before.as_deref()))
        .await
        .map(Json)
}
async fn add(
    a: Access,
    State(db): State<Store>,
    Path(Target { id }): Path<Target>,
    Json(message): Json<Message>,
) -> Result<Json<String>> {
    db.edit(a, None, String::new(), move |c| {
        comments::post(c, &id, &message.body)
    })
    .await
    .map(Json)
}
