-- src/database/migrations/create_tables.sql

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

CREATE TABLE IF NOT EXISTS category (
  category_id   VARCHAR(20)  PRIMARY KEY,   -- 'music' | 'merch'
  label         VARCHAR(50)  NOT NULL
);

CREATE TYPE product_status AS ENUM ('AVAILABLE', 'PRE_ORDER', 'SOLD_OUT');

CREATE TABLE IF NOT EXISTS product (
  product_id        VARCHAR(100)    PRIMARY KEY,
  category_id       VARCHAR(20)     NOT NULL REFERENCES category(category_id) ON DELETE RESTRICT,
  title             VARCHAR(255)    NOT NULL,
  type              VARCHAR(50)     NOT NULL,
  price             NUMERIC(10, 2)  NOT NULL CHECK (price >= 0),
  status            product_status  NOT NULL DEFAULT 'AVAILABLE',
  ships_on          VARCHAR(100)    NOT NULL,
  image_url         TEXT            NOT NULL,
  availability_note TEXT            NOT NULL,
  description       TEXT[]          NOT NULL DEFAULT '{}',
  href              VARCHAR(255)    NOT NULL,
  created_at        TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);