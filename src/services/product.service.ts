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
  // so a sold product can only be retired (SOLD_OUT), never deleted. The row lock pairs
  // with the FOR SHARE in priceCart, so an order being created right now is seen here.
  deleteProduct: async (id: string): Promise<number | "HAS_ORDERS"> => {
    return db.transaction(async (trx) => {
      const product = await trx("product").where("product_id", id).forUpdate().first("product_id");
      if (!product) return 0;
      if (await hasOrdersToHonour(trx, id)) return "HAS_ORDERS";
      return (await trx("product").where("product_id", id).del()) ?? 0;
    });
  },
};

// Paid orders, plus recent unpaid ones that a late bank transfer can still turn into PAID.
export async function hasOrdersToHonour(conn: Knex | Knex.Transaction, productId: string): Promise<boolean> {
  const row = await conn("store_order_item as i").join("store_order as o", "o.id", "i.order_id")
    .where("i.product_id", productId)
    .andWhere((q) => q.whereNotNull("o.paid_at")
      .orWhere((recent) => recent.whereIn("o.status", ["PENDING_PAYMENT", "EXPIRED"]).where("o.created_at", ">", conn.raw("now() - interval '1 day'"))))
    .first("i.order_id");
  return !!row;
}