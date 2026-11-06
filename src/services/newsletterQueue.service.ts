import { QueueClient } from '@vercel/queue';
import db from '../utils/db.util';
import { dispatchNewsletterEmail } from './newsletterWorker.service';

const queue = new QueueClient({ region: 'syd1' });
const topic = 'lah-newsletter-confirmation';

export async function enqueueNewsletterEmail(jobId: string) {
  if (!process.env.VERCEL) return; // Standalone Node uses the DB polling worker.
  await queue.send(topic, { jobId }, {
    idempotencyKey: jobId, retentionSeconds: 24 * 3600, delaySeconds: 5,
  });
}

export class NewsletterRetry extends Error {
  constructor(public afterSeconds: number) { super('Newsletter delivery pending'); }
}

export async function consumeNewsletterEmail(message: unknown, createdAt: Date, dispatch = dispatchNewsletterEmail) {
  const jobId = (message as { jobId?: unknown } | null)?.jobId;
  if (typeof jobId !== 'string' || !/^[0-9a-f-]{36}$/i.test(jobId)) return;
  const job = await db('newsletter_email').where({ id: jobId }).first();
  if (!job) {
    // Queue acceptance precedes DB commit. Orphan messages must never send.
    if (Date.now() - createdAt.getTime() < 120_000) throw new NewsletterRetry(10);
    return;
  }
  if (job.status !== 'Pending') return;
  await dispatch(undefined, jobId);
  const remaining = await db('newsletter_email').where({ id: jobId, status: 'Pending' }).first();
  if (remaining) {
    const due = Math.max(new Date(remaining.next_attempt_at).getTime(), remaining.lease_until ? new Date(remaining.lease_until).getTime() : 0);
    throw new NewsletterRetry(Math.max(5, Math.ceil((due - Date.now()) / 1000)));
  }
}

export const newsletterQueueHandler = queue.handleNodeCallback(
  async (message, metadata) => consumeNewsletterEmail(message, metadata.createdAt),
  { retry: error => ({ afterSeconds: error instanceof NewsletterRetry ? error.afterSeconds : 60 }) },
);
