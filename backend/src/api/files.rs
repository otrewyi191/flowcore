use super::*;
use crate::{domain::attachment::*, store::access::Workspace};
use axum::extract::Multipart;
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use rusqlite::{OptionalExtension, Row, params};
use serde::Serialize;
use std::{
    io::Write,
    path::{Path as FsPath, PathBuf},
};
use uuid::Uuid;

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
    mut body: Multipart,
) -> Result<Json<File>> {
    let check = a.clone();
    let node = id.clone();
    db.read(move |c| nodes::get(&check.scope(c, true)?, &node))
        .await?;
    let field = body
        .next_field()
        .await
        .map_err(|_| Error::Invalid("无效的上传请求"))?
        .ok_or(UNSUPPORTED)?;
    let name = field.file_name().ok_or(UNSUPPORTED)?.to_owned();
    let bytes = field
        .bytes()
        .await
        .map_err(|_| Error::Invalid("附件不能超过 25 MiB"))?;
    if bytes.len() > LIMIT {
        return Err(Error::Invalid("附件不能超过 25 MiB"));
    }
    let dir = db.uploads.clone();
    let (file, tmp) = tokio::task::spawn_blocking(move || -> Result<_> {
        let ext = detect(&bytes)?;
        let original_name = safe_name(&name, ext)?;
        let mime_type = mime_guess::from_ext(ext)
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
    db.edit(a, Some(file.node_id.clone()), String::new(), move|scope|{
        let c=scope.db;
        nodes::get(scope,&file.node_id)?;
        if let Some(existing)=c.query_row(&format!("{SELECT} AND node_id=?2 AND sha256=?3"),
            params![scope.owner,file.node_id,file.sha256],decode).optional()?{return Ok(existing);}
        c.execute("INSERT INTO attachments(id,owner_id,node_id,original_name,mime_type,size_bytes,sha256,storage_name,created_at)
            VALUES(?1,?2,?3,?4,?5,?6,?7,?8,unixepoch())",
            params![file.id,scope.owner,file.node_id,file.original_name,file.mime_type,file.size_bytes,file.sha256,file.storage_name])?;
        tmp.persist_noclobber(uploads.join(&file.storage_name)).map_err(|e|e.error)?;
        Ok(file)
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

async fn serve_file(db: Store, a: Access, id: String, inline: bool) -> Result<Response> {
    let uploads = db.uploads.clone();
    let (file, data) = db
        .read(move |c| {
            let file = lookup(&a.scope(c, false)?, &id)?;
            if inline
                && !matches!(
                    file.mime_type.as_str(),
                    "image/png" | "image/jpeg" | "image/webp" | "image/gif"
                )
            {
                return Err(Error::Missing);
            }
            let data = std::fs::read(path(&uploads, &file)?)?;
            Ok((file, data))
        })
        .await?;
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
