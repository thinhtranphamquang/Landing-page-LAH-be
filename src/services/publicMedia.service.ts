import axios from "axios";
import type { Knex } from "knex";
import db from "../utils/db.util";
import { storeStorageConfig } from "../utils/storeFiles.util";
import { imageNamePattern, videoNamePattern } from "../utils/mediaNames.util";
import { R2Error, deleteObject, listObjects, putObject, r2Config } from "../utils/r2.util";

// Published media is mirrored into the public Cloudflare R2 bucket, served at PUBLIC_MEDIA_BASE_URL.
// An object is there if and only if it is referenced by Published CMS content (videos: upload Ready)
// or by a product, mirroring the private read policies. Draft media is never uploaded. Sources are read
// from private Supabase buckets with the service role; R2 writes use a bucket-scoped token (backend only).
export const PUBLIC_MEDIA_BUCKET = "lah-public-media";
const MAX_PUBLIC_BYTES = 15 * 1024 * 1024;
const CACHE_MS = 60000;
const PUBLIC_CACHE_CONTROL = "public, max-age=604800";
const allowedMime: Record<string, string> = { png: "image/png", jpg: "image/jpeg", webp: "image/webp", mp4: "video/mp4" };
const apiHosts = new Set(["api.leeanhhuy.com", "localhost", "127.0.0.1"]);

export type MediaRef = { name: string; source: "lah-cms" | "lah-cms-video"; path: string };
type Outcome = "added" | "removed" | "skipped" | "unchanged" | "failed" | "pending";

// Origin of the public media domain, or null unless PUBLIC_MEDIA_BASE_URL is a bare https origin
// (plain http only for loopback hosts, used by tests).
export function mediaBaseUrl(): string | null {
  const value = process.env.PUBLIC_MEDIA_BASE_URL;
  if (!value || value.includes("?") || value.includes("#")) return null;
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost";
  if (!(url.protocol === "https:" || (url.protocol === "http:" && loopback))) return null;
  if (url.username || url.password || url.pathname !== "/") return null;
  return url.origin;
}
function supabaseOrigin() {
  try { return new URL(process.env.SUPABASE_URL || "").origin; } catch { return null; }
}
function imageRef(name: string): MediaRef | null {
  return imageNamePattern.test(name) ? { name, source: "lah-cms", path: `/api/media/${name}` } : null;
}
function videoRef(name: string): MediaRef | null {
  return videoNamePattern.test(name) ? { name, source: "lah-cms-video", path: `/api/video-media/${name}` } : null;
}
function relativeRef(path: string): MediaRef | null {
  if (path.startsWith("/api/media/")) return imageRef(path.slice("/api/media/".length));
  if (path.startsWith("/api/video-media/")) return videoRef(path.slice("/api/video-media/".length));
  return null;
}

// Recognises our own media references; anything else (foreign URLs) returns null and is never synced.
export function mediaRef(path: unknown): MediaRef | null {
  if (typeof path !== "string") return null;
  if (path.startsWith("/")) return relativeRef(path);
  let url: URL;
  try { url = new URL(path); } catch { return null; }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || path !== url.origin + url.pathname) return null;
  if (url.origin === mediaBaseUrl() && /^\/[^/]+$/.test(url.pathname)) {
    const name = url.pathname.slice(1);
    return imageRef(name) || (name.endsWith(".mp4") ? videoRef(name) : null);
  }
  // Legacy: the Supabase public bucket used before R2 (old rows, carts saved in browsers).
  const publicPrefix = `/storage/v1/object/public/${PUBLIC_MEDIA_BUCKET}/`;
  if (url.origin === supabaseOrigin() && url.pathname.startsWith(publicPrefix)) {
    const name = url.pathname.slice(publicPrefix.length);
    return imageRef(name) || (name.endsWith(".mp4") ? videoRef(name) : null);
  }
  return apiHosts.has(url.hostname) ? relativeRef(url.pathname) : null;
}

export function normalizeMediaPath(value: unknown): unknown {
  return mediaRef(value)?.path ?? value;
}

export function publicMediaUrl(name: string): string {
  return `${mediaBaseUrl()}/${name}`;
}

