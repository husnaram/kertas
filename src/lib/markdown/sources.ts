import { Facet } from "@codemirror/state";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";

/**
 * Directory of the note being edited, used to resolve relative image paths.
 * A facet rather than a module-level variable so each editor reconfiguration
 * carries its own value and nothing has to be reset when tabs change.
 */
export const noteDirectory = Facet.define<string, string>({
  combine: (values) => (values.length ? values[values.length - 1] : ""),
});

/** Splits a path on either separator, so Windows and POSIX paths both work. */
function splitPath(path: string) {
  return path.split(/[\\/]+/);
}

/** The separator the host is already using, inferred from the path itself. */
function separatorFor(path: string) {
  return path.includes("\\") && !path.includes("/") ? "\\" : "/";
}

/**
 * Joins a relative markdown link onto the note's directory, folding away `.`
 * and `..` segments. Done by hand rather than with `path` so the same code runs
 * in the browser during `bun run dev` as in the packaged app.
 */
export function resolveRelativePath(directory: string, relative: string) {
  const separator = separatorFor(directory);
  const segments = splitPath(directory);

  for (const segment of splitPath(relative)) {
    if (!segment || segment === ".") continue;
    if (segment === "..") segments.pop();
    else segments.push(segment);
  }

  return segments.join(separator);
}

/**
 * The scheme a note's own images and video are served over, matching
 * `MEDIA_PROTOCOL` in `src-tauri/src/lib.rs`.
 *
 * Not Tauri's asset protocol, which is scoped by a list of directories that
 * only grows: every vault opened since launch stays on it, and nothing can be
 * taken off it. This one is handled by the app, which answers each request by
 * asking whether the file is inside the folder that is open right now.
 */
const MEDIA_PROTOCOL = "nuza-media";

/** The address a file in the vault is served at, for an `<img>` or a `<video>`. */
export function mediaSource(path: string) {
  return convertFileSrc(path, MEDIA_PROTOCOL);
}

/** URL schemes we are willing to hand to the OS or to an `<img>` element. */
const WEB_URL = /^https?:\/\//i;
const DATA_IMAGE = /^data:image\/[a-z0-9.+-]+;/i;
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/**
 * The `href` to open for a link, or null if we should leave it alone. Anything
 * with a scheme we do not recognise - `javascript:` above all - is dropped
 * rather than passed on, since note content is just text from disk.
 */
export function safeExternalHref(url: string) {
  const trimmed = url.trim();
  if (WEB_URL.test(trimmed)) return trimmed;
  if (/^mailto:/i.test(trimmed)) return trimmed;
  if (/^www\./i.test(trimmed)) return `https://${trimmed}`;
  return null;
}

const EMAIL = /^[\w.+-]+@[\w-]+(\.[\w-]+)+$/;

/**
 * Like `safeExternalHref`, for a link written as it is in prose: a bare
 * `www.site.top` or `https://...`, or an email address, which opens the mail
 * app. An address that already says `mailto:` is left as it is.
 */
export function autolinkHref(text: string) {
  const trimmed = text.trim();
  return safeExternalHref(trimmed) ?? (EMAIL.test(trimmed) ? `mailto:${trimmed}` : null);
}

const IMAGE_EXTENSION = /\.(png|jpe?g|jfif|gif|webp|avif|bmp|svg|ico)$/i;

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  jfif: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  ico: "image/x-icon",
};

const blobImageCache = new Map<string, Promise<string | null>>();

/**
 * Resolves a local markdown image target to an absolute filesystem path,
 * or returns null for web URLs, data URIs, or invalid targets.
 */
export function resolveLocalImagePath(url: string, directory: string): string | null {
  const trimmed = url.trim().replace(/^<|>$/g, "");
  if (!trimmed || WEB_URL.test(trimmed) || DATA_IMAGE.test(trimmed) || HAS_SCHEME.test(trimmed)) {
    return null;
  }
  if (!directory) return null;

  let decoded = trimmed;
  try {
    decoded = decodeURI(trimmed);
  } catch {
    // Keep verbatim when '%' is literal.
  }
  return resolveRelativePath(directory, decoded);
}

/**
 * Loads a vault image over Tauri IPC (`read_file_bytes`) into a cached `blob:`
 * URL so images render reliably even if the custom URI scheme fails.
 */
export function vaultImageBlobUrl(filePath: string): Promise<string | null> {
  let pending = blobImageCache.get(filePath);
  if (!pending) {
    pending = invoke<ArrayBuffer>("read_file_bytes", { path: filePath })
      .then((buffer) => {
        const dot = filePath.lastIndexOf(".");
        const ext = dot >= 0 ? filePath.slice(dot + 1).toLowerCase() : "";
        const type = IMAGE_MIME_BY_EXT[ext] ?? "";
        return URL.createObjectURL(new Blob([buffer], type ? { type } : undefined));
      })
      .catch(() => {
        blobImageCache.delete(filePath);
        return null;
      });
    blobImageCache.set(filePath, pending);
  }
  return pending;
}

/**
 * Whether a link's target is an image in the vault - a path, not a web
 * address - which is what earns it a thumbnail beside the link's text. Any
 * `?query` or `#fragment` on the end is not part of the file's name.
 */
export function isLocalImageTarget(url: string) {
  const trimmed = url.trim();
  const path = trimmed.split(/[?#]/)[0];
  return !!path && !HAS_SCHEME.test(trimmed) && IMAGE_EXTENSION.test(path);
}

/**
 * The `src` to render for an image: web and data URLs pass through, a path
 * relative to the note is handed to Tauri's asset protocol, and anything with
 * another scheme is refused.
 */
export function resolveImageSource(url: string, directory: string) {
  const trimmed = url.trim().replace(/^<|>$/g, "");
  if (!trimmed) return null;
  if (WEB_URL.test(trimmed) || DATA_IMAGE.test(trimmed)) return trimmed;
  if (HAS_SCHEME.test(trimmed)) return null;
  const resolved = resolveLocalImagePath(trimmed, directory);
  if (!resolved) return null;

  return convertFileSrc(resolved, MEDIA_PROTOCOL);
}

/** The directory part of a file path, for either separator style. */
export function directoryOf(path: string) {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index < 0 ? "" : path.slice(0, index);
}
