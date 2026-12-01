import { randomUUID } from 'crypto';
import type { Knex } from 'knex';
import db from '../utils/db.util';
import { canTransition, OrderStatus } from './orderState';
import { insertFulfillmentEmail } from './orderFulfillment.service';

export type MatchResult = 'MATCHED' | 'SAME_PAYMENT' | 'AMOUNT_MISMATCH' | 'LATE' | 'ALREADY_PAID' | 'ORDER_CLOSED' | 'UNKNOWN_ORDER' | 'WRONG_ACCOUNT' | 'DEBIT_IGNORED';
export type IncomingPayment = {
  provider?: 'VIETQR' | 'SEPAY'; // defaults to VIETQR
  referenceNumber: string; providerTransactionId: string | null; amount: number; transType: 'C' | 'D'; content: string;
  bankAccount: string | null; transactionTime: Date | null; orderCode: string; source: 'WEBHOOK' | 'RECONCILE';
};
export type RecordedPayment = { id: string; matchResult: MatchResult; orderId: string | null; emailId: string | null; duplicate: boolean };

const ORDER_CODE = /LAH[0-9A-Z]{10}/;
const CLOCK_SKEW_MS = 5 * 60_000;

// VietQR does not document the unit: accept seconds or milliseconds; non-positive means unknown.
export function bankTimeToDate(value: unknown): Date | null {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date(n > 1e12 ? n : n * 1000);
}

// Bank time is trusted only when plausible for this order; otherwise the receive time is used, which can only make a payment later.
function paidAtFor(order: Record<string, any>, time: Date | null): number {
  const now = Date.now(), raw = time?.getTime();
  return raw !== undefined && raw >= new Date(order.created_at).getTime() - CLOCK_SKEW_MS && raw <= now + CLOCK_SKEW_MS ? raw : now;
}

function findOrderCode(orderCode: string, content: string): string | null {
  if (/^LAH[0-9A-Z]{10}$/.test(orderCode)) return orderCode;
  return ORDER_CODE.exec(content.toUpperCase())?.[0] ?? null;
}

// check-order and transaction-sync may identify one transfer with different references (undocumented by VietQR).
// The same amount, reported once by the other channel, close in time, is the payment we already matched — not a second one.
const SAME_PAYMENT_WINDOW_MS = 5 * 60_000;
async function isSamePaymentFromOtherSource(trx: Knex.Transaction, orderId: string, input: IncomingPayment): Promise<boolean> {
  const matched = await trx('payment_transaction').where({ order_id: orderId, match_result: 'MATCHED' }).first();
  // Another channel = another provider (shared MB account) or the same provider's other path (webhook vs reconcile).
  if (!matched || (matched.source === input.source && matched.provider === (input.provider ?? 'VIETQR')) || Number(matched.amount) !== input.amount) return false;
  if (await trx('payment_transaction').where({ order_id: orderId, match_result: 'SAME_PAYMENT' }).first()) return false;
  const a = matched.transaction_time ? new Date(matched.transaction_time).getTime() : null;
  const b = input.transactionTime?.getTime() ?? null;
  // Without both bank times, fall back to arrival times (VietQR retries within minutes).
  const gap = a !== null && b !== null ? Math.abs(a - b) : Math.abs(Date.now() - new Date(matched.received_at).getTime());
  return gap <= SAME_PAYMENT_WINDOW_MS;
}

async function moveOrder(trx: Knex.Transaction, order: Record<string, any>, to: OrderStatus, extra: Record<string, unknown> = {}) {
  if (!canTransition(order.status, to)) return;
  await trx('store_order').where({ id: order.id }).update({ status: to, updated_at: new Date(), ...extra });
}

// Records every incoming credit exactly once (by reference number) and moves the order. Money is never dropped:
// anything that is not a clean, on-time, exact match is stored and flagged for an admin.
export async function recordPayment(input: IncomingPayment, expectedAccount: string | null): Promise<RecordedPayment> {
  const provider = input.provider ?? 'VIETQR';
  return db.transaction(async trx => {
    await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?))', [`${provider}:${input.referenceNumber}`]);
    const existing = await trx('payment_transaction').where({ provider, reference_number: input.referenceNumber }).first();
    if (existing) return { id: existing.id, matchResult: existing.match_result, orderId: existing.order_id, emailId: null, duplicate: true };

    const code = findOrderCode(input.orderCode, input.content);
    const order = code ? await trx('store_order').where({ order_code: code }).forUpdate().first() : null;
    let matchResult: MatchResult;
    if (input.transType === 'D') matchResult = 'DEBIT_IGNORED';
    else if (expectedAccount && input.bankAccount && input.bankAccount !== expectedAccount) matchResult = 'WRONG_ACCOUNT';
    else if (!order) matchResult = 'UNKNOWN_ORDER';
    // A paid order under review (e.g. after a real second transfer) can still receive a late report of its first payment.
    else if ((['PAID', 'FULFILLED'].includes(order.status) || (order.status === 'NEEDS_REVIEW' && order.paid_at))
      && await isSamePaymentFromOtherSource(trx, order.id, input)) matchResult = 'SAME_PAYMENT';
    else if (['REFUNDED', 'CANCELLED', 'PAYMENT_INIT_FAILED'].includes(order.status)) matchResult = 'ORDER_CLOSED'; // money for an order that can no longer be paid
    else if (['PAID', 'FULFILLED', 'NEEDS_REVIEW'].includes(order.status)) matchResult = 'ALREADY_PAID';
    // Lateness uses the bank's transaction time when known, so a payment made just before expiry still counts.
    else if (paidAtFor(order, input.transactionTime) > new Date(order.expires_at).getTime()) matchResult = 'LATE';
    else if (Number(order.total) !== input.amount) matchResult = 'AMOUNT_MISMATCH';
    else matchResult = 'MATCHED';

    const linked = order && !['DEBIT_IGNORED', 'WRONG_ACCOUNT'].includes(matchResult) ? order.id : null;
    const id = randomUUID();
    await trx('payment_transaction').insert({
      id, provider, reference_number: input.referenceNumber, provider_transaction_id: input.providerTransactionId,
      order_id: linked, amount: input.amount, trans_type: input.transType, content: input.content.slice(0, 500),
      bank_account_last4: input.bankAccount ? input.bankAccount.slice(-4) : null, transaction_time: input.transactionTime,
      match_result: matchResult, source: input.source,
    });

    let emailId: string | null = null;
    if (matchResult === 'MATCHED') {
      await moveOrder(trx, order, 'PAID', { paid_at: new Date(), review_reason: null });
      emailId = await insertFulfillmentEmail(trx, order.id);
    } else if (linked && ['AMOUNT_MISMATCH', 'LATE', 'ALREADY_PAID'].includes(matchResult)) {
      await moveOrder(trx, order, 'NEEDS_REVIEW', { review_reason: matchResult });
    }
    return { id, matchResult, orderId: linked, emailId, duplicate: false };
  });
}
