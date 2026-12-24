use axum::{
    http::{StatusCode, Uri, header},
    response::{IntoResponse, Response},
};
use rust_embed::RustEmbed;

#[derive(RustEmbed)]
#[folder = "../frontend/dist/"]
struct Assets;

pub async fn serve(uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    if path.starts_with("api/") || path == "api" {
        return StatusCode::NOT_FOUND.into_response();
    }
    let (file, name) = if let Some(file) = Assets::get(path) {
        (file, path)
    } else if path.starts_with("assets/") {
        return StatusCode::NOT_FOUND.into_response();
    } else if let Some(index) = Assets::get("index.html") {
        (index, "index.html")
    } else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            "请先在 frontend 执行 pnpm build 并重新编译后端",
        )
            .into_response();
    };
    let mime = mime_guess::from_path(name).first_or_octet_stream();
    let policy = concat!(
        "default-src 'self'; style-src 'self' 'unsafe-inline'; ",
        "img-src 'self' data: https://i.ytimg.com/vi/; ",
        "frame-src https://www.youtube-nocookie.com/embed/; object-src 'none'; base-uri 'none'"
    );
    let headers = [
        (header::CONTENT_TYPE, mime.as_ref()),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::CONTENT_SECURITY_POLICY, policy),
    ];
    let mut response = (headers, file.data).into_response();
    if name.starts_with("assets/") {
        response.headers_mut().insert(
            header::CACHE_CONTROL,
            axum::http::HeaderValue::from_static("public, max-age=31536000, immutable"),
        );
    }
    response
}
