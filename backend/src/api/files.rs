use super::*;
use crate::{
    domain::attachment::{self, *},
    store::access::Workspace,
};
use axum::extract::Multipart;
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use rusqlite::{OptionalExtension, Row, params};
use serde::Serialize;
use std::{
    io::Write,
    path::{Path as FsPath, PathBuf},
};
use uuid::Uuid;

static THUMBNAILS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

pub fn routes() -> Router<Store> {
    Router::new()
        .route(
            "/nodes/{id}/attachments",
            get(list)
                .post(upload)
                .layer(DefaultBodyLimit::max(LIMIT + 65536)),
        )
        .route("/attachments/{id}", get(download).delete(remove_file))
        .route("/attachments/{id}/preview", get(preview))
        .route("/attachments/{id}/thumbnail", get(thumbnail))
}

#[derive(Serialize)]
struct File {
    id: String,
    node_id: String,
    original_name: String,
    mime_type: String,
    size_bytes: i64,
    sha256: String,
    #[serde(skip)]
    storage_name: String,
}

#[derive(Default, Deserialize)]
struct UploadOptions {
    #[serde(default)]
    child: bool,
}

#[derive(Serialize)]
struct Uploaded {
    #[serde(flatten)]
    file: File,
    #[serde(skip_serializing_if = "Option::is_none")]
    changes: Option<Changes>,
}
const SELECT: &str = "SELECT id,node_id,original_name,mime_type,size_bytes,sha256,storage_name
    FROM attachments WHERE owner_id=?1";
fn decode(r: &Row<'_>) -> rusqlite::Result<File> {
    Ok(File {
        id: r.get(0)?,
        node_id: r.get(1)?,
        original_name: r.get(2)?,
        mime_type: r.get(3)?,
        size_bytes: r.get(4)?,
        sha256: r.get(5)?,
        storage_name: r.get(6)?,
    })
}

fn lookup(db: &Workspace<'_>, id: &str) -> Result<File> {
    let file = db
        .query_row(
            &format!("{SELECT} AND id=?2 AND node_id IS NOT NULL"),
            params![db.owner, id],
            decode,
        )
        .optional()?
        .ok_or(Error::Missing)?;
    nodes::get(db, &file.node_id)?;
    Ok(file)
}

fn path(uploads: &FsPath, file: &File) -> Result<PathBuf> {
    let (base, ext) = file.storage_name.split_once('.').ok_or(Error::Missing)?;
    if base != file.id
        || Uuid::parse_str(base).is_err()
        || !matches!(
            ext,
            "png"
                | "jpg"
                | "gif"
                | "webp"
                | "pdf"
                | "doc"
                | "xls"
                | "ppt"
                | "docx"
                | "xlsx"
                | "pptx"
                | "bin"
        )
    {
        return Err(Error::Missing);
    }
    let path = uploads.join(&file.storage_name);
    if !path.symlink_metadata()?.is_file() {
        return Err(Error::Missing);
    }
    Ok(path)
}

async fn list(
    State(db): State<Store>,
    a: Access,
    Path(Target { id }): Path<Target>,
) -> Result<Json<Vec<File>>> {
    db.read(move |c| {
        let scope = a.scope(c, false)?;
        nodes::get(&scope, &id)?;
        Ok(c.prepare(&format!("{SELECT} AND node_id=?2 ORDER BY id"))?
            .query_map(params![scope.owner, id], decode)?
            .collect::<rusqlite::Result<_>>()?)
    })
    .await
    .map(Json)
}

