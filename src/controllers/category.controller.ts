// src/controllers/category.controller.ts
import { Request, Response } from "express";

import categoryService from "../services/category.service";

export default {
  getAllCategories: async (req: Request, res: Response) => {
    try {
      const categories = await categoryService.getAllCategories();

      if (!categories) {
        res.status(404).json({ message: "No categories found" });
        return;
      }

      res.status(200).json(categories);
    } catch (error) {
      console.error(error);
      res.status(500).json({ message: "Internal server error" });
    }
  },
};