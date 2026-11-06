// src/routes/product.route.ts
import { Router } from "express";

import validate from "../middlewares/validate.mdw";
import { createProductSchema, updateProductSchema } from "../entities/product.entity";
import productController from "../controllers/product.controller";

import { requireAdmin } from "../middlewares/authGuard.mdw";

const router = Router();

// GET  /api/products?category=music&status=AVAILABLE
router.get("/", productController.getAllProducts);

// GET  /api/products/:id
router.get("/:id", productController.getProductById);

// POST /api/products
router.post("/", requireAdmin, validate(createProductSchema), productController.createProduct);

// PUT  /api/products/:id  (full replace)
router.put("/:id", requireAdmin, validate(createProductSchema), productController.updateProduct);

// PATCH /api/products/:id  (partial update â€” e.g. status only)
router.patch("/:id", requireAdmin, validate(updateProductSchema), productController.updateProduct);

// DELETE /api/products/:id
router.delete("/:id", requireAdmin, productController.deleteProduct);

export default router;