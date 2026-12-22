use super::{Error, Result};
use std::io::Cursor;
pub const LIMIT: usize = 25 * 1024 * 1024;
pub const UNSUPPORTED: Error =
    Error::Invalid("仅支持 PNG、JPEG、WebP、GIF、PDF 或 Word、Excel、PowerPoint 文档");

fn office(data: &[u8]) -> Result<&'static str> {
    // Inspect only the central directory. Never unpack a user-supplied archive.
    let zip = zip::ZipArchive::new(Cursor::new(data)).map_err(|_| UNSUPPORTED)?;
    if zip.index_for_name("[Content_Types].xml").is_none()
        || zip
            .file_names()
            .any(|v| v.to_ascii_lowercase().ends_with("vbaproject.bin"))
    {
        return Err(UNSUPPORTED);
    }
    for (entry, ext) in [
        ("word/document.xml", "docx"),
        ("xl/workbook.xml", "xlsx"),
        ("ppt/presentation.xml", "pptx"),
    ] {
        if zip.index_for_name(entry).is_some() {
            return Ok(ext);
        }
    }
    Err(UNSUPPORTED)
}

pub fn detect(data: &[u8]) -> Result<&'static str> {
    if data.starts_with(b"\x89PNG\r\n\x1a\n") {
        Ok("png")
    } else if data.starts_with(b"\xff\xd8\xff") {
        Ok("jpg")
    } else if data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a") {
        Ok("gif")
    } else if data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP") {
        Ok("webp")
    } else if data.starts_with(b"%PDF-") {
        Ok("pdf")
    } else if data.starts_with(b"PK\x03\x04") {
        office(data)
    } else if data.starts_with(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1") {
        infer::get(data)
            .map(|v| v.extension())
            .filter(|v| matches!(*v, "doc" | "xls" | "ppt"))
            .ok_or(UNSUPPORTED)
    } else {
        Err(UNSUPPORTED)
    }
}

pub fn safe_name(original: &str, ext: &str) -> Result<String> {
    let leaf = original.rsplit(['/', '\\']).next().unwrap_or_default();
    let stem = leaf
        .rsplit_once('.')
        .map_or(leaf, |pair| pair.0)
        .trim_matches(['.', ' ']);
    if stem.is_empty()
        || stem.len() > 200
        || stem.contains([':', '*', '?', '"', '<', '>', '|'])
        || stem
            .chars()
            .any(|c| c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
    {
        return Err(Error::Invalid("无效的文件名"));
    }
    Ok(format!("{stem}.{ext}"))
}

#[test]
fn content_not_extension() {
    assert!(detect(b"<svg/>").is_err());
    assert!(detect(b"<html>not a png").is_err());
    assert!(detect(b"PK\x03\x04word/document.xml").is_err());
    assert_eq!(detect(b"%PDF-1.7").unwrap(), "pdf");
    assert_eq!(
        safe_name("../../folder\\report.html", "pdf").unwrap(),
        "report.pdf"
    );
    assert!(safe_name("bad\r\nheader.pdf", "pdf").is_err());
}
