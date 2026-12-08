// src/index.ts
import "dotenv/config";
import express from "express";

import corsMiddleware from "./utils/cors.util";
import categoryRouter from "./routes/category.route";
import productRouter from "./routes/product.route";
import paymentRouter from "./routes/payment.route";
import { requireAdmin } from "./middlewares/authGuard.mdw";
import { contentRouter, ContentKind } from "./routes/content.route";
import { adminMediaRouter, publicMediaRouter } from "./routes/media.route";
import { adminVideoMediaRouter, publicVideoMediaRouter } from "./routes/videoMedia.route";

import { newsletterRouter, adminNewsletterRouter } from "./routes/newsletter.route";

import { checkoutRouter } from "./routes/checkout.route";
import { vietqrRouter } from "./routes/vietqr.route";
import { downloadRouter } from "./routes/download.route";
import { adminOrdersRouter } from "./routes/adminOrders.route";
import { adminStoreFilesRouter } from "./routes/adminStoreFiles.route";
import { internalRouter } from "./routes/internal.route";
import { sepayRouter } from "./routes/sepay.route";
import { resendWebhookRouter } from "./routes/resendWebhook.route";
import { startFulfillmentWorker } from "./services/orderFulfillment.service";
import { startNewsletterWorker } from "./services/newsletterWorker.service";

const app = express();
const PORT = Number(process.env.PORT) || 3001;

app.use(corsMiddleware);
// Raw-body webhooks (HMAC over exact bytes) must be mounted before the JSON parser.
app.use("/api/sepay", sepayRouter);
app.use("/api/resend", resendWebhookRouter);
app.use(express.json());
app.get("/api/auth/me", requireAdmin, (_req, res) => {
  res.json({ user: res.locals.adminUser });
});

app.use("/api/newsletter", newsletterRouter);
app.use("/api/admin/newsletter", adminNewsletterRouter);
app.use("/api/categories", categoryRouter);
app.use("/api/products", productRouter);
app.use("/api/payments", paymentRouter);
app.use("/api/checkout", checkoutRouter);
app.use("/api/vietqr", vietqrRouter);
app.use("/api/downloads", downloadRouter);
app.use("/api/admin/orders", adminOrdersRouter);
app.use("/api/admin/store-files", adminStoreFilesRouter);
app.use("/api/internal", internalRouter);
app.use("/api/admin/media", adminMediaRouter);
app.use("/api/media", publicMediaRouter);
app.use("/api/admin/video-media", adminVideoMediaRouter);
app.use("/api/video-media", publicVideoMediaRouter);
for (const [path, kind] of [["news", "news"], ["music", "music"], ["videos", "video"]] as const) {
  app.use(`/api/${path}`, contentRouter(kind as ContentKind));
  app.use(`/api/admin/${path}`, contentRouter(kind as ContentKind, true));
}
app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

if (require.main === module) app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
  startNewsletterWorker();
  startFulfillmentWorker();
});

app.get("/ready", async (_req, res) => {
  try {
    const db = (await import("./utils/db.util")).default;
    await db.raw("select 1");
    res.json({ status: "ok", database: "connected" });
  } catch {
    res.status(503).json({ status: "unavailable" });
  }
});

export default app;
