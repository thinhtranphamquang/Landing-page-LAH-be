import { Router } from "express";
import { randomUUID } from "node:crypto";
import Ajv from "ajv";
import addFormats from "ajv-formats";
import db from "../utils/db.util";
import { requireAdmin } from "../middlewares/authGuard.mdw";
import { getYouTubeId, isDirectVideoUrl } from "../utils/contentMedia.util";
import { videoNamePattern } from "../utils/mediaNames.util";
import { normalizeMediaPath, syncPublicMedia, withPublicMediaUrls } from "../services/publicMedia.service";

export type ContentKind = "news" | "music" | "video";
const text = (maxLength = 2000) => ({ type: "string", maxLength });
const link = { ...text(), pattern: "^(https?://[^\\s]+|/(?!/)[^\\s]*|)$" };
const common = {
  id: { type: "string", pattern: "^[a-zA-Z0-9-]{1,100}$" },
  title: { ...text(300), pattern: "\\S", minLength: 1 },
  status: { enum: ["Draft", "Published"] },
  imageUrl: link,
  date: { anyOf: [{ type: "string", format: "date" }, { const: "" }] },
};
const fields = {
  news: { source: text(200), url: link, summary: text(10000) },
  music: { releaseType: { enum: ["ALBUM", "SINGLE & EP", "COMPILATION", "MOVIE", "OTHER"] }, platform: text(200), streamUrl: link, shopUrl: link, youtubeUrl: link },
  video: { label: { enum: ["NEW VIDEO", "FEATURED", "ARCHIVE"] }, videoUrl: link, teaserUrl: link,
    teaserStartSeconds: { type: ["number", "null"], minimum: 0, maximum: 1800 },
    teaserEndSeconds: { type: ["number", "null"], minimum: 0, maximum: 1800 } },
};
const ajv = new Ajv({ allErrors: true });
addFormats(ajv);
const validators = Object.fromEntries(Object.keys(fields).map(kind => [kind, ajv.compile<Record<string, any>>({
  type: "object", additionalProperties: false, required: ["title"], properties: { ...common, ...fields[kind as ContentKind] },
})]));
const serialize = (row: any) => ({ ...row.data, id: row.id, status: row.status });
const publicFields = ["imageUrl", "teaserUrl"];
const mediaPaths = (row: any) => [row?.data?.imageUrl, row?.data?.teaserUrl];

