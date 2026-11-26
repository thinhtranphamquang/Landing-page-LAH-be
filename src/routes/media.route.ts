import express, { Router, RequestHandler, ErrorRequestHandler } from "express";
import axios from "axios";
import { randomUUID } from "node:crypto";
import { requireAdmin } from "../middlewares/authGuard.mdw";
import db from "../utils/db.util";
import { MediaCache } from "../utils/mediaCache.util";
import { imageNamePattern } from "../utils/mediaNames.util";

const bucket = "lah-cms";
const filePattern = imageNamePattern;
// Immutable UUID uploads; private to this function instance, never a CDN grant.
const publicImages = new MediaCache<Buffer>(128, 25 * 1024 * 1024, 60000);
class InvalidStoredImage extends Error {}
export function imageType(data: Buffer) {
  if (!Buffer.isBuffer(data) || data.length < 12) return null;
  if (data.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return { ext: "png", mime: "image/png" };
  if (data[0] === 255 && data[1] === 216 && data[2] === 255) return { ext: "jpg", mime: "image/jpeg" };
  if (data.toString("ascii",0,4) === "RIFF" && data.toString("ascii",8,12) === "WEBP") return { ext: "webp", mime: "image/webp" };
  return null;
}
function storageConfig(token?: string) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error("Storage configuration missing");
  return { url: `${url.replace(/\/$/, "")}/storage/v1/object`, headers: { apikey: key, ...(token ? { Authorization: token } : {}) } };
}
export const adminMediaRouter = Router();
adminMediaRouter.use(requireAdmin);
adminMediaRouter.post("/", express.raw({ type: ["image/png", "image/jpeg", "image/webp"], limit: "5mb" }), async (req, res) => {
  const type = imageType(req.body);
  if (!type || req.headers["content-type"]?.split(";")[0] !== type.mime) { res.status(400).json({ message: "Choose a PNG, JPEG or WebP image (maximum 5 MB)" }); return; }
  try {
    const config = storageConfig(req.headers.authorization);
    const name = `${randomUUID()}.${type.ext}`;
    await axios.post(`${config.url}/${bucket}/${name}`, req.body, {
      headers: { ...config.headers, "Content-Type": type.mime, "x-upsert": "false", "cache-control": "no-store" },
      timeout: 20000, maxRedirects: 0, maxBodyLength: 5 * 1024 * 1024,
    });
    res.status(201).json({ imageUrl: `/api/media/${name}` });
  } catch { res.status(503).json({ message: "Image upload unavailable. Check the private lah-cms bucket and its access policies." }); }
});

const download = (admin: boolean): RequestHandler => async (req, res) => {
  const name = req.params.name;
  res.setHeader("Cache-Control", "no-store");
  if (!filePattern.test(name)) { res.status(404).end(); return; }
  try {
    const started = performance.now();
    // Published CMS content, or any store product (products have no draft state). Mirrors the lah_cms_image_read Storage policy.
    const path = `/api/media/${name}`;
    if (!admin && !await db("cms_content").where({ status: "Published" }).whereRaw("data->>'imageUrl' = ?", [path]).first()
      && !await db("product").where({ image_url: path }).first()) {
      res.status(404).end(); return;
    }
    const checked = performance.now();
    const config = storageConfig(admin ? req.headers.authorization : undefined);
    const load = async () => {
      const response = await axios.get(`${config.url}/authenticated/${bucket}/${name}`, {
        headers: config.headers, responseType: "arraybuffer", timeout: 15000, maxRedirects: 0, maxContentLength: 5 * 1024 * 1024,
      });
      const data = Buffer.from(response.data);
      if (!imageType(data)) throw new InvalidStoredImage();
      return data;
    };
    // Admin previews never populate or consume the anonymous cache.
    const data = admin ? await load() : await publicImages.read(`${config.url}/${name}`, load, value => value.length);
    const type = imageType(data);
    if (!type) { res.status(502).end(); return; }
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Type", type.mime);
    if (!admin) {
      res.setHeader("Cache-Control", "private, no-cache, must-revalidate");
      res.setHeader("Server-Timing", `db;dur=${(checked - started).toFixed(1)}, media;dur=${(performance.now() - checked).toFixed(1)}`);
    }
    res.send(data);
  } catch (error) {
    const missing = axios.isAxiosError(error) && [400,401,403,404].includes(error.response?.status || 0);
    res.status(error instanceof InvalidStoredImage ? 502 : missing ? 404 : 503).end();
  }
};
adminMediaRouter.get("/:name", download(true));
const mediaError: ErrorRequestHandler = (err, _req, res, _next) => {
  res.status(err.type === "entity.too.large" ? 413 : 400).json({ message: "Invalid image or file larger than 5 MB" });
};
adminMediaRouter.use(mediaError);
export const publicMediaRouter = Router();
publicMediaRouter.get("/:name", download(false));
