// src/controllers/product.controller.ts
import { Request, Response } from "express";

import productService from "../services/product.service";
import { syncPublicMedia, withPublicMediaUrls } from "../services/publicMedia.service";

export default {
  getAllProducts: async (req: Request, res: Response) => {
    try {
      const { category, status } = req.query;

      if ((category !== undefined && (typeof category !== "string" || !/^[a-z0-9-]{1,20}$/.test(category))) ||
          (status !== undefined && (typeof status !== "string" || !["AVAILABLE", "PRE_ORDER", "SOLD_OUT"].includes(status)))) {
        res.status(400).json({ message: "Invalid category or status filter" });
        return;
      }
      const products = await productService.getAllProducts({
        category_id: category as string | undefined,
        status: status as string | undefined,
      });

      res.status(200).json(await withPublicMediaUrls(products, ["image_url"]));
    } catch (error) {
      console.error(error);
      res.status(500).json({ message: "Internal server error" });
    }
  },

  getProductById: async (req: Request, res: Response) => {
    try {
      const product = await productService.getProductById(req.params.id);

      if (!product) {
        res.status(404).json({ message: "Product not found" });
        return;
      }

      const [item] = await withPublicMediaUrls([product], ["image_url"]);
      res.status(200).json(item);
    } catch (error) {
      console.error(error);
      res.status(500).json({ message: "Internal server error" });
    }
  },

  createProduct: async (req: Request, res: Response) => {
    try {
      const product = await productService.createProduct(req.body);
      await syncPublicMedia([product?.image_url]);
      res.status(201).json(product);
    } catch (error: any) {
      console.error(error);
      if (error.code === "23505") {
        res.status(409).json({ message: "Product with this ID already exists" });
        return;
      }
      if (error.code === "23503") {
        res.status(400).json({ message: "Invalid category_id" });
        return;
      }
      res.status(500).json({ message: "Internal server error" });
    }
  },

  updateProduct: async (req: Request, res: Response) => {
    try {
      if (req.body.product_id !== undefined && req.body.product_id !== req.params.id) {
        res.status(400).json({ message: "Product ID cannot be changed" });
        return;
      }
      const old = await productService.getProductById(req.params.id);
      const product = await productService.updateProduct(req.params.id, req.body);

      if (!product) {
        res.status(404).json({ message: "Product not found" });
        return;
      }
      // Old and new image: a replaced image leaves the public bucket once nothing references it.
      await syncPublicMedia([old?.image_url, product.image_url]);

      res.status(200).json(product);
    } catch (error: any) {
      if (error.code === "23503") { res.status(400).json({ message: "Invalid category_id" }); return; }
      if (error.code === "23505") { res.status(409).json({ message: "Product ID already exists" }); return; }
      console.error(error);
      res.status(500).json({ message: "Internal server error" });
    }
  },

  deleteProduct: async (req: Request, res: Response) => {
    try {
      const old = await productService.getProductById(req.params.id);
      const deleted = await productService.deleteProduct(req.params.id);

      if (deleted === "HAS_ORDERS") {
        res.status(409).json({ code: "PRODUCT_HAS_ORDERS", message: "Sản phẩm đã có đơn thanh toán nên không thể xoá. Hãy chuyển trạng thái sang Hết hàng để ngừng bán." });
        return;
      }
      if (!deleted) {
        res.status(404).json({ message: "Product not found" });
        return;
      }
      await syncPublicMedia([old?.image_url]);

      res.status(200).json({ message: "Product deleted" });
    } catch (error) {
      console.error(error);
      res.status(500).json({ message: "Internal server error" });
    }
  },
};