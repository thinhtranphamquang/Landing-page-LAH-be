// src/index.ts
import "dotenv/config";
import express from "express";

import corsMiddleware from "./utils/cors.util";
import categoryRouter from "./routes/category.route";
import productRouter from "./routes/product.route";

const app = express();
const PORT = Number(process.env.PORT) || 3001;

app.use(corsMiddleware);
app.use(express.json());

app.use("/api/categories", categoryRouter);
app.use("/api/products", productRouter);

app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});