import { randomUUID } from 'crypto';
import type { Knex } from 'knex';

export const FULFILLMENT_RETRY_WINDOW_MS = 23 * 3_600_000; // stays inside Resend's 24h idempotency window

// Called inside the payment transaction: the email exists iff the order became PAID.
export async function insertFulfillmentEmail(trx: Knex.Transaction, orderId: string): Promise<string> {
  const id = randomUUID();
  await trx('store_order_email').insert({ id, order_id: orderId, kind: 'FULFILLMENT', expires_at: new Date(Date.now() + FULFILLMENT_RETRY_WINDOW_MS) });
  return id;
}
