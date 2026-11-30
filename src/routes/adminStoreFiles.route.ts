import { Router } from 'express';
import axios from 'axios';
import Ajv from 'ajv';
import { randomUUID } from 'crypto';
import { requireAdmin } from '../middlewares/authGuard.mdw';
import db from '../utils/db.util';
import { hasOrdersToHonour } from '../services/product.service';
import { STORE_FILE_NAME, STORE_FILES_BUCKET, storeStorageConfig } from '../utils/storeFiles.util';

export const MAX_STORE_FILE_BYTES = 50 * 1024 * 1024;
const YOUTUBE = /^https:\/\/(www\.)?(youtube\.com|youtu\.be)\/[^\s<>"']+$/;
const ajv = new Ajv();
const validTicket = ajv.compile({ type: 'object', additionalProperties: false, required: ['size', 'contentType'], properties: {
  size: { type: 'integer', minimum: 1, maximum: MAX_STORE_FILE_BYTES }, contentType: { const: 'application/pdf' },
} });
const validAsset = ajv.compile({ type: 'object', additionalProperties: false, required: ['fileName', 'youtubeUrl'], properties: {
  fileName: { anyOf: [{ type: 'null' }, { type: 'string', pattern: STORE_FILE_NAME.source }] },
  youtubeUrl: { anyOf: [{ type: 'null' }, { type: 'string', maxLength: 300, pattern: YOUTUBE.source }] },
} });
const view = (productId: string, row?: Record<string, any>) => ({ productId, fileName: row?.file_path ?? null, fileSize: row?.file_size ? Number(row.file_size) : null, youtubeUrl: row?.youtube_url ?? null });

// Paid PDFs: admins upload through a short-lived signed URL; the bucket itself has no anon/authenticated policy.
export const adminStoreFilesRouter = Router();
adminStoreFilesRouter.use(requireAdmin);
adminStoreFilesRouter.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

adminStoreFilesRouter.post('/uploads', async (req, res) => {
  if (!validTicket(req.body)) { res.status(400).json({ message: 'Chọn file PDF tối đa 50 MB.' }); return; }
  try {
    const name = `${randomUUID()}.pdf`;
    const config = storeStorageConfig();
    const { data } = await axios.post(`${config.base}/object/upload/sign/${STORE_FILES_BUCKET}/${name}`, {}, { headers: config.headers, timeout: 10000, maxRedirects: 0 });
    if (typeof data?.url !== 'string' || !data.url.startsWith('/object/upload/sign/')) throw new Error('Invalid storage response');
    res.status(201).json({ name, uploadUrl: config.base + data.url, contentType: 'application/pdf', expiresIn: 7200 });
  } catch { res.status(503).json({ message: 'Chưa thể tải file lên. Kiểm tra bucket riêng tư lah-store-files và khoá dịch vụ.' }); }
});

// Only products with a delivery PDF, so Admin can flag the ones that would need manual delivery.
adminStoreFilesRouter.get('/products', async (_req, res) => {
  try {
    const rows = await db('product_digital_asset').whereNotNull('file_path').select('product_id', 'file_path', 'file_size', 'youtube_url').orderBy('product_id');
    res.json({ items: rows.map(row => view(row.product_id, row)) });
  } catch { res.status(503).json({ message: 'Chưa tải được danh sách file sản phẩm.' }); }
});

adminStoreFilesRouter.get('/products/:productId', async (req, res) => {
  try {
    if (!await db('product').where({ product_id: req.params.productId }).first()) { res.status(404).json({ message: 'Không tìm thấy sản phẩm.' }); return; }
    res.json(view(req.params.productId, await db('product_digital_asset').where({ product_id: req.params.productId }).first()));
  } catch { res.status(503).json({ message: 'Chưa tải được file sản phẩm.' }); }
});

adminStoreFilesRouter.put('/products/:productId', async (req, res) => {
  if (!validAsset(req.body)) { res.status(400).json({ message: 'File hoặc link YouTube không hợp lệ.' }); return; }
  const { fileName, youtubeUrl } = req.body as { fileName: string | null; youtubeUrl: string | null };
  try {
    if (!await db('product').where({ product_id: req.params.productId }).first()) { res.status(404).json({ message: 'Không tìm thấy sản phẩm.' }); return; }
    let fileSize: number | null = null;
    if (fileName) {
      const config = storeStorageConfig();
      const info = await axios.get(`${config.base}/object/info/${STORE_FILES_BUCKET}/${fileName}`, { headers: config.headers, timeout: 10000, maxRedirects: 0, validateStatus: () => true });
      if (info.status !== 200 || info.data?.content_type !== 'application/pdf' || !(Number(info.data?.size) > 0) || Number(info.data.size) > MAX_STORE_FILE_BYTES) {
        res.status(422).json({ message: 'Chưa tìm thấy file PDF đã tải lên. Hãy tải lại.' }); return;
      }
      const head = await axios.get(`${config.base}/object/authenticated/${STORE_FILES_BUCKET}/${fileName}`, {
        headers: { ...config.headers, Range: 'bytes=0-63' }, responseType: 'arraybuffer', maxContentLength: 64, timeout: 10000, maxRedirects: 0, validateStatus: () => true,
      });
      if (head.status >= 300 || Buffer.from(head.data).subarray(0, 5).toString('latin1') !== '%PDF-') { res.status(422).json({ message: 'File không phải PDF hợp lệ.' }); return; }
      fileSize = Number(info.data.size);
    }
    const row = { product_id: req.params.productId, file_path: fileName, file_size: fileSize, youtube_url: youtubeUrl, updated_at: new Date() };
    const saved = await db.transaction(async trx => {
      // Buyers' download links resolve to this product's PDF: once sold it may be replaced, never removed.
      // The product row lock pairs with the FOR SHARE in priceCart, as in product delete.
      if (!fileName) {
        await trx('product').where({ product_id: req.params.productId }).forUpdate().first('product_id');
        const current = await trx('product_digital_asset').where({ product_id: req.params.productId }).first('file_path');
        if (current?.file_path && await hasOrdersToHonour(trx, req.params.productId)) return null;
      }
      const [upserted] = await trx('product_digital_asset').insert(row).onConflict('product_id').merge().returning('*');
      return upserted;
    });
    if (!saved) { res.status(409).json({ code: 'PRODUCT_HAS_ORDERS', message: 'Sản phẩm đã có đơn hàng nên không thể gỡ file PDF. Chỉ có thể thay bằng file mới.' }); return; }
    res.json(view(req.params.productId, saved));
  } catch { res.status(503).json({ message: 'Chưa lưu được file sản phẩm. Thử lại.' }); }
});
