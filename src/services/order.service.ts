import { createHash, randomBytes, randomUUID } from 'crypto';
import db from '../utils/db.util';
import { CartError, CartInput, priceCart } from './checkoutPricing.service';
import { enabledProviders } from './payments/registry';
import type { PaymentMethod, PaymentProvider } from './payments/types';
import { transition } from './orderState';
import { recordPayment } from './paymentRecord.service';
import { enqueueFulfillment } from './orderFulfillmentQueue.service';

export const ORDER_TTL_MS = 15 * 60_000;
export const MAX_ORDER_TOTAL = 99_999_999; // VietQR amount cap (VND)
const QR_STALE_MS = 60_000; // longer than the worst-case token+generate path (4 x 8s)
const CODE_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export class OrderError extends Error {
  constructor(public code: 'QR_UNAVAILABLE' | 'ORDER_IN_PROGRESS') { super(code); }
}

export type PublicOrder = {
  orderId: string; orderCode: string; amount: number; currency: 'VND'; status: string; qrCode: string | null;
  bank: { bankCode: string | null; bankName: string | null; bankAccount: string | null; accountName: string | null };
  transferContent: string; expiresAt: string; paymentMethod: PaymentMethod;
};

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export function newOrderCode(): string {
  const bytes = randomBytes(10);
  return 'LAH' + Array.from(bytes, b => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

// Checkout opens only when the user turned it on AND at least one payment method is fully configured.
export function checkoutEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.CHECKOUT_ENABLED === 'true' && enabledProviders(env).length > 0;
}

type OrderRow = Record<string, any>;
export function toPublicOrder(row: OrderRow): PublicOrder {
  return {
    orderId: row.id, orderCode: row.order_code, amount: Number(row.total), currency: 'VND', status: row.status, qrCode: row.qr_code ?? null,
    bank: { bankCode: row.bank_code ?? null, bankName: row.bank_name ?? null, bankAccount: row.bank_account ?? null, accountName: row.account_name ?? null },
    transferContent: row.transfer_content, expiresAt: new Date(row.expires_at).toISOString(), paymentMethod: row.payment_method ?? 'VIETQR',
  };
}

/** Optional checkout phone: blank → null, otherwise '+'? and 9-15 digits once separators are dropped; false when invalid. */
export function normalisePhone(value: unknown): string | null | false {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const compact = trimmed.replace(/[\s.()-]/g, '');
  return /^\+?[0-9]{9,15}$/.test(compact) ? compact : false;
}

export async function createOrder(
  input: { items: CartInput; customer: { email: string; fullName: string; phone?: string } }, idempotencyKey: string,
  provider: Pick<PaymentProvider, 'method' | 'createPayment'>,
): Promise<{ created: boolean; order: PublicOrder }> {
  const tokenHash = hashToken(idempotencyKey);
  const phone = normalisePhone(input.customer.phone);
  if (phone === false) throw new TypeError('Invalid phone');
  const inserted = await db.transaction(async trx => {
    const cart = await priceCart(input.items, trx);
    if (cart.requiresShipping) throw new CartError('PHYSICAL_NOT_SUPPORTED');
    if (cart.subtotal <= 0) throw new CartError('FREE_ORDER_NOT_SUPPORTED');
    if (cart.subtotal > MAX_ORDER_TOTAL) throw new CartError('AMOUNT_TOO_LARGE');
    const id = randomUUID();
    const code = newOrderCode();
    const rows = await trx('store_order').insert({
      id, order_code: code, status: 'PENDING_PAYMENT', customer_email: input.customer.email.toLowerCase(),
      customer_name: input.customer.fullName.trim(), total: cart.subtotal, status_token_hash: tokenHash, transfer_content: code,
      expires_at: new Date(Date.now() + ORDER_TTL_MS), payment_method: provider.method,
      // Column comes from 20261125170000_store_order_phone.sql; only written when the buyer gave a phone.
      ...(phone ? { customer_phone: phone } : {}),
    }).onConflict('status_token_hash').ignore().returning('id');
    if (!rows.length) return null; // Same Idempotency-Key already created an order.
    await trx('store_order_item').insert(cart.items.map(item => ({
      order_id: id, product_id: item.id, title: item.title, unit_price: item.price, quantity: item.quantity, line_total: item.lineTotal,
    })));
    return { id, code, total: cart.subtotal };
  });

  if (!inserted) {
    const existing = await db('store_order').where({ status_token_hash: tokenHash }).first();
    if (existing.status === 'PAYMENT_INIT_FAILED') throw new OrderError('QR_UNAVAILABLE');
    if (existing.status === 'PENDING_PAYMENT' && !existing.qr_code) {
      // The creating request died between insert and QR update: fail it so the customer can retry with a new key.
      if (Date.now() - new Date(existing.created_at).getTime() > QR_STALE_MS) {
        await db('store_order').where({ id: existing.id, status: 'PENDING_PAYMENT' }).whereNull('qr_code')
          .update({ status: 'PAYMENT_INIT_FAILED', review_reason: 'QR_NOT_CREATED', updated_at: new Date() });
        throw new OrderError('QR_UNAVAILABLE');
      }
      throw new OrderError('ORDER_IN_PROGRESS');
    }
    return { created: false, order: toPublicOrder(existing) };
  }

  // Network call happens after commit, never inside the DB transaction.
  let qr: Awaited<ReturnType<PaymentProvider['createPayment']>>;
  try {
    qr = await provider.createPayment({ orderCode: inserted.code, amount: inserted.total, content: inserted.code });
  } catch (error) {
    transition('PENDING_PAYMENT', 'PAYMENT_INIT_FAILED');
    const code = (error as { code?: string }).code ?? 'UNKNOWN';
    await db('store_order').where({ id: inserted.id, status: 'PENDING_PAYMENT' })
      .update({ status: 'PAYMENT_INIT_FAILED', review_reason: `${provider.method}_${code}`.slice(0, 64), updated_at: new Date() });
    console.error(JSON.stringify({ event: 'payment_create_failed', provider: provider.method, code }));
    throw new OrderError('QR_UNAVAILABLE');
  }
  const [row] = await db('store_order').where({ id: inserted.id, status: 'PENDING_PAYMENT' }).update({
    qr_code: qr.qrCode, qr_link: qr.qrLink, vietqr_transaction_ref_id: qr.providerRef, bank_code: qr.bankCode,
    bank_name: qr.bankName, bank_account: qr.bankAccount, account_name: qr.accountName, updated_at: new Date(),
  }).returning('*');
  if (!row) {
    // A concurrent retry already gave up on this order (60s stale rule): the customer must use the new attempt.
    console.error(JSON.stringify({ event: 'order_superseded_during_qr' }));
    throw new OrderError('QR_UNAVAILABLE');
  }
  return { created: true, order: toPublicOrder(row) };
}

export async function findOrderForToken(orderId: string, token: string): Promise<OrderRow | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId) || !token || token.length > 100) return null;
  return (await db('store_order').where({ id: orderId, status_token_hash: hashToken(token) }).first()) ?? null;
}

