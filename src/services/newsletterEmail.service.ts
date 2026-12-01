import { createHmac, timingSafeEqual } from 'node:crypto';

export function newsletterTokenSecret(): string {
  const value = process.env.NEWSLETTER_TOKEN_SECRET || '';
  if (!/^[A-Za-z0-9_-]{43}$/.test(value)) throw new Error('Newsletter token configuration unavailable');
  return value;
}

export function newsletterConfig() {
  const key = process.env.RESEND_API_KEY || '';
  const from = process.env.RESEND_FROM || '';
  if (process.env.NEWSLETTER_EMAIL_ENABLED !== 'true' || !key.startsWith('re_') ||
      !/^[^\r\n]*[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+>?$/.test(from)) {
    throw new Error('Newsletter email configuration unavailable');
  }
  const url = new URL(process.env.NEWSLETTER_PUBLIC_URL || '');
  const local = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
      (url.protocol !== 'https:' && !(process.env.NODE_ENV !== 'production' && local && url.protocol === 'http:'))) {
    throw new Error('Newsletter public URL must be a trusted website origin');
  }
  newsletterTokenSecret();
  return { key, from, publicUrl: url.origin };
}

type NewsletterToken = { id: string; purpose: 'confirm' | 'unsubscribe'; nonce?: string; expires?: number };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function signNewsletterToken(payload: NewsletterToken): string {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', newsletterTokenSecret()).update('v1.' + data).digest('base64url');
  return `v1.${data}.${signature}`;
}
export function readNewsletterToken(token: unknown, purpose: NewsletterToken['purpose']): NewsletterToken | null {
  if (typeof token !== 'string' || token.length > 512) return null;
  const parts = /^v1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!parts) return null;
  const signature = createHmac('sha256', newsletterTokenSecret()).update('v1.' + parts[1]).digest();
  const supplied = Buffer.from(parts[2], 'base64url');
  if (supplied.length !== signature.length || !timingSafeEqual(signature, supplied)) return null;
  try {
    const data = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (!uuid.test(data.id) || data.purpose !== purpose) return null;
    if (purpose === 'confirm' && (!uuid.test(data.nonce) || !Number.isSafeInteger(data.expires) || data.expires <= Date.now())) return null;
    return data;
  } catch { return null; }
}

export type EmailPayload = { from: string; to: string[]; subject: string; html: string; text: string; reply_to?: string };
export function confirmationEmail(id: string, email: string, nonce: string, expires: number): EmailPayload {
  const config = newsletterConfig();
  const confirm = config.publicUrl + '/newsletter/confirm#token=' + signNewsletterToken({ id, purpose: 'confirm', nonce, expires });
  const unsubscribe = config.publicUrl + '/newsletter/unsubscribe#token=' + signNewsletterToken({ id, purpose: 'unsubscribe' });
  // No user-supplied names/HTML; fixed content and server-generated, signed links only.
  return {
    from: config.from, to: [email], subject: 'Confirm your LAH newsletter subscription',
    text: `Confirm your LAH newsletter subscription\n\nYou requested LAH news by email. Open this link and select Confirm subscription within 24 hours:\n${confirm}\n\nIf you did not request this, ignore this email. You will not be subscribed without confirmation.\n\nCancel this request or unsubscribe:\n${unsubscribe}\n\nLAH — Lee Anh Huy`,
    html: `<div style="background:#f2f2f2;padding:32px 16px;color:#202020;font-family:Arial,sans-serif"><div style="max-width:560px;margin:auto;background:white;padding:32px"><p style="font-size:28px;font-weight:bold">LAH</p><h1 style="font-size:24px">Confirm your subscription</h1><p>You requested LAH news by email. Confirm within 24 hours to receive new releases and updates.</p><p style="margin:32px 0"><a href="${confirm}" style="background:#e4ff9c;color:#202020;padding:14px 20px;text-decoration:none;font-weight:bold">Confirm subscription</a></p><p>If you did not request this, ignore this email. You will not be subscribed without confirmation.</p><hr style="border:0;border-top:1px solid #ddd;margin:28px 0"><p><a href="${unsubscribe}" style="color:#202020">Cancel this request or unsubscribe</a></p><p>LAH — Lee Anh Huy</p></div></div>`,
  };
}

export class EmailSendError extends Error {
  constructor(public code: string, public retryable: boolean, public retryAfterMs = 0) { super(code); }
}
export async function sendResendEmail(payload: EmailPayload, id: string, fetcher: typeof fetch = fetch): Promise<string> {
  return postResendEmail(payload, newsletterConfig().key, `newsletter-confirm/${id}`, fetcher);
}
// Shared by newsletter and store emails; the stable idempotency key covers crash-after-accept.
export async function postResendEmail(payload: EmailPayload, key: string, idempotencyKey: string, fetcher: typeof fetch = fetch): Promise<string> {
  let response: Response;
  try {
    response = await fetcher('https://api.resend.com/emails', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(payload),
    });
  } catch { throw new EmailSendError('NETWORK_OR_TIMEOUT', true); }
  if (!response.ok) {
    const retrySeconds = Number(response.headers.get('retry-after')) || 0;
    throw new EmailSendError(`RESEND_HTTP_${response.status}`, response.status === 429 || response.status >= 500 || response.status === 409,
      Math.min(3_600_000, Math.max(0, retrySeconds * 1000)));
  }
  const data = await response.json().catch(() => null) as { id?: unknown } | null;
  if (typeof data?.id !== 'string' || !data.id || data.id.length > 128) throw new EmailSendError('INVALID_RESEND_RESPONSE', true);
  return data.id;
}
