import db from "../utils/db.util";

export default {
  getAllCategories: async () => {
    const categories = await db("category")
      .distinct()
      .select("category_id", "label")
      .orderBy("category_id");

    return categories;
  },
};