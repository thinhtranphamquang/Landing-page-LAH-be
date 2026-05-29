import knex, { Knex } from "knex";
import dotenv from "dotenv";

dotenv.config();

const { HOST, USER, PASSWORD, DATABASE, DB_PORT } = process.env;

const connectionConfig = {
  host: HOST,
  user: USER,
  password: PASSWORD,
  database: DATABASE,
  port: Number(DB_PORT),
};

const config: { [key: string]: Knex.Config } = {
  development: {
    client: "pg",
    connection: connectionConfig,
    pool: { min: 0, max: 10 },
  },
};

const db = knex(config["development"]);

export default db;