// Public API responses: swap our /api media paths for CDN URLs once the object is synced.
// Never mutates `items`; a disabled service or any DB error returns them unchanged.
export async function withPublicMediaUrls<T extends Record<string, any>>(items: T[], fields: string[]): Promise<T[]> {
  try {
    const names = new Set<string>();
    for (const item of items) for (const field of fields) { const ref = mediaRef(item?.[field]); if (ref) names.add(ref.name); }
    if (!names.size || !await publicMediaEnabled()) return items;
    const synced = new Set((await db("public_media_objects").whereIn("name", [...names]).select("name")).map((row: { name: string }) => row.name));
    if (!synced.size) return items;
    return items.map(item => {
      let copy: T | null = null;
      for (const field of fields) {
        const ref = mediaRef(item?.[field]);
        if (ref && synced.has(ref.name)) { copy ??= { ...item }; (copy as Record<string, any>)[field] = publicMediaUrl(ref.name); }
      }
      return copy ?? item;
    });
  } catch (error) {
    // Fall back to /api paths; log only a code (never URLs or tokens).
    console.error("public-media url rewrite failed", { code: (error as { code?: unknown })?.code ?? "UNKNOWN" });
    return items;
  }
}

// Spec §5.3 rule, evaluated in SQL; same conditions as the private read routes/policies.
export async function wantedNames(names: string[], conn: Knex = db): Promise<Set<string>> {
  if (!names.length) return new Set();
  const { rows } = await conn.raw(`SELECT n FROM unnest(?::text[]) AS n WHERE
    EXISTS (SELECT 1 FROM cms_content c WHERE c.status = 'Published' AND c.data->>'imageUrl' = '/api/media/' || n)
    OR EXISTS (SELECT 1 FROM cms_content c JOIN cms_video_uploads u ON u.name = n AND u.status = 'Ready'
      WHERE c.kind = 'video' AND c.status = 'Published' AND c.data->>'teaserUrl' = '/api/video-media/' || n)
    OR EXISTS (SELECT 1 FROM product p WHERE p.image_url = '/api/media/' || n)`, [names]);
  return new Set(rows.map((row: { n: string }) => row.n));
}

let enabledCache: { value: boolean; until: number } | null = null;
export function resetPublicMediaCacheForTests() { enabledCache = null; }

export async function publicMediaEnabled(): Promise<boolean> {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY || !r2Config() || !mediaBaseUrl()) return false;
  if (enabledCache && enabledCache.until > Date.now()) return enabledCache.value;
  try {
    const { rows } = await db.raw("SELECT to_regclass('public_media_objects') IS NOT NULL AS ok");
    enabledCache = { value: rows[0]?.ok === true, until: Date.now() + CACHE_MS };
    return enabledCache.value;
  } catch { return false; }
}

function logFailure(error: unknown) {
  const code = error instanceof R2Error ? error.code : axios.isAxiosError(error) ? (error.response?.status ?? error.code ?? "HTTP") : ((error as { code?: unknown })?.code ?? "UNKNOWN");
  console.error("public-media sync failed", { code });
}

// Size and type from metadata, so oversized or mismatched media is skipped without being downloaded.
// Videos: the upload row (checked against Storage at `complete`). Images: Storage object info.
async function sourceInfo(ref: MediaRef): Promise<{ size: number; mime: string } | null> {
  if (ref.source === "lah-cms-video") {
    const row = await db("cms_video_uploads").where({ name: ref.name }).first("size_bytes", "mime_type");
    return row ? { size: Number(row.size_bytes), mime: String(row.mime_type) } : null;
  }
  const config = storeStorageConfig();
  const { data } = await axios.get(`${config.base}/object/info/${ref.source}/${ref.name}`, { headers: config.headers, timeout: 10000, maxRedirects: 0 });
  return { size: Number(data?.size), mime: String(data?.content_type || "").split(";")[0].trim().toLowerCase() };
}