async fn upload(
    State(db): State<Store>,
    a: Access,
    Path(Target { id }): Path<Target>,
    Query(options): Query<UploadOptions>,
    mut body: Multipart,
) -> Result<Json<Uploaded>> {
    let check = a.clone();
    let node = id.clone();
    db.read(move |c| nodes::get(&check.scope(c, true)?, &node))
        .await?;
    let field = body
        .next_field()
        .await
        .map_err(|_| Error::Invalid("无效的上传请求"))?
        .ok_or(Error::Invalid("缺少附件"))?;
    let name = field
        .file_name()
        .ok_or(Error::Invalid("缺少附件文件名"))?
        .to_owned();
    let bytes = field
        .bytes()
        .await
        .map_err(|_| Error::Invalid("附件不能超过 25 MiB"))?;
    if bytes.len() > LIMIT {
        return Err(Error::Invalid("附件不能超过 25 MiB"));
    }
    let dir = db.uploads.clone();
    let (mut file, tmp) = tokio::task::spawn_blocking(move || -> Result<_> {
        let detected = detect(&bytes).ok();
        let original_name = safe_name(&name, detected)?;
        let ext = detected.unwrap_or("bin");
        let mime_type = mime_guess::from_ext(detected.unwrap_or_default())
            .first_or_octet_stream()
            .to_string();
        let id_file = Uuid::now_v7().to_string();
        let file = File {
            storage_name: format!("{id_file}.{ext}"),
            id: id_file,
            node_id: id,
            original_name,
            mime_type,
            size_bytes: bytes.len() as i64,
            sha256: auth::digest(&bytes),
        };
        let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
        tmp.write_all(&bytes)?;
        tmp.as_file().sync_all()?;
        Ok((file, tmp))
    })
    .await
    .map_err(|_| Error::Unavailable)??;
    let uploads = db.uploads.clone();
    let changed_node = (!options.child).then(|| file.node_id.clone());
    db.edit(a, changed_node, String::new(), move |scope| {
        nodes::get(scope, &file.node_id)?;
        let mut changes = if options.child {
            let changes = nodes::create(scope, Create {
                position: Position { parent_id: Some(file.node_id.clone()), before_id: None },
                text: Text { content: file.original_name.clone(), ..Default::default() },
            })?;
            file.node_id = changes.focus.clone().ok_or(Error::Unavailable)?;
            Some(changes)
        } else {
            let existing = scope.query_row(
                &format!("{SELECT} AND node_id=?2 AND sha256=?3"),
                params![scope.owner, file.node_id, file.sha256],
                decode,
            ).optional()?;
            if let Some(file) = existing {
                return Ok(Uploaded { file, changes: None });
            }
            None
        };
        scope.execute("INSERT INTO attachments(id,owner_id,node_id,original_name,mime_type,size_bytes,sha256,storage_name,created_at)
            VALUES(?1,?2,?3,?4,?5,?6,?7,?8,unixepoch())",
            params![file.id,scope.owner,file.node_id,file.original_name,file.mime_type,file.size_bytes,file.sha256,file.storage_name])?;
        if let Some(changes) = &mut changes {
            let child = changes.nodes.last_mut().ok_or(Error::Unavailable)?;
            child.attachment_count = 1;
        }
        tmp.persist_noclobber(uploads.join(&file.storage_name)).map_err(|e| e.error)?;
        Ok(Uploaded { file, changes })
    }).await.map(Json)
}

async fn download(
    State(db): State<Store>,
    a: Access,
    Path(Target { id }): Path<Target>,
) -> Result<Response> {
    serve_file(db, a, id, false).await
}

async fn preview(
    State(db): State<Store>,
    a: Access,
    Path(Target { id }): Path<Target>,
) -> Result<Response> {
    serve_file(db, a, id, true).await
}

#[derive(Deserialize)]
struct ThumbnailOptions {
    #[serde(default)]
    large: bool,
}

async fn thumbnail(
    State(db): State<Store>,
    a: Access,
    Path(Target { id }): Path<Target>,
    Query(options): Query<ThumbnailOptions>,
    headers: HeaderMap,
) -> Result<Response> {
    let requested = id.clone();
    let file = db
        .read(move |c| lookup(&a.scope(c, false)?, &requested))
        .await?;
    if !image_mime(&file.mime_type) {
        return Err(Error::Missing);
    }
    let (max_side, table) = if options.large {
        (1200, "attachment_large_thumbnails")
    } else {
        (480, "attachment_thumbnails")
    };
    let etag = format!("\"thumb-{max_side}-v1-{}\"", file.id);
    let cache = [
        (header::CACHE_CONTROL, "private, no-cache"),
        (header::ETAG, etag.as_str()),
    ];
    if headers
        .get(header::IF_NONE_MATCH)
        .and_then(|value| value.to_str().ok())
        == Some(etag.as_str())
    {
        return Ok((StatusCode::NOT_MODIFIED, cache).into_response());
    }
    let (mime, data) = if let Some(cached) = cached_thumbnail(&db, &id, table).await? {
        cached
    } else {
        let _permit = THUMBNAILS.acquire().await.map_err(|_| Error::Unavailable)?;
        // Another request may have populated the cache while this one waited.
        if let Some(cached) = cached_thumbnail(&db, &id, table).await? {
            cached
        } else {
            let uploads = db.uploads.clone();
            let (mime, data) = tokio::task::spawn_blocking(move || {
                attachment::thumbnail(&path(&uploads, &file)?, &file.mime_type, max_side)
            })
            .await
            .map_err(|_| Error::Unavailable)??;
            db.write(move |c| {
                c.execute(
                    &format!(
                        "INSERT OR IGNORE INTO {table}(attachment_id,mime_type,data)
                     SELECT id,?2,?3 FROM attachments WHERE id=?1"
                    ),
                    params![id, mime, data],
                )?;
                Ok((mime.to_owned(), data))
            })
            .await?
        }
    };
    Ok((
        cache,
        [
            (header::CONTENT_TYPE, mime.as_str()),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (
                header::CONTENT_SECURITY_POLICY,
                "default-src 'none'; sandbox",
            ),
        ],
        data,
    )
        .into_response())
}