// Lazily expires unpaid orders; no cron needed.
export async function expireIfDue(row: OrderRow): Promise<OrderRow> {
  if (row.status !== 'PENDING_PAYMENT' || new Date(row.expires_at).getTime() > Date.now()) return row;
  transition('PENDING_PAYMENT', 'EXPIRED');
  const [updated] = await db('store_order').where({ id: row.id, status: 'PENDING_PAYMENT' })
    .update({ status: 'EXPIRED', updated_at: new Date() }).returning('*');
  return updated ?? (await db('store_order').where({ id: row.id }).first());
}

export function publicStatus(row: OrderRow) {
  return { status: row.status, expiresAt: new Date(row.expires_at).toISOString(), paidAt: row.paid_at ? new Date(row.paid_at).toISOString() : null };
}

export const RECONCILE_INTERVAL_MS = 30_000;

// Asks VietQR directly when the webhook may have been missed. Throttled per order; errors leave the order unchanged.
export async function reconcileOrder(orderId: string, provider: Pick<PaymentProvider, 'method' | 'findPaidTransactions'>, options: { force?: boolean } = {}): Promise<string> {
  const row = await db('store_order').where({ id: orderId }).first();
  if (!row) throw new Error('Order not found');
  if (!['PENDING_PAYMENT', 'EXPIRED'].includes(row.status)) return row.status;
  const claimed = await db('store_order').where({ id: orderId })
    .modify(q => { if (!options.force) q.where(b => b.whereNull('last_reconciled_at').orWhere('last_reconciled_at', '<', new Date(Date.now() - RECONCILE_INTERVAL_MS))); })
    .update({ last_reconciled_at: new Date() });
  if (!claimed) return row.status;
  let rows;
  try { rows = await provider.findPaidTransactions({ orderCode: row.order_code, createdAt: new Date(row.created_at) }); }
  catch (error) {
    console.error(JSON.stringify({ event: 'reconcile_failed', provider: provider.method, code: (error as { code?: string }).code ?? 'UNKNOWN' }));
    return row.status;
  }
  for (const paid of rows.filter(r => r.referenceNumber && Number.isSafeInteger(r.amount) && r.amount > 0)) {
    const recorded = await recordPayment({
      provider: provider.method, referenceNumber: paid.referenceNumber, providerTransactionId: paid.providerTransactionId, amount: paid.amount, transType: 'C',
      content: paid.content || row.order_code, bankAccount: null, transactionTime: paid.paidAt, orderCode: row.order_code, source: 'RECONCILE',
    }, null);
    if (recorded.emailId) await enqueueFulfillment(recorded.emailId).catch(() => console.error(JSON.stringify({ event: 'fulfillment_publish_failed' })));
  }
  return (await db('store_order').where({ id: orderId }).first()).status;
}

export function providerForOrder(row: OrderRow, env: NodeJS.ProcessEnv = process.env): PaymentProvider | null {
  const enabled = enabledProviders(env);
  return enabled.find(p => p.method === row.payment_method) ?? enabled[0] ?? null;
}