async function upload(ref: MediaRef): Promise<Outcome> {
  const ext = ref.name.split(".").pop() || "";
  const mime = allowedMime[ext];
  if (!mime) return "skipped";
  const info = await sourceInfo(ref);
  if (!info || !(info.size > 0) || info.size > MAX_PUBLIC_BYTES || info.mime !== mime) return "skipped";
  const config = storeStorageConfig();
  let data: Buffer;
  let contentType: string;
  try {
    const response = await axios.get(`${config.base}/object/authenticated/${ref.source}/${ref.name}`, {
      headers: config.headers, responseType: "arraybuffer", timeout: 30000, maxRedirects: 0, maxContentLength: MAX_PUBLIC_BYTES,
    });
    data = Buffer.from(response.data);
    contentType = String(response.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
  } catch (error) {
    // Safety net if the stored object differs from its metadata.
    if (axios.isAxiosError(error) && /maxContentLength/.test(error.message)) return "skipped";
    throw error;
  }
  if (!data.length || data.length > MAX_PUBLIC_BYTES || contentType !== mime) return "skipped";
  const r2 = r2Config();
  if (!r2) throw new R2Error(0);
  await putObject(r2, ref.name, data, mime, PUBLIC_CACHE_CONTROL);
  await db("public_media_objects").insert({ name: ref.name, source_bucket: ref.source, size_bytes: data.length, synced_at: db.fn.now() })
    .onConflict("name").merge();
  // Re-check after the write: an unpublish whose sync ran mid-upload saw no row and left the object alone.
  if (!(await wantedNames([ref.name])).has(ref.name)) return remove(ref.name);
  return "added";
}

async function remove(name: string): Promise<Outcome> {
  const r2 = r2Config();
  if (!r2) throw new R2Error(0);
  await deleteObject(r2, name);
  await db("public_media_objects").where({ name }).del();
  return "removed";
}

// Each name is handled independently; one failure never blocks the others.
// `synced`: names treated as already public (on save: a table row; on reconcile: a row AND a listed object).
// `present`: names that may exist publicly and must be removed if unwanted (rows, plus bucket listing on reconcile).
// `deadline` (epoch ms): names not started before it are reported "pending" for the next run.
async function settle(refs: MediaRef[], synced: Set<string>, wanted: Set<string>, present = synced, deadline = Infinity): Promise<Outcome[]> {
  const outcomes: Outcome[] = [];
  for (const ref of refs) {
    if (Date.now() >= deadline) { outcomes.push("pending"); continue; }
    try {
      if (wanted.has(ref.name)) outcomes.push(synced.has(ref.name) ? "unchanged" : await upload(ref));
      else outcomes.push(present.has(ref.name) ? await remove(ref.name) : "unchanged");
    } catch (error) { logFailure(error); outcomes.push("failed"); }
  }
  return outcomes;
}

async function trackedNames(names?: string[]) {
  const query = db("public_media_objects").select("name", "source_bucket");
  if (names) query.whereIn("name", names);
  return (await query) as { name: string; source_bucket: MediaRef["source"] }[];
}

async function listPublicBucket(): Promise<string[]> {
  const r2 = r2Config();
  if (!r2) throw new R2Error(0);
  return listObjects(r2);
}

// Called after a save commits, with old and new media paths. Never throws.
export async function syncPublicMedia(paths: unknown[]): Promise<void> {
  try {
    if (!await publicMediaEnabled()) return;
    const refs = [...new Map(paths.map(mediaRef).filter((ref): ref is MediaRef => !!ref).map(ref => [ref.name, ref])).values()];
    if (!refs.length) return;
    const names = refs.map(ref => ref.name);
    const tracked = new Set((await trackedNames(names)).map(row => row.name));
    await settle(refs, tracked, await wantedNames(names));
  } catch (error) { logFailure(error); }
}

export type ReconcileResult = { added: number; removed: number; skipped: number; failed: number; pending: number; enabled: boolean };

// Full diff of the wanted set (from the DB) against the table and the bucket listing. `failed` counts names whose
// sync threw (logged by code); `pending` counts names left for the next run because `deadline` passed.
export async function reconcilePublicMedia({ deadline = Infinity }: { deadline?: number } = {}): Promise<ReconcileResult> {
  if (!await publicMediaEnabled()) return { added: 0, removed: 0, skipped: 0, failed: 0, pending: 0, enabled: false };
  const { rows } = await db.raw(`SELECT data->>'imageUrl' AS path FROM cms_content WHERE status = 'Published'
    UNION SELECT data->>'teaserUrl' FROM cms_content WHERE kind = 'video' AND status = 'Published'
    UNION SELECT image_url FROM product`);
  // Only exact stored /api paths count, matching the SQL rule in wantedNames.
  const candidates = new Map<string, MediaRef>();
  for (const { path } of rows as { path: string | null }[]) {
    const ref = mediaRef(path);
    if (ref && ref.path === path) candidates.set(ref.name, ref);
  }
  const wanted = await wantedNames([...candidates.keys()]);
  const tracked = new Set((await trackedNames()).map(row => row.name));
  const listed = new Set(await listPublicBucket());
  // A wanted name counts as synced only with a row AND a listed object: a row whose object vanished (bucket emptied
  // or object deleted by hand) is re-uploaded, and a listed object without a row gets its row back.
  const synced = new Set([...tracked].filter(name => listed.has(name)));
  // Rows plus listing also catch orphans (uploaded but row write failed) for removal.
  const present = new Set([...tracked, ...listed]);
  const stale = [...present].filter(name => !wanted.has(name));
  const refs: MediaRef[] = [...[...wanted].map(name => candidates.get(name)!),
    ...stale.map(name => ({ name, source: "lah-cms" as const, path: "" }))];
  const outcomes = await settle(refs, synced, wanted, present, deadline);
  const count = (outcome: Outcome) => outcomes.filter(value => value === outcome).length;
  return { added: count("added"), removed: count("removed"), skipped: count("skipped"), failed: count("failed"), pending: count("pending"), enabled: true };
}
