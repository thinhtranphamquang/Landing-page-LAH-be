import knex from "knex";
import "dotenv/config";
import { readFileSync } from "node:fs";

const poolMax = Number(process.env.DB_POOL_MAX ?? (process.env.VERCEL ? 3 : 10));
if (!Number.isInteger(poolMax) || poolMax < 1 || poolMax > 20) {
  throw new Error("DB_POOL_MAX must be an integer between 1 and 20");
}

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
  pool: { min: 0, max: poolMax },
  acquireConnectionTimeout: 6000,
});
