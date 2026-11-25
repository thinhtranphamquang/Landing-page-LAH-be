import { Router } from "express";
import axios from "axios";
import { randomUUID } from "node:crypto";
import { requireAdmin } from "../middlewares/authGuard.mdw";
import db from "../utils/db.util";
import { MediaCache } from "../utils/mediaCache.util";
import { isFastStartMp4 } from "../utils/mp4.util";

export const VIDEO_BUCKET = "lah-cms-video";
export const MAX_VIDEO_BYTES = 15 * 1024 * 1024;
export const MIN_TEASER_SECONDS = 10;
export const MAX_TEASER_SECONDS = 20.5;
export const FASTSTART_PROBE_BYTES = 262144;
export const videoNamePattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.(mp4|webm)$/;
const mimeExtensions: Record<string, string> = { "video/mp4": "mp4", "video/webm": "webm" };
// Reuse a 60-second capability for at most 30 seconds, measured from BEFORE
// signing. Keeps Storage CDN keys stable without extending capability lifetime.
const publicReads = new MediaCache<string>(128, 256 * 1024, 30000);
function storage(token?: string) {
  const url = process.env.SUPABASE_URL?.replace(/\/$/, "");
  const key = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error("Storage unavailable");
  return { base: `${url}/storage/v1`, headers: { apikey: key, ...(token ? { Authorization: token } : {}) } };
}
function storageUrl(base: string, path: string) {
  if (!path?.startsWith("/object/")) throw new Error("Invalid storage response");
  return base + path;
}
export function videoSignature(data: Buffer, mime: string) {
  if (mime === "video/mp4") return data.length >= 12 && data.toString("ascii", 4, 8) === "ftyp";
  return mime === "video/webm" && data.length >= 4 && data.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
}
async function signedRead(name: string, seconds: number, token?: string) {
  const config = storage(token);
  const { data } = await axios.post(`${config.base}/object/sign/${VIDEO_BUCKET}/${name}`, { expiresIn: seconds },
    { headers: config.headers, timeout: 10000, maxRedirects: 0 });
  return storageUrl(config.base, data.signedURL);
}
export const adminVideoMediaRouter = Router();
adminVideoMediaRouter.use(requireAdmin);
adminVideoMediaRouter.use((_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); });
adminVideoMediaRouter.post("/uploads", async (req, res) => {
  const { size, contentType, duration } = req.body || {};
  if (!req.body || Object.keys(req.body).some(k => !["size", "contentType", "duration"].includes(k)) ||
    !Number.isSafeInteger(size) || size <= 0 || size > MAX_VIDEO_BYTES || contentType !== "video/mp4" ||
    typeof duration !== "number" || !Number.isFinite(duration) || duration < MIN_TEASER_SECONDS || duration > MAX_TEASER_SECONDS) {
    res.status(400).json({ message: "Choose an MP4 teaser up to 15 MB, between 10 and 20 seconds." }); return;
  }
  try {
    const name = `${randomUUID()}.${mimeExtensions[contentType]}`;
    const config = storage(req.headers.authorization);
    const { data } = await axios.post(`${config.base}/object/upload/sign/${VIDEO_BUCKET}/${name}`, {},
      { headers: config.headers, timeout: 10000, maxRedirects: 0 });
    const token = new URL(storageUrl(config.base, data.url)).searchParams.get("token");
    if (!token) throw new Error("Upload not available");
    await db("cms_video_uploads").insert({ name, size_bytes: size, mime_type: contentType, duration_seconds: duration, created_by: res.locals.adminUser.id });
    // Signed upload capabilities use the TUS /sign route, not bearer-token auth.
    const endpoint = new URL(`${config.base}/upload/resumable/sign`);
    if (/^[a-z0-9]+\.supabase\.co$/.test(endpoint.hostname)) endpoint.hostname = endpoint.hostname.replace(".supabase.co", ".storage.supabase.co");
    res.status(201).json({ name, token, endpoint: endpoint.href, bucket: VIDEO_BUCKET, contentType, expiresIn: 7200 });
  } catch { res.status(503).json({ message: "Video upload unavailable. Check the private video bucket and migrations." }); }
});
adminVideoMediaRouter.post("/uploads/:name/complete", async (req, res) => {
  const name = req.params.name;
  if (!videoNamePattern.test(name)) { res.status(400).end(); return; }
  try {
    const upload = await db("cms_video_uploads").where({ name, created_by: res.locals.adminUser.id }).first();
    if (!upload) { res.status(404).json({ message: "Upload not found" }); return; }
    if (upload.status !== "Ready") {
      const config = storage(req.headers.authorization);
      const { data: info } = await axios.get(`${config.base}/object/info/${VIDEO_BUCKET}/${name}`, { headers: config.headers, timeout: 10000, maxRedirects: 0 });
      // The info API's `metadata` is user metadata; use its authoritative fields.
      if (Number(info?.size) !== Number(upload.size_bytes) || info?.content_type !== upload.mime_type) {
        res.status(422).json({ message: "Uploaded file does not match its declared size or type." }); return;
      }
      const { data } = await axios.get(`${config.base}/object/authenticated/${VIDEO_BUCKET}/${name}`, {
        headers: { ...config.headers, Range: `bytes=0-${FASTSTART_PROBE_BYTES - 1}` }, responseType: "arraybuffer", maxContentLength: FASTSTART_PROBE_BYTES, timeout: 10000, maxRedirects: 0,
      });
      const head = Buffer.from(data);
      if (!videoSignature(head, upload.mime_type)) { res.status(422).json({ message: "Invalid video file." }); return; }
      if (upload.mime_type === "video/mp4" && !isFastStartMp4(head)) { res.status(422).json({ message: "Video is not web-optimized" }); return; }
      await db("cms_video_uploads").where({ name }).update({ status: "Ready" });
    }
    res.json({ teaserUrl: `/api/video-media/${name}`, duration: Number(upload.duration_seconds) });
  } catch { res.status(503).json({ message: "Could not verify the uploaded video. Retry before saving." }); }
});
adminVideoMediaRouter.get("/:name", async (req, res) => {
  if (!videoNamePattern.test(req.params.name)) { res.status(404).end(); return; }
  try {
    const row = await db("cms_video_uploads").where({ name: req.params.name, status: "Ready" }).first();
    if (!row) { res.status(404).end(); return; }
    res.json({ url: await signedRead(req.params.name, 900, req.headers.authorization), duration: Number(row.duration_seconds), expiresIn: 900 });
  } catch { res.status(503).json({ message: "Video preview unavailable" }); }
});
export const publicVideoMediaRouter = Router();
publicVideoMediaRouter.get("/:name", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (!videoNamePattern.test(req.params.name)) { res.status(404).end(); return; }
  try {
    const url = `/api/video-media/${req.params.name}`;
    const started = performance.now();
    const published = await db("cms_content").where({ kind: "video", status: "Published" }).whereRaw("data->>'teaserUrl' = ?", [url]).first();
    const ready = published && await db("cms_video_uploads").where({ name: req.params.name, status: "Ready" }).first();
    if (!ready) { res.status(404).end(); return; }
    const checked = performance.now();
    const signedUrl = await publicReads.read(`${storage().base}/${req.params.name}`, () => signedRead(req.params.name, 60), value => Buffer.byteLength(value));
    res.setHeader("Server-Timing", `db;dur=${(checked - started).toFixed(1)}, signing;dur=${(performance.now() - checked).toFixed(1)}`);
    // Stream/range requests go directly to Storage, never through Vercel's payload limit.
    res.redirect(307, signedUrl);
  } catch { res.status(503).end(); }
});
