import { randomUUID } from 'node:crypto';
import db from '../utils/db.util';
import { EmailPayload, EmailSendError, newsletterConfig, sendResendEmail } from './newsletterEmail.service';

type Sender = (payload: EmailPayload, id: string) => Promise<string>;
export async function dispatchNewsletterEmail(send: Sender = sendResendEmail, jobId?: string): Promise<string> {
  newsletterConfig();
  const job = await db.transaction(async trx => {
    const now = new Date();
    const row = await trx('newsletter_email').where({ status: 'Pending' }).where('next_attempt_at', '<=', now)
      .andWhere(builder => builder.whereNull('lease_until').orWhere('lease_until', '<=', now))
      .modify(query => { if (jobId) query.where({ id: jobId }); })
      .orderBy('next_attempt_at').forUpdate().skipLocked().first();
    if (!row) return null;
    const subscriber = await trx('newsletter_subscriber').where({ id: row.subscriber_id }).first();
    if (new Date(row.expires_at).getTime() <= Date.now() || row.attempts >= 6 ||
        subscriber?.status !== 'Pending' || subscriber.confirmation_id !== row.id) {
      await trx('newsletter_email').where({ id: row.id }).update({ status: 'Cancelled', payload: {}, error_code: 'EXPIRED_OR_SUPERSEDED', lease_id: null, lease_until: null });
      return null;
    }
    const lease = randomUUID();
    await trx('newsletter_email').where({ id: row.id }).update({ lease_id: lease, lease_until: new Date(Date.now() + 120_000), attempts: row.attempts + 1 });
    return { ...row, lease_id: lease, attempts: row.attempts + 1 };
  });
  if (!job) return 'idle';
  // Network I/O happens outside the DB transaction. A lease prevents concurrent sends;
  // Resend's stable idempotency key covers a crash after acceptance but before DB ack.
  try {
    const providerId = await send(job.payload, job.id);
    await db('newsletter_email').where({ id: job.id, lease_id: job.lease_id, status: 'Pending' }).update({
      status: 'Sent', provider_id: providerId, sent_at: new Date(), payload: {}, error_code: null, lease_id: null, lease_until: null,
    });
    return 'sent';
  } catch (error) {
    const failure = error instanceof EmailSendError ? error : new EmailSendError('DELIVERY_UNAVAILABLE', true);
    const delay = Math.max(failure.retryAfterMs, Math.min(3_600_000, 60_000 * 5 ** (job.attempts - 1)));
    const retry = failure.retryable && job.attempts < 6 && Date.now() + delay < new Date(job.expires_at).getTime();
    await db('newsletter_email').where({ id: job.id, lease_id: job.lease_id, status: 'Pending' }).update({
      status: retry ? 'Pending' : 'Failed', error_code: failure.code, lease_id: null, lease_until: null,
      next_attempt_at: new Date(Date.now() + delay), ...(!retry ? { payload: {} } : {}),
    });
    return retry ? 'retry' : 'failed';
  }
}

export function startNewsletterWorker(): () => void {
  if (process.env.VERCEL || process.env.NEWSLETTER_EMAIL_ENABLED !== 'true') return () => {};
  newsletterConfig();
  let busy = false;
  let stopped = false;
  const tick = async () => {
    if (busy || stopped) return;
    busy = true;
    try { await dispatchNewsletterEmail(); }
    catch { console.error('Newsletter worker unavailable; will retry.'); } // Never log provider bodies, recipients, tokens or secrets.
    finally { busy = false; }
  };
  const timer = setInterval(() => { void tick(); }, 2000);
  timer.unref();
  void tick();
  return () => { stopped = true; clearInterval(timer); };
}
