import { createHash, randomBytes, randomUUID } from 'crypto';
import type { Knex } from 'knex';
import db from '../utils/db.util';
import { EmailPayload, EmailSendError, postResendEmail } from './newsletterEmail.service';
import { canTransition } from './orderState';

export const FULFILLMENT_RETRY_WINDOW_MS = 23 * 3_600_000; // stays inside Resend's 24h idempotency window
export const DOWNLOAD_TTL_MS = 30 * 24 * 3_600_000;
export const MAX_DOWNLOADS = 5;
const MAX_ATTEMPTS = 6;
// Published on the storefront (footer, checkout, Refunds & Support page); replies to order emails go here.
export const STORE_SUPPORT_EMAIL = 'huytackebong2004@gmail.com';
export const REFUND_POLICY_URL = 'https://www.leeanhhuy.com/refund-policy';

// Called inside the payment transaction: the email exists iff the order became PAID.
export async function insertFulfillmentEmail(trx: Knex.Transaction, orderId: string): Promise<string> {
  const id = randomUUID();
  await trx('store_order_email').insert({ id, order_id: orderId, kind: 'FULFILLMENT', expires_at: new Date(Date.now() + FULFILLMENT_RETRY_WINDOW_MS) });
  return id;
}

export function storeEmailConfig() {
  const key = process.env.RESEND_API_KEY || '';
  const from = process.env.RESEND_FROM || '';
  if (!key.startsWith('re_') || !/^[^\r\n]*[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+>?$/.test(from)) throw new Error('Store email configuration unavailable');
  const url = new URL(process.env.PUBLIC_API_URL || '');
  const local = ['localhost', '127.0.0.1'].includes(url.hostname) && process.env.NODE_ENV !== 'production' && url.protocol === 'http:';
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' || (url.protocol !== 'https:' && !local)) {
    throw new Error('PUBLIC_API_URL must be the API origin');
  }
  return { key, from, apiUrl: url.origin };
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const vnd = (amount: number) => `${amount.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')} VND`;

export type FulfillmentEmailInput = {
  orderCode: string; customerName: string; customerEmail: string; total: number;
  items: Array<{ title: string; quantity: number; lineTotal: number; downloadUrl: string | null; youtubeUrl: string | null }>;
};
export function buildFulfillmentEmail(input: FulfillmentEmailInput, config: { from: string }): EmailPayload {
  const lines = input.items.map(item => [
    `- ${item.title} x${item.quantity}: ${vnd(item.lineTotal)}`,
    item.downloadUrl ? `  Download (30 days, up to ${MAX_DOWNLOADS} times): ${item.downloadUrl}` : '  Our team will deliver this item to you by email.',
    ...(item.youtubeUrl ? [`  Video: ${item.youtubeUrl}`] : []),
  ].join('\n')).join('\n');
  const rows = input.items.map(item => `<tr><td style="padding:12px 0;border-bottom:1px solid #ddd"><strong>${escapeHtml(item.title)}</strong> &times; ${item.quantity}<br>`
    + (item.downloadUrl ? `<a href="${escapeHtml(item.downloadUrl)}" style="color:#202020;font-weight:bold">Download PDF</a> <span style="color:#666">(30 days, up to ${MAX_DOWNLOADS} times)</span>` : '<span style="color:#666">Our team will deliver this item to you by email.</span>')
    + (item.youtubeUrl ? `<br><a href="${escapeHtml(item.youtubeUrl)}" style="color:#202020">Watch video</a>` : '')
    + `</td><td style="padding:12px 0;border-bottom:1px solid #ddd;text-align:right">${vnd(item.lineTotal)}</td></tr>`).join('');
  return {
    from: config.from, to: [input.customerEmail], reply_to: STORE_SUPPORT_EMAIL, subject: `Your LAH order ${input.orderCode}`,
    text: `Thank you, ${input.customerName}.\n\nWe received your payment for order ${input.orderCode}.\n\n${lines}\n\nTotal: ${vnd(input.total)}\n\nKeep this email: the links are personal.\n\nNeed help? Reply to this email or write to ${STORE_SUPPORT_EMAIL} within 7 days of payment, with your order code ${input.orderCode}. Refunds & Support: ${REFUND_POLICY_URL}\n\nLAH — Lee Anh Huy`,
    html: `<div style="background:#f2f2f2;padding:32px 16px;color:#202020;font-family:Arial,sans-serif"><div style="max-width:560px;margin:auto;background:white;padding:32px"><p style="font-size:28px;font-weight:bold">LAH</p><h1 style="font-size:24px">Thank you, ${escapeHtml(input.customerName)}</h1><p>We received your payment for order <strong>${escapeHtml(input.orderCode)}</strong>.</p><table style="width:100%;border-collapse:collapse">${rows}<tr><td style="padding:12px 0"><strong>Total</strong></td><td style="padding:12px 0;text-align:right"><strong>${vnd(input.total)}</strong></td></tr></table><p>Keep this email: the links are personal.</p><p>Need help? Reply to this email or write to <a href="mailto:${STORE_SUPPORT_EMAIL}" style="color:#202020">${STORE_SUPPORT_EMAIL}</a> within 7 days of payment, with your order code <strong>${escapeHtml(input.orderCode)}</strong>. <a href="${REFUND_POLICY_URL}" style="color:#202020">Refunds &amp; Support</a></p><p>LAH — Lee Anh Huy</p></div></div>`,
  };
}

// First lease only: create download tokens and freeze the email, so retries resend identical links.
async function prepare(trx: Knex.Transaction, job: Record<string, any>, order: Record<string, any>): Promise<EmailPayload> {
  const config = storeEmailConfig();
  const items = await trx('store_order_item as i').leftJoin('product_digital_asset as a', 'a.product_id', 'i.product_id')
    .where('i.order_id', order.id).select('i.product_id', 'i.title', 'i.quantity', 'i.line_total', 'a.file_path', 'a.youtube_url').orderBy('i.title');
  const prepared = [];
  for (const item of items) {
    let downloadUrl: string | null = null;
    if (item.file_path) {
      const token = randomBytes(32).toString('base64url');
      await trx('store_download').insert({ id: randomUUID(), order_id: order.id, product_id: item.product_id, token_hash: createHash('sha256').update(token).digest('hex'),
        expires_at: new Date(Date.now() + DOWNLOAD_TTL_MS), max_downloads: MAX_DOWNLOADS });
      downloadUrl = `${config.apiUrl}/api/downloads/${token}`;
    }
    prepared.push({ title: item.title, quantity: item.quantity, lineTotal: Number(item.line_total), downloadUrl, youtubeUrl: item.youtube_url ?? null });
  }
  const payload = buildFulfillmentEmail({ orderCode: order.order_code, customerName: order.customer_name, customerEmail: order.customer_email, total: Number(order.total), items: prepared }, config);
  await trx('store_order_email').where({ id: job.id }).update({ payload });
  return payload;
}

export async function sendStoreEmail(payload: EmailPayload, id: string): Promise<string> {
  return postResendEmail(payload, storeEmailConfig().key, `store-order-email/${id}`);
}

type Sender = (payload: EmailPayload, id: string) => Promise<string>;
export async function dispatchFulfillmentEmail(send: Sender = sendStoreEmail, jobId?: string): Promise<'idle' | 'sent' | 'retry' | 'failed'> {
  const job = await db.transaction(async trx => {
    // Compare with the DB clock: next_attempt_at defaults to the DB's now(), and app/DB clocks can differ by a few ms.
    const row = await trx('store_order_email').where({ status: 'Pending' }).where('next_attempt_at', '<=', trx.fn.now())
      .andWhere(b => b.whereNull('lease_until').orWhere('lease_until', '<=', trx.fn.now()))
      .modify(q => { if (jobId) q.where({ id: jobId }); })
      .orderBy('next_attempt_at').forUpdate().skipLocked().first();
    if (!row) return null;
    const order = await trx('store_order').where({ id: row.order_id }).first();
    const deliverable = order && order.paid_at && ['PAID', 'FULFILLED', 'NEEDS_REVIEW'].includes(order.status);
    if (!deliverable) {
      await trx('store_order_email').where({ id: row.id }).update({ status: 'Cancelled', payload: {}, error_code: 'ORDER_NOT_PAID', lease_id: null, lease_until: null });
      return null;
    }
    // A paid customer must never silently lose delivery: exhausted jobs end Failed (visible in Admin), never Cancelled.
    if (row.attempts >= MAX_ATTEMPTS) {
      await trx('store_order_email').where({ id: row.id }).update({ status: 'Failed', error_code: row.error_code ?? 'MAX_ATTEMPTS', lease_id: null, lease_until: null });
      return 'failed' as const;
    }
    // Past the retry window but never delivered (e.g. lost queue message, daily cron): renew instead of cancelling.
    let expiresAt = new Date(row.expires_at);
    if (expiresAt.getTime() <= Date.now()) {
      expiresAt = new Date(Date.now() + FULFILLMENT_RETRY_WINDOW_MS);
      await trx('store_order_email').where({ id: row.id }).update({ expires_at: expiresAt });
    }
    let payload = row.payload && Object.keys(row.payload).length ? row.payload : null;
    if (!payload) {
      let configured = true;
      try { storeEmailConfig(); } catch { configured = false; }
      try {
        if (!configured) throw new Error('Store email configuration unavailable');
        payload = await trx.transaction(savepoint => prepare(savepoint, row, order)); // savepoint: a failure leaves no tokens behind
      } catch {
        const attempts = row.attempts + 1;
        const failed = attempts >= MAX_ATTEMPTS;
        await trx('store_order_email').where({ id: row.id }).update({
          attempts, status: failed ? 'Failed' : 'Pending', error_code: configured ? 'PREPARE_FAILED' : 'EMAIL_CONFIG_UNAVAILABLE',
          next_attempt_at: new Date(Date.now() + Math.min(3_600_000, 60_000 * 5 ** (attempts - 1))), lease_id: null, lease_until: null,
        });
        console.error(JSON.stringify({ event: 'fulfillment_prepare_failed', configured }));
        return failed ? 'failed' as const : 'retry' as const;
      }
    }
    const lease = randomUUID();
    await trx('store_order_email').where({ id: row.id }).update({ lease_id: lease, lease_until: new Date(Date.now() + 120_000), attempts: row.attempts + 1 });
    return { ...row, payload, expires_at: expiresAt, lease_id: lease, attempts: row.attempts + 1 };
  });
  if (!job) return 'idle';
  if (typeof job === 'string') return job as 'failed' | 'retry';
  try {
    const providerId = await send(job.payload, job.id);
    await db.transaction(async trx => {
      await trx('store_order_email').where({ id: job.id, lease_id: job.lease_id, status: 'Pending' }).update({
        status: 'Sent', provider_id: providerId, sent_at: new Date(), payload: {}, error_code: null, lease_id: null, lease_until: null,
      });
      const order = await trx('store_order').where({ id: job.order_id }).forUpdate().first();
      // Only a plain PAID order completes here. An order flagged NEEDS_REVIEW (e.g. paid twice) keeps its flag until
      // an admin resolves it; the delivery is still recorded, and resolve→PAID then lands on FULFILLED.
      if (order.status === 'PAID' && canTransition(order.status, 'FULFILLED')) await trx('store_order').where({ id: order.id }).update({ status: 'FULFILLED', fulfilled_at: new Date(), updated_at: new Date() });
      else if (order.status === 'NEEDS_REVIEW' && !order.fulfilled_at) await trx('store_order').where({ id: order.id }).update({ fulfilled_at: new Date(), updated_at: new Date() });
    });
    return 'sent';
  } catch (error) {
    const failure = error instanceof EmailSendError ? error : new EmailSendError('DELIVERY_UNAVAILABLE', true);
    const delay = Math.max(failure.retryAfterMs, Math.min(3_600_000, 60_000 * 5 ** (job.attempts - 1)));
    const retry = failure.retryable && job.attempts < MAX_ATTEMPTS && Date.now() + delay < new Date(job.expires_at).getTime();
    await db('store_order_email').where({ id: job.id, lease_id: job.lease_id, status: 'Pending' }).update({
      status: retry ? 'Pending' : 'Failed', error_code: failure.code, lease_id: null, lease_until: null, next_attempt_at: new Date(Date.now() + delay),
    });
    return retry ? 'retry' : 'failed';
  }
}

export function startFulfillmentWorker(): () => void {
  if (process.env.VERCEL || process.env.CHECKOUT_ENABLED !== 'true') return () => {};
  let busy = false, stopped = false;
  const tick = async () => {
    if (busy || stopped) return;
    busy = true;
    try { await dispatchFulfillmentEmail(); }
    catch { console.error('Store fulfillment worker unavailable; will retry.'); } // never log recipients, links or secrets
    finally { busy = false; }
  };
  const timer = setInterval(() => { void tick(); }, 5000);
  timer.unref();
  void tick();
  return () => { stopped = true; clearInterval(timer); };
}
