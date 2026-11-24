import { QueueClient } from '@vercel/queue';
import db from '../utils/db.util';
import { dispatchFulfillmentEmail } from './orderFulfillment.service';

const queue = new QueueClient({ region: 'syd1' });
const topic = 'lah-store-fulfillment';

// Called after the payment transaction commits. Standalone Node uses the DB polling worker instead.
const PUBLISH_TIMEOUT_MS = 3000; // the webhook must answer VietQR quickly
async function publish(emailId: string, idempotencyKey: string) {
  if (!process.env.VERCEL) return;
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      queue.send(topic, { emailId }, { idempotencyKey, retentionSeconds: 24 * 3600, delaySeconds: 2 }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Queue publish timeout')), PUBLISH_TIMEOUT_MS); }),
    ]);
  } finally { clearTimeout(timer); }
}
export async function enqueueFulfillment(emailId: string) { await publish(emailId, emailId); }
// Admin "resend": a fresh idempotency key so the queue does not drop it as a duplicate of the first publish.
export async function nudgeFulfillment(emailId: string) { await publish(emailId, `${emailId}:nudge:${Date.now()}`); }

// A paid order whose email is still Pending after 2 minutes most likely lost its queue message: publish again.
export async function republishStaleFulfillment(orderId: string, send: (emailId: string) => Promise<unknown> = id => publish(id, `${id}:${Math.floor(Date.now() / 120_000)}`)) {
  const now = new Date();
  const stale = await db('store_order_email').where({ order_id: orderId, status: 'Pending' }).where('created_at', '<', new Date(now.getTime() - 120_000))
    .andWhere(b => b.whereNull('lease_until').orWhere('lease_until', '<', now)).select('id');
  for (const row of stale) await send(row.id);
}

// Backstop for Vercel (daily cron): drain due Pending jobs, stopping before the 60s function limit.
export async function sweepFulfillment(dispatch: typeof dispatchFulfillmentEmail = dispatchFulfillmentEmail, max = 20,
  { budgetMs = 40_000, now = Date.now }: { budgetMs?: number; now?: () => number } = {}) {
  const result = { sent: 0, other: 0 };
  const started = now();
  for (let i = 0; i < max && now() - started < budgetMs; i++) {
    const outcome = await dispatch();
    if (outcome === 'idle') break;
    if (outcome === 'sent') result.sent++; else result.other++;
  }
  return result;
}

export class FulfillmentRetry extends Error {
  constructor(public afterSeconds: number) { super('Fulfillment pending'); }
}

export async function consumeFulfillment(message: unknown, createdAt: Date, dispatch = dispatchFulfillmentEmail) {
  const emailId = (message as { emailId?: unknown } | null)?.emailId;
  if (typeof emailId !== 'string' || !/^[0-9a-f-]{36}$/i.test(emailId)) return;
  const job = await db('store_order_email').where({ id: emailId }).first();
  if (!job) {
    if (Date.now() - createdAt.getTime() < 120_000) throw new FulfillmentRetry(10);
    return;
  }
  if (job.status !== 'Pending') return;
  await dispatch(undefined, emailId);
  const remaining = await db('store_order_email').where({ id: emailId, status: 'Pending' }).first();
  if (remaining) {
    const due = Math.max(new Date(remaining.next_attempt_at).getTime(), remaining.lease_until ? new Date(remaining.lease_until).getTime() : 0);
    throw new FulfillmentRetry(Math.max(5, Math.ceil((due - Date.now()) / 1000)));
  }
}

export const fulfillmentQueueHandler = queue.handleNodeCallback(
  async (message, metadata) => consumeFulfillment(message, metadata.createdAt),
  { retry: error => ({ afterSeconds: error instanceof FulfillmentRetry ? error.afterSeconds : 60 }) },
);