export function contentRouter(kind: ContentKind, admin = false) {
  const router = Router();
  if (admin) router.use(requireAdmin);
  router.use((_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); });
  const query = () => {
    const q = db("cms_content").where({ kind });
    return admin ? q : q.where({ status: "Published" });
  };
  router.get("/", async (req, res) => {
    if (req.query.status !== undefined && (!admin || !["Draft", "Published"].includes(String(req.query.status)))) {
      res.status(400).json({ message: "Invalid status filter" }); return;
    }
    try {
      const started = performance.now();
      const q = query();
      if (admin && req.query.status) q.where({ status: req.query.status });
      const rows = await q.orderByRaw("coalesce(nullif(data->>'date',''), updated_at::text) desc").orderBy("id");
      if (!admin) {
        // ETag revalidation saves repeat transfers; always query publication first.
        res.setHeader("Cache-Control", "private, no-cache, must-revalidate");
        res.setHeader("Server-Timing", `db;dur=${(performance.now() - started).toFixed(1)}`);
      }
      const items = rows.map(serialize);
      res.json(admin ? items : await withPublicMediaUrls(items, publicFields));
    } catch { res.status(503).json({ message: "Content service unavailable" }); }
  });
  router.get("/:id", async (req, res) => {
    try {
      const row = await query().where({ id: req.params.id }).first();
      if (!row) { res.status(404).json({ message: "Content not found" }); return; }
      const [item] = admin ? [serialize(row)] : await withPublicMediaUrls([serialize(row)], publicFields);
      res.json(item);
    } catch { res.status(503).json({ message: "Content service unavailable" }); }
  });
  if (!admin) return router;
  for (const method of ["post", "put", "patch"] as const) {
    router[method](method === "post" ? "/" : "/:id", async (req, res) => {
      const body = req.body;
      const contentId = String((req.params as { id?: string }).id || "");
      if (!body || typeof body !== "object" || Array.isArray(body) || !Object.keys(body).length) {
        res.status(400).json({ message: "Content payload required" }); return;
      }
      if (method !== "post" && body.id !== undefined && body.id !== contentId) {
        res.status(400).json({ message: "Content ID cannot be changed" }); return;
      }
      // Store our own media as /api paths so publication checks and public sync can match them.
      for (const key of ["imageUrl", "teaserUrl"]) if (key in body) body[key] = normalizeMediaPath(body[key]);
      try {
        let old: any = null;
        const saved = await db.transaction(async trx => {
          old = method === "post" ? null : await trx("cms_content").where({ kind, id: contentId }).forUpdate().first();
          if (method !== "post" && !old) return null;
          const data = method === "patch" ? { ...serialize(old), ...body } : { status: "Draft", ...body };
          if (!validators[kind](data)) throw { validation: true };
          if (data.status === "Published" && (
            (kind === "news" && !data.url && !data.summary?.trim()) ||
            (kind === "music" && (!data.imageUrl || !data.streamUrl)) ||
            (kind === "video" && !data.videoUrl)
          )) throw { validation: true };
          const youtubeUrl = kind === "music" ? data.youtubeUrl : kind === "video" ? data.videoUrl : "";
          if (youtubeUrl && !getYouTubeId(youtubeUrl)) throw { validation: true };
          if (kind === "video" && data.teaserUrl && !isDirectVideoUrl(data.teaserUrl)) throw { validation: true };
          if (kind === "video") {
            if (data.teaserUrl?.startsWith("/api/video-media/")) {
              const name = data.teaserUrl.slice("/api/video-media/".length);
              if (!videoNamePattern.test(name)) throw { validation: true };
              const upload = await trx("cms_video_uploads").where({ name, status: "Ready" }).first();
              if (!upload) throw { validation: true };
            }
            // Clips are trimmed before upload. Accept legacy numeric fields for
            // rollout compatibility, but never persist a playback trim range.
            data.teaserStartSeconds = null;
            data.teaserEndSeconds = null;
          }
          const id = old?.id || data.id || randomUUID();
          const status = data.status || "Draft";
          delete data.id; delete data.status;
          const payload = { kind, id, status, data, updated_at: trx.fn.now() };
          const rows = method === "post" ? await trx("cms_content").insert(payload).returning("*") : await trx("cms_content").where({ kind, id }).update(payload).returning("*");
          return rows[0];
        });
        if (!saved) { res.status(404).json({ message: "Content not found" }); return; }
        // After commit: the sync decides from DB state. It never throws, so a save never fails on it.
        await syncPublicMedia([...mediaPaths(old), ...mediaPaths(saved)]);
        res.status(method === "post" ? 201 : 200).json(serialize(saved));
      } catch (error: any) {
        const status = error.validation ? 400 : error.code === "23505" ? 409 : 503;
        res.status(status).json({ message: status === 400 ? "Invalid content fields or incomplete publication" : status === 409 ? "Content ID already exists" : "Content service unavailable" });
      }
    });
  }
  router.delete("/:id", async (req, res) => {
    try {
      const deleted = await db("cms_content").where({ kind, id: req.params.id }).delete().returning("*");
      if (deleted.length) await syncPublicMedia(deleted.flatMap(mediaPaths));
      res.status(deleted.length ? 200 : 404).json({ message: deleted.length ? "Deleted" : "Content not found" });
    } catch { res.status(503).json({ message: "Content service unavailable" }); }
  });
  return router;
}
