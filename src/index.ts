// src/index.ts
import "dotenv/config";
import express from "express";

import corsMiddleware from "./utils/cors.util";
import categoryRouter from "./routes/category.route";
import productRouter from "./routes/product.route";
import paymentRouter from "./routes/payment.route";
import { requireAdmin } from "./middlewares/authGuard.mdw";

const app = express();
const PORT = Number(process.env.PORT) || 3001;

app.use(corsMiddleware);
app.use(express.json());
app.get("/api/auth/me", requireAdmin, (_req, res) => {
  res.json({ user: res.locals.adminUser });
});

app.use("/api/categories", categoryRouter);
app.use("/api/products", productRouter);
app.use("/api/payments", paymentRouter);
app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

if (require.main === module) app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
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
