use super::{Error, Result};
use image::{
    DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits, codecs::jpeg::JpegEncoder,
};
use std::{
    fs::File,
    io::{BufReader, Cursor},
    path::Path,
};
pub const LIMIT: usize = 25 * 1024 * 1024;
const UNSUPPORTED: Error = Error::Invalid("无法识别附件类型");

pub fn image_mime(mime: &str) -> bool {
    matches!(
        mime,
        "image/png" | "image/jpeg" | "image/webp" | "image/gif"
    )
}

pub fn thumbnail(path: &Path, mime: &str, max_side: u32) -> Result<(&'static str, Vec<u8>)> {
    let invalid = || Error::Invalid("无法生成此图片的缩略图，可打开原图查看");
    let format = ImageFormat::from_mime_type(mime).ok_or_else(invalid)?;
    let mut reader = ImageReader::with_format(BufReader::new(File::open(path)?), format);
    let mut limits = Limits::default();
    let decode_budget = 96 * 1024 * 1024;
    limits.max_alloc = Some(decode_budget);
    limits.max_image_width = Some(16_384);
    limits.max_image_height = Some(16_384);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().map_err(|_| invalid())?;
    let (width, height) = decoder.dimensions();
    let pixels = u64::from(width) * u64::from(height);
    if pixels > 24_000_000
        || pixels * u64::from(decoder.color_type().bytes_per_pixel()) > decode_budget
    {
        return Err(invalid());
    }
    let orientation = decoder.orientation().map_err(|_| invalid())?;
    let mut image = DynamicImage::from_decoder(decoder).map_err(|_| invalid())?;
    if width > max_side || height > max_side {
        image = image.thumbnail(max_side, max_side);
    }
    image.apply_orientation(orientation);
    let mut bytes = Vec::new();
    let mime = if format == ImageFormat::Jpeg {
        JpegEncoder::new_with_quality(&mut bytes, 80)
            .encode_image(&image)
            .map_err(|_| invalid())?;
        "image/jpeg"
    } else {
        image
            .write_to(&mut Cursor::new(&mut bytes), ImageFormat::WebP)
            .map_err(|_| invalid())?;
        "image/webp"
    };
    Ok((mime, bytes))
}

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

pub fn safe_name(original: &str, ext: Option<&str>) -> Result<String> {
    let leaf = original.rsplit(['/', '\\']).next().unwrap_or_default();
    let stem = match ext {
        Some(_) => leaf.rsplit_once('.').map_or(leaf, |pair| pair.0),
        None => leaf,
    };
    let stem = stem.trim_matches(['.', ' ']);
    if stem.is_empty()
        || stem.len() > 200
        || stem.contains([':', '*', '?', '"', '<', '>', '|'])
        || stem
            .chars()
            .any(|c| c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
    {
        return Err(Error::Invalid("无效的文件名"));
    }
    Ok(match ext {
        Some(ext) => format!("{stem}.{ext}"),
        None => stem.to_owned(),
    })
}

#[test]
fn content_not_extension() {
    assert!(detect(b"<svg/>").is_err());
    assert!(detect(b"<html>not a png").is_err());
    assert!(detect(b"PK\x03\x04word/document.xml").is_err());
    assert_eq!(detect(b"%PDF-1.7").unwrap(), "pdf");
    assert_eq!(
        safe_name("../../folder\\report.html", Some("pdf")).unwrap(),
        "report.pdf"
    );
    assert_eq!(safe_name("folder/例子.msg", None).unwrap(), "例子.msg");
    assert!(safe_name("bad\r\nheader.pdf", None).is_err());
}
