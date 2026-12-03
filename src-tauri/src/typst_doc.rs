use crate::files::write_atomically;
use crate::search::note_changes;
use crate::state::{locked, vault_of, within_vault, Vault};
use crate::tasks::{off_thread, wait_for_picker};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use tauri_plugin_dialog::DialogExt;
use typst::diag::{FileError, FileResult, SourceDiagnostic};
use typst::foundations::{Bytes, Datetime, Duration};
use typst::syntax::{DiagSpanKind, FileId, RootedPath, Source, VirtualPath, VirtualRoot};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use typst::text::FontInfo;
use typst::text::{Font, FontBook};
use typst::utils::LazyHash;
use typst::{Library, LibraryExt, World};
use typst_layout::PagedDocument;
use typst_pdf::PdfOptions;

#[cfg(not(any(target_os = "android", target_os = "ios")))]
struct SystemFaceEntry {
    path: PathBuf,
    face_index: u32,
}

struct DocFonts {
    library: LazyHash<Library>,
    book: LazyHash<FontBook>,
    embedded: Vec<Font>,
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    system_faces: Vec<SystemFaceEntry>,
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    loaded_system: Mutex<HashMap<usize, Option<Font>>>,
}

static DOC_FONTS: LazyLock<DocFonts> = LazyLock::new(|| {
    let embedded: Vec<Font> = typst_assets::fonts()
        .flat_map(|bytes| Font::iter(Bytes::new(bytes)))
        .collect();
    #[cfg_attr(any(target_os = "android", target_os = "ios"), allow(unused_mut))]
    let mut book = FontBook::from_fonts(&embedded);

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let system_faces = {
        let mut db = fontdb::Database::new();
        db.load_system_fonts();
        let mut entries = Vec::new();
        for face in db.faces() {
            if let fontdb::Source::File(ref path) = face.source {
                let mut registered_info: Option<FontInfo> = None;
                db.with_face_data(face.id, |data, idx| {
                    registered_info = FontInfo::new(data, idx);
                });
                if let Some(info) = registered_info {
                    book.push(info);
                    entries.push(SystemFaceEntry {
                        path: path.clone(),
                        face_index: face.index,
                    });
                }
            }
        }
        entries
    };

    DocFonts {
        library: LazyHash::new(Library::default()),
        book: LazyHash::new(book),
        embedded,
        #[cfg(not(any(target_os = "android", target_os = "ios")))]
        system_faces,
        #[cfg(not(any(target_os = "android", target_os = "ios")))]
        loaded_system: Mutex::new(HashMap::new()),
    }
});

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TypstPdfOutput {
    pub(crate) pdf: Vec<u8>,
    pub(crate) warnings: Vec<String>,
}

/// Vault-sandboxed Typst world for `.typ` documents.
///
/// Only `#image`, `#include`, `#import`, and `#read` targets residing inside the
/// active `Vault` boundary are accessible; external packages and paths outside
/// the vault are denied.
struct VaultTypstWorld {
    vault: Option<Arc<Vault>>,
    vault_root: Option<PathBuf>,
    main: FileId,
    source: Source,
    virtual_assets: HashMap<String, Bytes>,
    files: Mutex<HashMap<FileId, Bytes>>,
    sources: Mutex<HashMap<FileId, Source>>,
}

