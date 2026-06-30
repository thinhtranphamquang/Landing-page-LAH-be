// src/routes/category.route.ts
import { Router } from "express";
import categoryController from "../controllers/category.controller";

const router = Router();

// GET /api/categories
router.get("/", categoryController.getAllCategories);

export default router;