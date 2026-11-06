import { randomUUID } from 'node:crypto';
import db from '../utils/db.util';
import { confirmationEmail, newsletterConfig, readNewsletterToken } from './newsletterEmail.service';
import { enqueueNewsletterEmail } from './newsletterQueue.service';

export async function requestNewsletterSignup(body: { email: string; firstName: string; lastName: string; country: string }, enqueue = enqueueNewsletterEmail) {
  newsletterConfig(); // Fail clearly, including for duplicates, when sending is not configured.
  await db.transaction(async trx => {
    const email = body.email.toLowerCase();
    await trx('newsletter_subscriber').insert({ id: randomUUID(), email, first_name: body.firstName,
      last_name: body.lastName, country: body.country, status: 'Pending', consent_version: 'newsletter-double-opt-in-v1',
    }).onConflict('email').ignore();
    const subscriber = await trx('newsletter_subscriber').where({ email }).forUpdate().first();
    // An unauthenticated repeat never changes personal data or reverses an unsubscribe.
    if (subscriber.status !== 'Pending') return;
    const now = Date.now();
    // Per-address cooldown persists across restarts/IP changes; prevents email bombing.
    if (subscriber.confirmation_requested_at && now - new Date(subscriber.confirmation_requested_at).getTime() < 3_600_000) return;
    const id = randomUUID();
    const expires = now + 24 * 3_600_000;
    await trx('newsletter_email').where({ subscriber_id: subscriber.id, status: 'Pending' }).update({ status: 'Cancelled', payload: {}, lease_id: null, lease_until: null });
    await trx('newsletter_email').insert({ id, subscriber_id: subscriber.id, payload: confirmationEmail(subscriber.id, email, id, expires),
      // Retries stop before Resend's 24-hour idempotency window, including after downtime.
      expires_at: new Date(now + 23 * 3_600_000),
    });
    await trx('newsletter_subscriber').where({ id: subscriber.id }).update({ confirmation_id: id,
      confirmation_expires_at: new Date(expires), confirmation_requested_at: new Date(now), consent_version: 'newsletter-double-opt-in-v1' });
    // Commit only after queue acceptance; failed publishing rolls back the cooldown.
    // Workers racing the commit retry missing rows. Rolled-back IDs never send.
    await enqueue(id);
  });
}

export async function applyNewsletterAction(action: 'confirm' | 'unsubscribe', token: unknown): Promise<boolean> {
  const claims = readNewsletterToken(token, action);
  if (!claims) return false;
  return db.transaction(async trx => {
    const subscriber = await trx('newsletter_subscriber').where({ id: claims.id }).forUpdate().first();
    if (!subscriber) return false;
    if (action === 'confirm') {
      if (subscriber.status === 'Unsubscribed' || subscriber.confirmation_id !== claims.nonce ||
          !subscriber.confirmation_expires_at || new Date(subscriber.confirmation_expires_at).getTime() <= Date.now()) return false;
      if (subscriber.status !== 'Active') await trx('newsletter_subscriber').where({ id: claims.id }).update({ status: 'Active', confirmed_at: new Date() });
    } else {
      if (subscriber.status !== 'Unsubscribed') await trx('newsletter_subscriber').where({ id: claims.id }).update({
        status: 'Unsubscribed', unsubscribed_at: new Date(), confirmation_id: null, confirmation_expires_at: null,
      });
    }
    await trx('newsletter_email').where({ subscriber_id: claims.id, status: 'Pending' }).update({ status: 'Cancelled', payload: {}, lease_id: null, lease_until: null });
    return true;
  });
}
