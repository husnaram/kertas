use crate::tasks::off_thread;
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use typst::diag::{FileError, FileResult};
use typst::foundations::{Bytes, Datetime, Duration};
use typst::layout::{Abs, Size};
use typst::syntax::{FileId, Source};
use typst::text::{Font, FontBook};
use typst::utils::LazyHash;
use typst::{Library, LibraryExt, World};
use typst_layout::PagedDocument;
use typst_svg::SvgOptions;

/// Base font size Typst typesets equations at. Replacing `pt` dimensions with
/// multiples of this lets rendered math scale directly with the editor's `em`.
const BASE_TEXT_PT: f64 = 11.0;

/// Sentinel ink color injected into Typst and rewritten to `currentColor` so a
/// cached SVG follows dark, light, and Zen themes without re-compiling.
const SENTINEL_HEX: &str = "#010203";

/// Upper bound on cached formula SVGs kept in memory.
const MAX_CACHE_ENTRIES: usize = 512;

struct MathAssets {
    library: LazyHash<Library>,
    book: LazyHash<FontBook>,
    fonts: Vec<Font>,
}

static ASSETS: LazyLock<MathAssets> = LazyLock::new(|| {
    let fonts: Vec<Font> = typst_assets::fonts()
        .flat_map(|bytes| Font::iter(Bytes::new(bytes)))
        .collect();
    let book = LazyHash::new(FontBook::from_fonts(&fonts));
    let library = LazyHash::new(Library::default());
    MathAssets {
        library,
        book,
        fonts,
    }
});

static CACHE: LazyLock<Mutex<HashMap<(String, bool), String>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Isolated Typst world containing only the single equation snippet and
/// embedded math fonts, blocking filesystem reads (`#read`, `#image`, `#include`).
struct MathWorld {
    source: Source,
    main: FileId,
}

impl MathWorld {
    fn new(document: String) -> Self {
        let source = Source::detached(document);
        let main = source.id();
        Self { source, main }
    }
}

impl World for MathWorld {
    fn library(&self) -> &LazyHash<Library> {
        &ASSETS.library
    }

    fn book(&self) -> &LazyHash<FontBook> {
        &ASSETS.book
    }

    fn main(&self) -> FileId {
        self.main
    }

    fn source(&self, id: FileId) -> FileResult<Source> {
        if id == self.main {
            Ok(self.source.clone())
        } else {
            Err(FileError::AccessDenied)
        }
    }

    fn file(&self, id: FileId) -> FileResult<Bytes> {
        if id == self.main {
            Ok(Bytes::from_string(self.source.text().to_string()))
        } else {
            Err(FileError::AccessDenied)
        }
    }

    fn font(&self, index: usize) -> Option<Font> {
        ASSETS.fonts.get(index).cloned()
    }

    fn today(&self, _offset: Option<Duration>) -> Option<Datetime> {
        None
    }
}

fn build_document(expr: &str, block: bool) -> Result<String, String> {
    let trimmed = expr.trim();
    if trimmed.is_empty() {
        return Err("Empty math expression".to_string());
    }
    let equation = if block {
        format!("$ {trimmed} $")
    } else {
        format!("${trimmed}$")
    };
    let margin = if block {
        "(y: 2pt, x: 1pt)"
    } else {
        "(y: 1pt, x: 0pt)"
    };
    Ok(format!(
        "#set page(width: auto, height: auto, margin: {margin}, fill: none)\n\
         #set text(size: {BASE_TEXT_PT}pt, fill: rgb(\"{SENTINEL_HEX}\"))\n\
         {equation}"
    ))
}

fn rewrite_svg(raw: &str, page_size: Size) -> String {
    let clamped = page_size.max(Size::splat(Abs::pt(1.0)));
    let w_em = clamped.x.to_pt() / BASE_TEXT_PT;
    let h_em = clamped.y.to_pt() / BASE_TEXT_PT;

    let mut out = if let (Some(width_start), Some(xmlns_start)) =
        (raw.find(" width=\""), raw.find("\" xmlns="))
    {
        format!(
            "{} width=\"{w_em:.4}em\" height=\"{h_em:.4}em\"{}",
            &raw[..width_start],
            &raw[xmlns_start + 1..]
        )
    } else {
        raw.to_string()
    };

    if out.contains(SENTINEL_HEX) {
        out = out.replace(SENTINEL_HEX, "currentColor");
    }
    out
}

pub(crate) fn render_svg(source: &str, block: bool) -> Result<String, String> {
    let key = (source.to_string(), block);
    if let Ok(cache) = CACHE.lock() {
        if let Some(cached) = cache.get(&key) {
            return Ok(cached.clone());
        }
    }

    let document = build_document(source, block)?;
    let world = MathWorld::new(document);
    let warned = typst::compile::<PagedDocument>(&world);
    let doc = warned.output.map_err(|errors| {
        errors
            .into_iter()
            .map(|diag| diag.message.to_string())
            .collect::<Vec<_>>()
            .join("; ")
    })?;

    let page = doc
        .pages()
        .first()
        .ok_or_else(|| "Typst produced no page".to_string())?;
    let raw = typst_svg::svg(page, &SvgOptions::default());
    let rendered = rewrite_svg(&raw, page.frame.size());

    if let Ok(mut cache) = CACHE.lock() {
        if cache.len() >= MAX_CACHE_ENTRIES {
            cache.clear();
        }
        cache.insert(key, rendered.clone());
    }

    Ok(rendered)
}

#[tauri::command]
pub(crate) async fn render_typst_math(source: String, block: bool) -> Result<String, String> {
    off_thread(move || render_svg(&source, block)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_inline_and_block_typst_math() {
        let inline = render_svg("a / b + x^2", false).expect("inline math should compile");
        assert!(inline.starts_with("<svg "));
        assert!(inline.contains("em\""));
        assert!(inline.contains("currentColor"));
        assert!(!inline.contains(SENTINEL_HEX));

        let block = render_svg("sum_(i=1)^n x_i = integral_0^oo e^(-t) dif t", true)
            .expect("block math should compile");
        assert!(block.starts_with("<svg "));
        assert!(block.contains("currentColor"));
    }

    #[test]
    fn rejects_empty_and_invalid_typst_math() {
        assert!(render_svg("   ", false).is_err());
        assert!(render_svg("frac()", false).is_err());
        assert!(render_svg("#unknown_sym", false).is_err());
    }

    #[test]
    fn blocks_filesystem_reads_from_math_expressions() {
        let res = render_svg("#read(\"/etc/passwd\")", false);
        assert!(res.is_err());
    }
}