impl VaultTypstWorld {
    fn new(
        vault: Option<Arc<Vault>>,
        doc_path: Option<&Path>,
        text: String,
        assets: HashMap<String, Vec<u8>>,
    ) -> Self {
        let vault_root = vault.as_ref().and_then(|v| locked(&v.root).clone());
        let main_vpath = match (&vault_root, doc_path) {
            (Some(root), Some(path)) => {
                // Canonicalize document path when it exists on disk so virtualize
                // strips `root` cleanly on Windows and symlinks alike.
                let canonical = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
                VirtualPath::virtualize(root, &canonical)
                    .unwrap_or_else(|_| VirtualPath::new("main.typ").expect("valid virtual path"))
            }
            _ => VirtualPath::new("main.typ").expect("valid virtual path"),
        };

        let main = RootedPath::new(VirtualRoot::Project, main_vpath).intern();
        let source = Source::new(main, text);
        let virtual_assets = assets
            .into_iter()
            .map(|(k, v)| (k.trim_start_matches('/').replace('\\', "/"), Bytes::new(v)))
            .collect();

        Self {
            vault,
            vault_root,
            main,
            source,
            virtual_assets,
            files: Mutex::new(HashMap::new()),
            sources: Mutex::new(HashMap::new()),
        }
    }

    fn resolve_vault_file(&self, id: FileId) -> FileResult<PathBuf> {
        if *id.root() != VirtualRoot::Project {
            return Err(FileError::AccessDenied);
        }
        let (Some(vault), Some(root)) = (&self.vault, &self.vault_root) else {
            return Err(FileError::AccessDenied);
        };
        let realized = id
            .vpath()
            .realize(root)
            .map_err(|_| FileError::AccessDenied)?;
        within_vault(vault, &realized).map_err(|_| FileError::AccessDenied)
    }

    fn read_bytes(&self, id: FileId) -> FileResult<Bytes> {
        if id == self.main {
            return Ok(Bytes::from_string(self.source.text().to_string()));
        }
        if *id.root() == VirtualRoot::Project {
            let rel = id
                .vpath()
                .get_with_slash()
                .trim_start_matches('/')
                .replace('\\', "/");
            if let Some(asset) = self.virtual_assets.get(&rel) {
                return Ok(asset.clone());
            }
            if let Some(name) = Path::new(&rel).file_name().and_then(|s| s.to_str()) {
                if let Some(asset) = self.virtual_assets.get(name) {
                    return Ok(asset.clone());
                }
            }
        }
        if let Ok(cache) = self.files.lock() {
            if let Some(cached) = cache.get(&id) {
                return Ok(cached.clone());
            }
        }
        let resolved = self.resolve_vault_file(id)?;
        let raw = fs::read(&resolved).map_err(|err| FileError::from_io(err, &resolved))?;
        let bytes = Bytes::new(raw);
        if let Ok(mut cache) = self.files.lock() {
            cache.insert(id, bytes.clone());
        }
        Ok(bytes)
    }
}

impl World for VaultTypstWorld {
    fn library(&self) -> &LazyHash<Library> {
        &DOC_FONTS.library
    }

    fn book(&self) -> &LazyHash<FontBook> {
        &DOC_FONTS.book
    }

    fn main(&self) -> FileId {
        self.main
    }

    fn source(&self, id: FileId) -> FileResult<Source> {
        if id == self.main {
            return Ok(self.source.clone());
        }
        if let Ok(cache) = self.sources.lock() {
            if let Some(cached) = cache.get(&id) {
                return Ok(cached.clone());
            }
        }
        let resolved = self.resolve_vault_file(id)?;
        let text =
            fs::read_to_string(&resolved).map_err(|err| FileError::from_io(err, &resolved))?;
        let src = Source::new(id, text);
        if let Ok(mut cache) = self.sources.lock() {
            cache.insert(id, src.clone());
        }
        Ok(src)
    }

    fn file(&self, id: FileId) -> FileResult<Bytes> {
        self.read_bytes(id)
    }

    fn font(&self, index: usize) -> Option<Font> {
        if index < DOC_FONTS.embedded.len() {
            return DOC_FONTS.embedded.get(index).cloned();
        }
        #[cfg(not(any(target_os = "android", target_os = "ios")))]
        {
            let sys_idx = index - DOC_FONTS.embedded.len();
            if let Ok(cache) = DOC_FONTS.loaded_system.lock() {
                if let Some(cached) = cache.get(&sys_idx) {
                    return cached.clone();
                }
            }
            let entry = DOC_FONTS.system_faces.get(sys_idx)?;
            let loaded = fs::read(&entry.path)
                .ok()
                .and_then(|bytes| Font::new(Bytes::new(bytes), entry.face_index));
            if let Ok(mut cache) = DOC_FONTS.loaded_system.lock() {
                cache.insert(sys_idx, loaded.clone());
            }
            loaded
        }
        #[cfg(any(target_os = "android", target_os = "ios"))]
        {
            None
        }
    }

