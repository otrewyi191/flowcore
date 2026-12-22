use super::*;
use crate::store::trash;

// Deliberately outside the router mounted under /api/share/{token}.
pub fn routes() -> Router<Store> {
    Router::new()
        .route("/api/trash", get(list))
        .route("/api/trash/{id}/restore", post(restore))
}

async fn list(State(db): State<Store>, a: Access) -> Result<Json<Vec<trash::Entry>>> {
    db.read(move |c| trash::list(&a.scope(c, false)?))
        .await
        .map(Json)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Restore {
    #[serde(default)]
    top_level: bool,
}

async fn restore(
    State(db): State<Store>,
    a: Access,
    Path(Target { id }): Path<Target>,
    Json(input): Json<Restore>,
) -> Result<Json<Node>> {
    db.edit(a, None, String::new(), move |scope| {
        trash::restore(scope, &id, input.top_level)
    })
    .await
    .map(Json)
}
