// src/routes/product.route.ts
import { RequestHandler, Router } from "express";

import validate from "../middlewares/validate.mdw";
import { createProductSchema, updateProductSchema } from "../entities/product.entity";
import productController from "../controllers/product.controller";

import { requireAdmin } from "../middlewares/authGuard.mdw";
import { normalizeMediaPath } from "../services/publicMedia.service";

// Store our own media as /api paths (absolute API or public-bucket URLs are rewritten) before validation.
export const normalizeProductImage: RequestHandler = (req, _res, next) => {
  const body = req.body;
  if (body && typeof body === "object" && !Array.isArray(body) && "image_url" in body) body.image_url = normalizeMediaPath(body.image_url);
  next();
};

const router = Router();

// GET  /api/products?category=music&status=AVAILABLE
router.get("/", productController.getAllProducts);

// GET  /api/products/:id
router.get("/:id", productController.getProductById);

// POST /api/products
router.post("/", requireAdmin, normalizeProductImage, validate(createProductSchema), productController.createProduct);

// PUT  /api/products/:id  (full replace)
router.put("/:id", requireAdmin, normalizeProductImage, validate(createProductSchema), productController.updateProduct);

// PATCH /api/products/:id  (partial update â€” e.g. status only)
router.patch("/:id", requireAdmin, normalizeProductImage, validate(updateProductSchema), productController.updateProduct);

// DELETE /api/products/:id
router.delete("/:id", requireAdmin, productController.deleteProduct);

export default router;