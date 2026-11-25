import express, { Router } from 'express';
import Ajv from 'ajv';
import { createHmac, timingSafeEqual } from 'crypto';
import { publicRateLimit } from '../middlewares/publicRateLimit.mdw';
import { recordPayment } from '../services/paymentRecord.service';
import { enqueueFulfillment } from '../services/orderFulfillmentQueue.service';
import { parseVietnamTime } from '../services/payments/sepay.provider';

// SePay balance-change webhook. Mounted BEFORE express.json(): the HMAC covers the exact raw body.
// SePay treats only HTTP 200/201 with body {"success": true} as delivered; anything else is retried (8x, ~33 min).
const MAX_SKEW_SECONDS = 300;
const valid = new Ajv().compile({ type: 'object', required: ['id', 'transferType', 'transferAmount', 'content', 'accountNumber', 'transactionDate'], properties: {
  id: { type: 'integer', minimum: 0 }, transferType: { enum: ['in', 'out'] }, transferAmount: { type: 'integer', minimum: 0, maximum: 9007199254740991 },
  content: { type: 'string', maxLength: 1000 }, accountNumber: { type: 'string', minLength: 1, maxLength: 40 }, transactionDate: { type: 'string', maxLength: 30 },
  code: { anyOf: [{ type: 'string', maxLength: 50 }, { type: 'null' }] }, referenceCode: { anyOf: [{ type: 'string', maxLength: 100 }, { type: 'null' }] },
} });
const fail = (message: string) => ({ success: false, message });

function verifySignature(secret: string, raw: Buffer, signature: string | undefined, timestamp: string | undefined): boolean {
  if (!signature || !timestamp || !/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > MAX_SKEW_SECONDS) return false;
  const expected = Buffer.from('sha256=' + createHmac('sha256', secret).update(`${timestamp}.`).update(raw).digest('hex'));
  const supplied = Buffer.from(signature);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

export const sepayRouter = Router();
sepayRouter.post('/webhook', publicRateLimit(300), express.raw({ type: '*/*', limit: '64kb' }), async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const secret = process.env.SEPAY_WEBHOOK_SECRET || '';
  if (secret.length < 16) { res.status(503).json(fail('Service not configured')); return; }
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!verifySignature(secret, raw, req.get('X-SePay-Signature'), req.get('X-SePay-Timestamp'))) { res.status(401).json(fail('Invalid signature')); return; }
  let body: Record<string, any>;
  try { body = JSON.parse(raw.toString('utf8')); } catch { res.status(400).json(fail('Invalid JSON')); return; }
  if (!valid(body as unknown) || (body.transferType === 'in' && body.transferAmount <= 0)) { res.status(400).json(fail('Invalid payload')); return; }
  let recorded;
  try {
    recorded = await recordPayment({
      provider: 'SEPAY',
      // The bank reference is shared with other observers of the same account; SePay's id is the fallback key.
      referenceNumber: typeof body.referenceCode === 'string' && body.referenceCode ? body.referenceCode : `SEPAY-${body.id}`,
      providerTransactionId: String(body.id), amount: body.transferAmount, transType: body.transferType === 'in' ? 'C' : 'D',
      content: body.content, bankAccount: body.accountNumber, transactionTime: parseVietnamTime(body.transactionDate),
      orderCode: typeof body.code === 'string' ? body.code.toUpperCase() : '', source: 'WEBHOOK',
    }, process.env.SEPAY_BANK_ACCOUNT || null);
  } catch {
    console.error(JSON.stringify({ event: 'sepay_webhook_failed' }));
    res.status(500).json(fail('Temporary error')); return; // SePay retries
  }
  if (!recorded.duplicate) console.log(JSON.stringify({ event: 'sepay_webhook', result: recorded.matchResult }));
  if (recorded.emailId) await enqueueFulfillment(recorded.emailId).catch(() => console.error(JSON.stringify({ event: 'fulfillment_publish_failed' })));
  res.status(200).json({ success: true });
});
