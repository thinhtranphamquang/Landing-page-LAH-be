import Ajv from 'ajv';
import { RequestHandler } from 'express';
import { PARTNER_JWT_MIN_SECRET_LENGTH, verifyPartnerJwt } from '../utils/partnerJwt.util';
import { recordPayment, RecordedPayment } from './paymentRecord.service';

export type VietqrSyncResponse = { error: boolean; errorReason: string | null; toastMessage: string; object: { reftransactionid: string } | null };
const fail = (reason: string, toast: string): VietqrSyncResponse => ({ error: true, errorReason: reason, toastMessage: toast, object: null });

const valid = new Ajv().compile({ type: 'object', required: ['bankaccount', 'amount', 'transType', 'content', 'transactionid', 'transactiontime', 'referencenumber', 'orderId'], properties: {
  bankaccount: { type: 'string', minLength: 1, maxLength: 40 },
  amount: { anyOf: [{ type: 'integer', minimum: 1, maximum: 9007199254740991 }, { type: 'string', pattern: '^[1-9][0-9]{0,14}$' }] },
  transType: { enum: ['C', 'D'] }, content: { type: 'string', maxLength: 1000 }, transactionid: { type: 'string', maxLength: 100 },
  transactiontime: { anyOf: [{ type: 'integer', minimum: 0 }, { type: 'string', pattern: '^[0-9]{1,15}$' }] },
  referencenumber: { type: 'string', minLength: 1, maxLength: 100 }, orderId: { type: 'string', maxLength: 100 },
} });

export const requirePartnerToken: RequestHandler = (req, res, next) => {
  const secret = process.env.VIETQR_PARTNER_JWT_SECRET || '';
  if (secret.length < PARTNER_JWT_MIN_SECRET_LENGTH) { res.status(503).json(fail('SERVICE_NOT_CONFIGURED', 'Service unavailable')); return; }
  const match = /^Bearer ([A-Za-z0-9_.-]+)$/.exec(req.get('Authorization') || '');
  if (!match) { res.status(401).json(fail('INVALID_AUTH_HEADER', 'Unauthorized')); return; }
  if (!verifyPartnerJwt(secret, match[1], Math.floor(Date.now() / 1000))) { res.status(401).json(fail('INVALID_TOKEN', 'Unauthorized')); return; }
  next();
};

type Hooks = { afterCommit?: (recorded: RecordedPayment) => Promise<void> };
export function transactionSyncHandler(hooks: Hooks = {}): RequestHandler {
  return async (req, res) => {
    const body = req.body;
    if (!valid(body)) { res.status(400).json(fail('INVALID_PAYLOAD', 'Invalid transaction')); return; }
    let recorded: RecordedPayment;
    try {
      const time = Number(body.transactiontime);
      recorded = await recordPayment({
        referenceNumber: body.referencenumber, providerTransactionId: body.transactionid || null, amount: Number(body.amount),
        transType: body.transType, content: body.content, bankAccount: body.bankaccount, orderCode: body.orderId,
        transactionTime: time > 0 ? new Date(time) : null, source: 'WEBHOOK',
      }, process.env.VIETQR_BANK_ACCOUNT || null);
    } catch {
      // Not recorded: VietQR retries this error.
      console.error(JSON.stringify({ event: 'vietqr_sync_failed' }));
      res.status(500).json(fail('TRANSACTION_FAILED', 'Transaction failed')); return;
    }
    if (!recorded.duplicate) console.log(JSON.stringify({ event: 'vietqr_sync', result: recorded.matchResult }));
    // Publishing is best-effort; the DB outbox row is the source of truth.
    if (hooks.afterCommit) await hooks.afterCommit(recorded).catch(() => console.error(JSON.stringify({ event: 'fulfillment_publish_failed' })));
    res.json({ error: false, errorReason: null, toastMessage: '', object: { reftransactionid: recorded.id } } satisfies VietqrSyncResponse);
  };
}
