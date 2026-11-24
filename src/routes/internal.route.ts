import { Router } from 'express';
import { createHash, timingSafeEqual } from 'crypto';
import { sweepFulfillment } from '../services/orderFulfillmentQueue.service';

// Vercel Cron calls this with "Authorization: Bearer $CRON_SECRET".
export const internalRouter = Router();
internalRouter.get('/fulfillment-sweep', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const secret = process.env.CRON_SECRET || '';
  if (secret.length < 16) { res.status(503).json({ code: 'CRON_NOT_CONFIGURED' }); return; }
  const digest = (value: string) => createHash('sha256').update(value).digest();
  if (!timingSafeEqual(digest(req.get('Authorization') || ''), digest(`Bearer ${secret}`))) { res.status(401).json({ code: 'UNAUTHORIZED' }); return; }
  try { res.json(await sweepFulfillment()); }
  catch { res.status(503).json({ code: 'SWEEP_FAILED' }); }
});
