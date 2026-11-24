import { Router } from 'express';
import { createHash } from 'crypto';
import db from '../utils/db.util';
import { publicRateLimit } from '../middlewares/publicRateLimit.mdw';
import { signStoreFile } from '../utils/storeFiles.util';

// Personal, expiring, count-limited links from the fulfillment email. The PDF itself streams from Storage.
export const downloadRouter = Router();
downloadRouter.get('/:token', publicRateLimit(30), async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (!/^[A-Za-z0-9_-]{43}$/.test(req.params.token)) { res.status(404).json({ code: 'DOWNLOAD_NOT_FOUND' }); return; }
  const tokenHash = createHash('sha256').update(req.params.token).digest('hex');
  try {
    const row = await db('store_download as d').join('store_order as o', 'o.id', 'd.order_id')
      .leftJoin('product_digital_asset as a', 'a.product_id', 'd.product_id')
      .where('d.token_hash', tokenHash).whereNotNull('o.paid_at').whereIn('o.status', ['PAID', 'FULFILLED', 'NEEDS_REVIEW'])
      .select('d.id', 'd.expires_at', 'd.download_count', 'd.max_downloads', 'a.file_path').first();
    if (!row || !row.file_path) { res.status(404).json({ code: 'DOWNLOAD_NOT_FOUND' }); return; }
    if (new Date(row.expires_at).getTime() <= Date.now()) { res.status(410).json({ code: 'DOWNLOAD_EXPIRED' }); return; }
    const claimed = await db('store_download').where({ id: row.id }).where('download_count', '<', db.ref('max_downloads'))
      .increment('download_count', 1);
    if (!claimed) { res.status(410).json({ code: 'DOWNLOAD_LIMIT_REACHED' }); return; }
    try {
      res.redirect(302, await signStoreFile(row.file_path, 60));
    } catch {
      await db('store_download').where({ id: row.id }).where('download_count', '>', 0).decrement('download_count', 1);
      res.status(503).json({ code: 'DOWNLOAD_UNAVAILABLE' });
    }
  } catch { res.status(503).json({ code: 'DOWNLOAD_UNAVAILABLE' }); }
});
