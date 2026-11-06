import { RequestHandler } from "express";
import axios from "axios";

export const requireAdmin: RequestHandler = async (req, res, next) => {
  const match = /^Bearer ([^\s]+)$/i.exec(req.headers.authorization ?? "");
  if (!match) {
    res.status(401).json({ message: "Authentication required" });
    return;
  }
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) {
    res.status(503).json({ message: "Authentication is not configured" });
    return;
  }
  try {
    const { data: user } = await axios.get(`${url.replace(/\/$/, "")}/auth/v1/user`, {
      headers: { apikey: key, Authorization: `Bearer ${match[1]}` },
      timeout: 5000,
      maxRedirects: 0,
    });
    if (!user?.id) {
      res.status(401).json({ message: "Invalid session" });
      return;
    }
    // Only server-managed app_metadata; never trust user_metadata or client claims.
    if (user.app_metadata?.role !== "admin") {
      res.status(403).json({ message: "Administrator access required" });
      return;
    }
    res.locals.adminUser = { id: user.id, email: user.email, role: "admin" };
    next();
  } catch (error) {
    const status = axios.isAxiosError(error) ? error.response?.status : undefined;
    res.status(status === 401 || status === 403 ? 401 : 503).json({
      message: status === 401 || status === 403 ? "Invalid or expired session" : "Authentication service unavailable",
    });
  }
};
