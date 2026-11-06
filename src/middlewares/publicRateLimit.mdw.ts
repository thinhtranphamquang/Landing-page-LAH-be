import { RequestHandler } from 'express';

// Single-instance protection. Configure shared limits at the proxy before scaling.
// Express trust proxy remains off: forwarded IP headers cannot bypass this limit.
export function publicRateLimit(limit = 15, windowMs = 60_000): RequestHandler {
  const requests = new Map<string, { count: number; until: number }>();
  return (req, res, next) => {
    const now = Date.now();
    for (const [key, entry] of requests) if (entry.until <= now) requests.delete(key);
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    let entry = requests.get(key);
    if (!entry && requests.size < 10_000) { entry = { count: 0, until: now + windowMs }; requests.set(key, entry); }
    if (!entry || ++entry.count > limit) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil(((entry?.until || now + windowMs) - now) / 1000))));
      res.status(429).json({ message: 'Too many requests. Please try again shortly.' }); return;
    }
    next();
  };
}
