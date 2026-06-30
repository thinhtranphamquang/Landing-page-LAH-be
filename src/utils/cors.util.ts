// src/utils/cors.util.ts
import cors from "cors";

const allowedOrigins = (process.env.CORS_ORIGIN ?? "*").split(",");

const corsOptions: cors.CorsOptions = {
  origin: allowedOrigins.length === 1 && allowedOrigins[0] === "*"
    ? "*"
    : (origin, callback) => {
        if (!origin || allowedOrigins.includes(origin)) {
          callback(null, true);
        } else {
          callback(new Error("Not allowed by CORS"));
        }
      },
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
  allowedHeaders: ["Content-Type", "Authorization"],
};

export default cors(corsOptions);