// src/routes/product.route.ts
import { Router } from "express";

import validate from "../middlewares/validate.mdw";
import { createProductSchema, updateProductSchema } from "../entities/product.entity";
import productController from "../controllers/product.controller";

const router = Router();

// GET  /api/products?category=music&status=AVAILABLE
router.get("/", productController.getAllProducts);

// GET  /api/products/:id
router.get("/:id", productController.getProductById);

// POST /api/products
router.post("/", validate(createProductSchema), productController.createProduct);

// PUT  /api/products/:id  (full replace)
router.put("/:id", validate(createProductSchema), productController.updateProduct);

// PATCH /api/products/:id  (partial update — e.g. status only)
router.patch("/:id", validate(updateProductSchema), productController.updateProduct);

// DELETE /api/products/:id
router.delete("/:id", productController.deleteProduct);

export default router;