async fn cached_thumbnail(
    db: &Store,
    id: &str,
    table: &'static str,
) -> Result<Option<(String, Vec<u8>)>> {
    let id = id.to_owned();
    db.read(move |c| {
        Ok(c.query_row(
            &format!("SELECT mime_type,data FROM {table} WHERE attachment_id=?1"),
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?)
    })
    .await
}

async fn serve_file(db: Store, a: Access, id: String, inline: bool) -> Result<Response> {
    let uploads = db.uploads.clone();
    let file = db.read(move |c| lookup(&a.scope(c, false)?, &id)).await?;
    if inline && !image_mime(&file.mime_type) {
        return Err(Error::Missing);
    }
    let source = path(&uploads, &file)?;
    let data = tokio::task::spawn_blocking(move || std::fs::read(source))
        .await
        .map_err(|_| Error::Unavailable)??;
    let mode = if inline { "inline" } else { "attachment" };
    let disposition = format!(
        "{mode}; filename*=UTF-8''{}",
        utf8_percent_encode(&file.original_name, NON_ALPHANUMERIC)
    );
    Ok((
        [
            (header::CONTENT_TYPE, file.mime_type.as_str()),
            (header::CONTENT_DISPOSITION, disposition.as_str()),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (
                header::CONTENT_SECURITY_POLICY,
                "default-src 'none'; sandbox",
            ),
        ],
        data,
    )
        .into_response())
}

async fn remove_file(
    State(db): State<Store>,
    a: Access,
    Path(Target { id }): Path<Target>,
) -> Result<Json<()>> {
    let uploads = db.uploads.clone();
    let file_path = db
        .edit(a, None, String::new(), move |scope| {
            let c = scope.db;
            let file = lookup(scope, &id)?;
            let dest = path(&uploads, &file)?;
            c.execute(
                "DELETE FROM attachments WHERE id=?1 AND owner_id=?2",
                params![id, scope.owner],
            )?;
            Ok(dest)
        })
        .await?;
    std::fs::remove_file(file_path)?;
    Ok(Json(()))
}

// Files are immutable. Give each copy its own name so removing one link
// cannot remove the other's data. Fall back to a copy on non-linking volumes.
pub(super) fn duplicate(
    db: &Workspace<'_>,
    uploads: &FsPath,
    source: &str,
    target: &str,
    created: &mut Vec<PathBuf>,
) -> Result<()> {
    let files = db
        .prepare(&format!("{SELECT} AND node_id=?2"))?
        .query_map(params![db.owner, source], decode)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for file in files {
        let from = path(uploads, &file)?;
        let id = Uuid::now_v7().to_string();
        let name = file.storage_name.replacen(&file.id, &id, 1);
        let to = uploads.join(&name);
        if std::fs::hard_link(&from, &to).is_err() {
            let mut tmp = tempfile::NamedTempFile::new_in(uploads)?;
            std::io::copy(&mut std::fs::File::open(from)?, &mut tmp)?;
            tmp.persist_noclobber(&to).map_err(|e| e.error)?;
        }
        created.push(to);
        db.execute("INSERT INTO attachments(id,owner_id,node_id,original_name,mime_type,size_bytes,sha256,storage_name,created_at)
            VALUES(?1,?2,?3,?4,?5,?6,?7,?8,unixepoch())",
            params![id,db.owner,target,file.original_name,file.mime_type,file.size_bytes,file.sha256,name])?;
    }
    Ok(())
}