    fn today(&self, offset: Option<Duration>) -> Option<Datetime> {
        let now = time::OffsetDateTime::now_utc();
        let shifted = match offset {
            Some(dur) => now + time::Duration::seconds(dur.seconds().round() as i64),
            None => now,
        };
        Datetime::from_ymd(shifted.year(), shifted.month() as u8, shifted.day())
    }
}

fn format_diagnostic(world: &VaultTypstWorld, diag: &SourceDiagnostic) -> String {
    let location = match diag.span.get() {
        DiagSpanKind::Number { id, num, sub_range } => world
            .source(id)
            .ok()
            .and_then(|src| {
                let range = src.range(num, sub_range)?;
                let line = src.lines().byte_to_line(range.start)?;
                let col = src.lines().byte_to_column(range.start)?;
                Some(format!("line {}:{}: ", line + 1, col + 1))
            })
            .unwrap_or_default(),
        DiagSpanKind::Range { id, range } => world
            .source(id)
            .ok()
            .and_then(|src| {
                let line = src.lines().byte_to_line(range.start)?;
                let col = src.lines().byte_to_column(range.start)?;
                Some(format!("line {}:{}: ", line + 1, col + 1))
            })
            .unwrap_or_default(),
        DiagSpanKind::Detached => String::new(),
    };
    format!("{location}{}", diag.message)
}

pub(crate) fn compile_pdf_in_vault(
    vault: Option<Arc<Vault>>,
    doc_path: Option<&Path>,
    source: String,
) -> Result<TypstPdfOutput, String> {
    compile_pdf_with_assets(vault, doc_path, source, HashMap::new())
}

pub(crate) fn compile_pdf_with_assets(
    vault: Option<Arc<Vault>>,
    doc_path: Option<&Path>,
    source: String,
    virtual_assets: HashMap<String, Vec<u8>>,
) -> Result<TypstPdfOutput, String> {
    let world = VaultTypstWorld::new(vault, doc_path, source, virtual_assets);
    let warned = typst::compile::<PagedDocument>(&world);
    let warnings = warned
        .warnings
        .iter()
        .map(|w| format_diagnostic(&world, w))
        .collect::<Vec<_>>();

    let doc = warned.output.map_err(|errors| {
        errors
            .iter()
            .map(|e| format_diagnostic(&world, e))
            .collect::<Vec<_>>()
            .join("\n")
    })?;

    let pdf = typst_pdf::pdf(&doc, &PdfOptions::default()).map_err(|errors| {
        errors
            .iter()
            .map(|e| format_diagnostic(&world, e))
            .collect::<Vec<_>>()
            .join("\n")
    })?;

    Ok(TypstPdfOutput { pdf, warnings })
}

fn default_pdf_name(source_path: &str) -> String {
    let name = Path::new(source_path)
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let lower = name.to_ascii_lowercase();
    let stem = if lower.ends_with(".sheet.json") && name.len() > ".sheet.json".len() {
        name[..name.len() - ".sheet.json".len()].to_string()
    } else if !name.is_empty() {
        Path::new(&name)
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "document".to_string())
    } else {
        "document".to_string()
    };
    format!("{stem}.pdf")
}

