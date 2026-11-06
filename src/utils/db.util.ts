import knex from "knex";
import "dotenv/config";
import { readFileSync } from "node:fs";

const connection = process.env.DATABASE_URL
  ? { connectionString: process.env.DATABASE_URL }
  : {
      host: process.env.HOST ?? "127.0.0.1",
      user: process.env.USER,
      password: process.env.PASSWORD,
      database: process.env.DATABASE,
      port: Number(process.env.DB_PORT ?? 5432),
    };

export default knex({
  client: "pg",
  connection: {
    ...connection,
    connectionTimeoutMillis: 5000,
    ...(process.env.DB_SSL === "true" ? {
      ssl: {
        rejectUnauthorized: true,
        ...(process.env.DB_SSL_CA_FILE ? { ca: readFileSync(process.env.DB_SSL_CA_FILE, "utf8") } : {}),
      },
    } : {}),
  },
  pool: { min: 0, max: 10 },
  acquireConnectionTimeout: 6000,
});
