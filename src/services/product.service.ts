import type { Knex } from "knex";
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
        "product.delivery_type",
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
        "product.delivery_type",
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
    return db.transaction(async (trx) => {
      const updated = await trx("product").where("product_id", id)
        .update({ ...data, updated_at: trx.fn.now() }).returning("product_id");
      if (!updated.length) return null;
      return trx("product").join("category", "product.category_id", "category.category_id")
        .select("product.*", "category.label as category_label")
        .where("product.product_id", id).first();
    });
  },

  // Paid orders keep pointing at the product and its PDF (downloads, manual delivery),
  // so a sold product can only be retired (SOLD_OUT), never deleted.
  deleteProduct: async (id: string): Promise<number | "HAS_ORDERS"> => {
    return db.transaction(async (trx) => {
      const product = await trx("product").where("product_id", id).forUpdate().first("product_id");
      if (!product) return 0;
      if (await hasPaidOrders(trx, id)) return "HAS_ORDERS";
      return (await trx("product").where("product_id", id).del()) ?? 0;
    });
  },
};

export async function hasPaidOrders(conn: Knex | Knex.Transaction, productId: string): Promise<boolean> {
  const row = await conn("store_order_item as i").join("store_order as o", "o.id", "i.order_id")
    .where("i.product_id", productId).whereNotNull("o.paid_at").first("i.order_id");
  return !!row;
}