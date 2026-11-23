import { QueueClient } from '@vercel/queue';
import db from '../utils/db.util';
import { dispatchFulfillmentEmail } from './orderFulfillment.service';

const queue = new QueueClient({ region: 'syd1' });
const topic = 'lah-store-fulfillment';

// Called after the payment transaction commits. Standalone Node uses the DB polling worker instead.
export async function enqueueFulfillment(emailId: string) {
  if (!process.env.VERCEL) return;
  await queue.send(topic, { emailId }, { idempotencyKey: emailId, retentionSeconds: 24 * 3600, delaySeconds: 2 });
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