async fn save_pdf_bytes(
    window: tauri::WebviewWindow,
    default_name: String,
    pdf_bytes: Vec<u8>,
) -> Result<Option<String>, String> {
    let picker_win = window.clone();
    wait_for_picker(|send| {
        window
            .dialog()
            .file()
            .add_filter("PDF Document", &["pdf"])
            .set_file_name(&default_name)
            .save_file(move |target| {
                let result = match target {
                    Some(file_path) => {
                        let out_str = file_path.to_string();
                        let out_path = PathBuf::from(&out_str);
                        match write_atomically(&out_path, &pdf_bytes) {
                            Ok(_) => {
                                let vault = vault_of(&picker_win);
                                if within_vault(&vault, &out_path).is_ok() {
                                    note_changes(&picker_win, &[&out_path]);
                                }
                                Ok(Some(out_str))
                            }
                            Err(err) => Err(format!("Failed to write PDF: {err}")),
                        }
                    }
                    None => Ok(None),
                };
                send(result);
            });
    })
    .await
}

#[tauri::command]
pub(crate) async fn compile_typst_pdf(
    window: tauri::WebviewWindow,
    path: String,
    source: String,
) -> Result<TypstPdfOutput, String> {
    off_thread(move || {
        let vault = vault_of(&window);
        let doc_path = (!path.trim().is_empty()).then(|| PathBuf::from(&path));
        compile_pdf_in_vault(Some(vault), doc_path.as_deref(), source)
    })
    .await
}

#[tauri::command]
pub(crate) async fn export_typst_pdf(
    window: tauri::WebviewWindow,
    source_path: String,
    source: String,
) -> Result<Option<String>, String> {
    let vault = vault_of(&window);
    let doc_path = (!source_path.trim().is_empty()).then(|| PathBuf::from(&source_path));
    let compiled =
        off_thread(move || compile_pdf_in_vault(Some(vault), doc_path.as_deref(), source)).await?;
    save_pdf_bytes(window, default_pdf_name(&source_path), compiled.pdf).await
}

#[tauri::command]
pub(crate) async fn export_generated_pdf(
    window: tauri::WebviewWindow,
    source_path: String,
    typst_source: String,
    virtual_assets: Option<HashMap<String, String>>,
) -> Result<Option<String>, String> {
    let vault = vault_of(&window);
    let doc_path = (!source_path.trim().is_empty()).then(|| PathBuf::from(&source_path));
    let assets_bytes: HashMap<String, Vec<u8>> = virtual_assets
        .unwrap_or_default()
        .into_iter()
        .map(|(k, v)| (k, v.into_bytes()))
        .collect();
    let compiled = off_thread(move || {
        compile_pdf_with_assets(Some(vault), doc_path.as_deref(), typst_source, assets_bytes)
    })
    .await?;
    save_pdf_bytes(window, default_pdf_name(&source_path), compiled.pdf).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compiles_basic_typst_document_to_pdf() {
        let out = compile_pdf_in_vault(None, None, "= Hello Kertas\n\n$ a^2 + b^2 = c^2 $".into())
            .expect("typst document should compile to PDF");
        assert!(out.pdf.starts_with(b"%PDF-"));
    }

    #[test]
    fn allows_vault_includes_and_blocks_outside_or_packages() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        fs::write(root.join("helper.typ"), "#let greeting = \"Hi from vault\"").unwrap();
        let main_path = root.join("main.typ");
        fs::write(&main_path, "").unwrap();

        let vault = Arc::new(Vault::default());
        *locked(&vault.root) = Some(root.clone());

        let ok = compile_pdf_in_vault(
            Some(vault.clone()),
            Some(&main_path),
            "#import \"helper.typ\": greeting\n= #greeting".into(),
        );
        assert!(ok.is_ok(), "in-vault import should succeed: {ok:?}");

        let escaped = compile_pdf_in_vault(
            Some(vault.clone()),
            Some(&main_path),
            "#read(\"../outside.txt\")".into(),
        );
        assert!(escaped.is_err());

        let pkg = compile_pdf_in_vault(
            Some(vault),
            Some(&main_path),
            "#import \"@preview/cetz:0.1.0\": canvas".into(),
        );
        assert!(pkg.is_err());
    }
}
