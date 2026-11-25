import { Router } from 'express';
import { createHash, timingSafeEqual } from 'crypto';
import { sweepFulfillment } from '../services/orderFulfillmentQueue.service';
import { reconcilePublicMedia } from '../services/publicMedia.service';

// Vercel Cron calls this with "Authorization: Bearer $CRON_SECRET".
export const internalRouter = Router();
internalRouter.get('/fulfillment-sweep', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const secret = process.env.CRON_SECRET || '';
  if (secret.length < 16) { res.status(503).json({ code: 'CRON_NOT_CONFIGURED' }); return; }
  const digest = (value: string) => createHash('sha256').update(value).digest();
  if (!timingSafeEqual(digest(req.get('Authorization') || ''), digest(`Bearer ${secret}`))) { res.status(401).json({ code: 'UNAUTHORIZED' }); return; }
  let result;
  try { result = await sweepFulfillment(); }
  catch { res.status(503).json({ code: 'SWEEP_FAILED' }); return; }
  // Public media reconcile piggybacks on the same cron; its failure never fails the sweep.
  let publicMedia;
  try { publicMedia = await reconcilePublicMedia(); }
  catch (error) {
    console.error('public-media reconcile failed', { code: (error as { code?: unknown })?.code ?? 'UNKNOWN' });
    publicMedia = { error: 'RECONCILE_FAILED' };
  }
  res.json({ ...result, publicMedia });
});
