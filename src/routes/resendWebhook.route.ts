import express, { Router } from 'express';
import { createHmac, timingSafeEqual } from 'crypto';
import { publicRateLimit } from '../middlewares/publicRateLimit.mdw';
import db from '../utils/db.util';
import { canTransition } from '../services/orderState';

// Resend delivery events (Svix-signed). Mounted BEFORE express.json(): the signature covers the exact raw body.
// Only `email.bounced` for a store order email acts; everything else (newsletter mail, other events) is acknowledged.
const MAX_SKEW_SECONDS = 300;
export const EMAIL_BOUNCED_REASON = 'EMAIL_BOUNCED: Email giao hàng bị trả về (địa chỉ không nhận thư). Liên hệ khách, sửa email rồi gửi lại.';

export function verifySvixSignature(secret: string, raw: Buffer, id?: string, timestamp?: string, signature?: string): boolean {
  if (!secret.startsWith('whsec_') || !id || !timestamp || !signature || !/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > MAX_SKEW_SECONDS) return false;
  const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
  if (!key.length) return false;
  const expected = Buffer.from(createHmac('sha256', key).update(`${id}.${timestamp}.`).update(raw).digest('base64'));
  // Header holds space-separated "v1,<base64>" entries (several during secret rotation).
  return signature.split(' ').some(entry => {
    const [version, value] = entry.split(',');
    if (version !== 'v1' || !value) return false;
    const supplied = Buffer.from(value);
    return supplied.length === expected.length && timingSafeEqual(supplied, expected);
  });
}

export type BounceResult = 'ignored' | 'flagged' | 'recorded';
export async function recordBounce(providerId: string, recipients: string[]): Promise<BounceResult> {
  return db.transaction(async trx => {
    const email = await trx('store_order_email').where({ provider_id: providerId }).first();
    if (!email) return 'ignored';
    await trx('store_order_email').where({ id: email.id }).update({ error_code: 'BOUNCED' });
    const order = await trx('store_order').where({ id: email.order_id }).forUpdate().first();
    // A bounce from an address the admin has since replaced is history, not a new problem.
    const current = recipients.some(to => to.trim().toLowerCase() === String(order?.customer_email).toLowerCase());
    if (!order || !current || !canTransition(order.status, 'NEEDS_REVIEW')) return 'recorded';
    await trx('store_order').where({ id: order.id }).update({ status: 'NEEDS_REVIEW', review_reason: EMAIL_BOUNCED_REASON, updated_at: new Date() });
    return 'flagged';
  });
}

export const resendWebhookRouter = Router();
resendWebhookRouter.post('/webhook', publicRateLimit(300), express.raw({ type: '*/*', limit: '256kb' }), async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const secret = process.env.RESEND_WEBHOOK_SECRET || '';
  if (!secret.startsWith('whsec_')) { res.status(503).json({ message: 'Service not configured' }); return; }
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!verifySvixSignature(secret, raw, req.get('svix-id'), req.get('svix-timestamp'), req.get('svix-signature'))) { res.status(401).json({ message: 'Invalid signature' }); return; }
  let event: Record<string, any>;
  try { event = JSON.parse(raw.toString('utf8')); } catch { res.status(400).json({ message: 'Invalid JSON' }); return; }
  const providerId = event?.data?.email_id;
  if (event?.type !== 'email.bounced' || typeof providerId !== 'string' || !providerId || providerId.length > 128) { res.status(200).json({ ok: true }); return; }
  const to = Array.isArray(event.data.to) ? event.data.to.filter((v: unknown): v is string => typeof v === 'string') : [];
  try {
    const result = await recordBounce(providerId, to);
    if (result !== 'ignored') console.log(JSON.stringify({ event: 'store_email_bounced', result })); // never log recipients
    res.status(200).json({ ok: true });
  } catch {
    console.error(JSON.stringify({ event: 'resend_webhook_failed' }));
    res.status(500).json({ message: 'Temporary error' }); // Resend retries
  }
});
