// src/utils/cors.util.ts
import cors from "cors";
import { RequestHandler } from "express";

export function createCorsMiddleware(config: string): RequestHandler {
  const origins = config.split(",").map(value => value.trim()).filter(Boolean);
  const wildcard = origins.length === 1 && origins[0] === "*";
  const middleware = cors({
    origin: wildcard ? "*" : origins,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    allowedHeaders: ["Content-Type", "Authorization", "Idempotency-Key"],
  });
  return (req, res, next) => {
    const origin = req.get("Origin");
    if (origin && !wildcard && !origins.includes(origin)) {
      res.vary("Origin");
      res.status(403).json({ message: "Origin is not allowed" });
      return;
    }
    middleware(req, res, next);
  };
}

export default createCorsMiddleware(process.env.CORS_ORIGIN ?? (process.env.NODE_ENV === "production" ? "" : "*"));
