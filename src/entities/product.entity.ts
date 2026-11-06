// src/entities/product.entity.ts

const createProductSchema = {
  type: "object",
  properties: {
    product_id: {
      type: "string",
      description: "Slug ID, e.g. pre-prema-vinyl",
      pattern: "^[a-z0-9-]+$",
      maxLength: 100,
    },
    category_id: {
      type: "string",
      enum: ["music", "merch"],
      description: "Category of the product",
    },
    title: {
      type: "string",
      minLength: 1,
      description: "Product title",
    },
    type: {
      type: "string",
      minLength: 1,
      description: "Product type, e.g. VINYL, CD, APPAREL",
    },
    delivery_type: { enum: ["DIGITAL", "PHYSICAL"] },
    price: {
      type: "integer",
      minimum: 0,
      maximum: 99999999,
      description: "Product price in whole VND",
    },
    status: {
      type: "string",
      enum: ["AVAILABLE", "PRE_ORDER", "SOLD_OUT"],
      description: "Availability status",
    },
    ships_on: {
      type: "string",
      minLength: 1,
      description: "Shipping info, e.g. 'In stock' or 'May 1, 2026'",
    },
    image_url: {
      type: "string",
      minLength: 1,
      description: "Image URL or path",
    },
    availability_note: {
      type: "string",
      minLength: 1,
    },
    description: {
      type: "array",
      items: { type: "string", minLength: 1 },
      minItems: 1,
      description: "Array of description paragraphs",
    },
    href: {
      type: "string",
      minLength: 1,
      description: "Product page path, e.g. /store/product/pre-prema-vinyl",
    },
  },
  required: [
    "product_id",
    "category_id",
    "title",
    "type",
    "price",
    "delivery_type",
    "ships_on",
    "image_url",
    "availability_note",
    "description",
    "href",
  ],
  additionalProperties: false,
};

const updateProductSchema = {
  type: "object",
  minProperties: 1,
  properties: {
    category_id: {
      type: "string",
      enum: ["music", "merch"],
    },
    title: { type: "string", minLength: 1 },
    type: { type: "string", minLength: 1 },
    price: { type: "integer", minimum: 0, maximum: 99999999 },
    delivery_type: { enum: ["DIGITAL", "PHYSICAL"] },
    status: {
      type: "string",
      enum: ["AVAILABLE", "PRE_ORDER", "SOLD_OUT"],
    },
    ships_on: { type: "string", minLength: 1 },
    image_url: { type: "string", minLength: 1 },
    availability_note: { type: "string", minLength: 1 },
    description: {
      type: "array",
      items: { type: "string", minLength: 1 },
      minItems: 1,
    },
    href: { type: "string", minLength: 1 },
  },
  additionalProperties: false,
};

export { createProductSchema, updateProductSchema };