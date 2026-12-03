import { invoke, isTauri } from "@tauri-apps/api/core";

export interface PublishConfigView {
  configured: boolean;
  publicBaseUrl: string;
  s3Endpoint: string;
  s3Region: string;
  s3Bucket: string;
  s3PathStyle: boolean;
  s3AccessKeyId: string;
  hasS3SecretAccessKey: boolean;
  prefix: string;
}

export interface PublishConfigInput {
  publicBaseUrl: string;
  s3Endpoint: string;
  s3Region: string;
  s3Bucket: string;
  s3PathStyle: boolean;
  s3AccessKeyId: string;
  s3SecretAccessKey?: string;
  copySecretFromSync?: boolean;
  prefix: string;
}

export interface SyncS3PresetView {
  s3Endpoint: string;
  s3Region: string;
  s3Bucket: string;
  s3PathStyle: boolean;
  s3AccessKeyId: string;
  hasSecretKey: boolean;
}

export interface PublishedNoteEntry {
  path: string;
  relPath: string;
  noteKind: string;
  slug: string;
  remoteKey: string;
  assetKeys: string[];
  publicUrl: string;
  publishedAtMs: number;
}

export interface PublishAssetInput {
  vaultPath: string;
  remoteKey: string;
}

export interface PublishNoteInput {
  notePath: string;
  noteKind: "markdown" | "typst" | "spreadsheet";
  slug: string;
  htmlContent?: string;
  typstSource?: string;
  assets: PublishAssetInput[];
}

export function createDefaultPublishInput(): PublishConfigInput {
  return {
    publicBaseUrl: "",
    s3Endpoint: "",
    s3Region: "auto",
    s3Bucket: "",
    s3PathStyle: true,
    s3AccessKeyId: "",
    prefix: "public",
    copySecretFromSync: false,
  };
}

/** Computes a clean URL-safe default slug matching backend `sanitize_slug` rules. */
export function slugifyNoteName(raw: string): string {
  const withoutExt = raw
    .trim()
    .toLowerCase()
    .replace(/\.(?:sheet\.json|md|typ|csv|html|htm|pdf)$/i, "");
  const clean = withoutExt.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return clean || "note";
}

export function previewPublishUrl(
  config: Pick<PublishConfigView, "publicBaseUrl" | "prefix"> | null,
  slugInput: string,
  noteKind: "markdown" | "typst" | "spreadsheet"
): string {
  const base = (config?.publicBaseUrl || "https://your-public-bucket.example.com").replace(/\/+$/, "");
  const prefix = (config?.prefix ?? "")
    .trim()
    .replace(/\\/g, "/")
    .split("/")
    .filter((s) => s && s !== "." && s !== "..")
    .join("/");
  const slug = slugifyNoteName(slugInput);
  const ext = noteKind === "typst" ? "pdf" : "html";
  return prefix ? `${base}/${prefix}/${slug}.${ext}` : `${base}/${slug}.${ext}`;
}

export async function getPublishConfig(): Promise<PublishConfigView | null> {
  if (!isTauri()) return null;
  return invoke<PublishConfigView | null>("publish_get_config");
}

export async function savePublishConfig(config: PublishConfigInput): Promise<PublishConfigView> {
  return invoke<PublishConfigView>("publish_save_config", { config });
}

export async function copyPublishConfigFromSync(): Promise<SyncS3PresetView> {
  return invoke<SyncS3PresetView>("publish_copy_from_sync");
}

export async function testPublishConnection(config: PublishConfigInput): Promise<string> {
  return invoke<string>("publish_test_connection", { config });
}

export async function listPublishedNotes(): Promise<PublishedNoteEntry[]> {
  if (!isTauri()) return [];
  return invoke<PublishedNoteEntry[]>("publish_list_notes");
}

export async function publishNote(input: PublishNoteInput): Promise<PublishedNoteEntry> {
  return invoke<PublishedNoteEntry>("publish_note", { input });
}

export async function unpublishNote(notePath: string): Promise<void> {
  return invoke<void>("publish_unpublish_note", { notePath });
}
