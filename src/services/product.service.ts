import db from "../utils/db.util";
import { Product } from "../types/product";

export default {
  getAllProducts: async (filters: { category_id?: string; status?: string }) => {
    const query = db("product")
      .join("category", "product.category_id", "category.category_id")
      .select(
        "product.product_id",
        "product.category_id",
        "category.label as category_label",
        "product.title",
        "product.type",
        "product.price",
        "product.status",
        "product.ships_on",
        "product.image_url",
        "product.availability_note",
        "product.description",
        "product.href",
        "product.created_at",
        "product.updated_at"
      )
      .orderBy("product.created_at", "asc");

    if (filters.category_id) {
      query.where("product.category_id", filters.category_id);
    }
    if (filters.status) {
      query.where("product.status", filters.status);
    }

    const products = await query;
    if (products.length === 0) return null;
    return products;
  },

  getProductById: async (id: string) => {
    const product = await db("product")
      .join("category", "product.category_id", "category.category_id")
      .select(
        "product.product_id",
        "product.category_id",
        "category.label as category_label",
        "product.title",
        "product.type",
        "product.price",
        "product.status",
        "product.ships_on",
        "product.image_url",
        "product.availability_note",
        "product.description",
        "product.href",
        "product.created_at",
        "product.updated_at"
      )
      .where("product.product_id", id)
      .first();

    return product ?? null;
  },

  createProduct: async (product: Product) => {
    return db.transaction(async (trx) => {
      const [newProduct] = await trx("product")
        .insert(product)
        .returning("*");

      return trx("product")
        .join("category", "product.category_id", "category.category_id")
        .select(
          "product.*",
          "category.label as category_label"
        )
        .where("product.product_id", newProduct.product_id)
        .first();
    });
  },

  updateProduct: async (id: string, data: Partial<Product>) => {
    const updated = await db("product")
      .where("product_id", id)
      .update({ ...data, updated_at: db.fn.now() })
      .returning("*");

    if (updated.length === 0) return null;
    return updated[0];
  },

  deleteProduct: async (id: string) => {
    return db("product")
      .where("product_id", id)
      .del();
  },
};