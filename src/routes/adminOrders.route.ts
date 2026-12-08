import { Router } from 'express';
import Ajv from 'ajv';
import { requireAdmin } from '../middlewares/authGuard.mdw';
import db from '../utils/db.util';
import { canTransition } from '../services/orderState';
import { providerForOrder, reconcileOrder } from '../services/order.service';
import { insertFulfillmentEmail } from '../services/orderFulfillment.service';
import { enqueueFulfillment, nudgeFulfillment } from '../services/orderFulfillmentQueue.service';
import { EMAIL_BOUNCED_REASON } from './resendWebhook.route';

const STATUSES = ['PENDING_PAYMENT', 'PAYMENT_INIT_FAILED', 'EXPIRED', 'PAID', 'FULFILLED', 'NEEDS_REVIEW', 'REFUNDED', 'CANCELLED'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE_SIZE = 50;
const validResolve = new Ajv().compile({ type: 'object', additionalProperties: false, required: ['to', 'note'], properties: {
  to: { enum: ['PAID', 'REFUNDED', 'CANCELLED'] }, note: { type: 'string', minLength: 3, maxLength: 500 },
} });
const validEmailChange = new Ajv().compile({ type: 'object', additionalProperties: false, required: ['email', 'note'], properties: {
  email: { type: 'string', maxLength: 254, pattern: '^[^\\s@<>]+@[^\\s@<>]+\\.[^\\s@<>]+$' }, note: { type: 'string', minLength: 3, maxLength: 300 },
} });
const maskEmail = (value: string) => value.replace(/^(.)[^@]*(@.*)$/, '$1***$2');
const iso = (value: unknown) => (value ? new Date(value as string).toISOString() : null);
const summary = (o: Record<string, any>) => ({ id: o.id, orderCode: o.order_code, status: o.status, customerEmail: o.customer_email, customerName: o.customer_name,
  customerPhone: o.customer_phone ?? null, total: Number(o.total), createdAt: iso(o.created_at), paidAt: iso(o.paid_at), reviewReason: o.review_reason ?? null, paymentMethod: o.payment_method ?? 'VIETQR' });
const transaction = (t: Record<string, any>) => ({ id: t.id, provider: t.provider, referenceNumber: t.reference_number, orderId: t.order_id, amount: Number(t.amount), transType: t.trans_type,
  content: t.content, bankAccountLast4: t.bank_account_last4, matchResult: t.match_result, source: t.source, transactionTime: iso(t.transaction_time), receivedAt: iso(t.received_at) });

export const adminOrdersRouter = Router();
adminOrdersRouter.use(requireAdmin);
adminOrdersRouter.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

adminOrdersRouter.get('/', async (req, res) => {
  const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : null;
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
  const page = Math.max(1, Math.min(1000, Number.parseInt(String(req.query.page ?? '1'), 10) || 1));
  if (status && !STATUSES.includes(status)) { res.status(400).json({ code: 'INVALID_FILTER' }); return; }
  try {
    const rows = await db('store_order').modify(query => {
      if (status) query.where({ status });
      if (q) query.where(b => b.whereILike('order_code', `%${q.replace(/[%_\\]/g, '\\$&')}%`).orWhereILike('customer_email', `%${q.replace(/[%_\\]/g, '\\$&')}%`));
    }).orderBy('created_at', 'desc').limit(PAGE_SIZE + 1).offset((page - 1) * PAGE_SIZE);
    res.json({ items: rows.slice(0, PAGE_SIZE).map(summary), page, hasMore: rows.length > PAGE_SIZE });
  } catch { res.status(503).json({ code: 'ORDERS_UNAVAILABLE' }); }
});

// Money that arrived but is not tied to a payable order. Declared before '/:id'.
adminOrdersRouter.get('/transactions', async (_req, res) => {
  try {
    const rows = await db('payment_transaction').whereNot({ match_result: 'MATCHED' }).whereNotIn('match_result', ['DEBIT_IGNORED', 'SAME_PAYMENT'])
      .orderBy('received_at', 'desc').limit(200);
    res.json({ items: rows.map(transaction) });
  } catch { res.status(503).json({ code: 'ORDERS_UNAVAILABLE' }); }
});

adminOrdersRouter.get('/:id', async (req, res) => {
  if (!UUID.test(req.params.id)) { res.status(404).json({ code: 'ORDER_NOT_FOUND' }); return; }
  try {
    const order = await db('store_order').where({ id: req.params.id }).first();
    if (!order) { res.status(404).json({ code: 'ORDER_NOT_FOUND' }); return; }
    const [items, transactions, emails] = await Promise.all([
      db('store_order_item').where({ order_id: order.id }).orderBy('title'),
      db('payment_transaction').where({ order_id: order.id }).orderBy('received_at'),
      db('store_order_email').where({ order_id: order.id }).orderBy('created_at').select('id', 'status', 'attempts', 'error_code', 'created_at', 'sent_at'),
    ]);
    res.json({
      order: { ...summary(order), expiresAt: iso(order.expires_at), fulfilledAt: iso(order.fulfilled_at), transferContent: order.transfer_content },
      items: items.map(i => ({ productId: i.product_id, title: i.title, unitPrice: Number(i.unit_price), quantity: i.quantity, lineTotal: Number(i.line_total) })),
      transactions: transactions.map(transaction),
      emails: emails.map(e => ({ id: e.id, status: e.status, attempts: e.attempts, errorCode: e.error_code, createdAt: iso(e.created_at), sentAt: iso(e.sent_at) })),
    });
  } catch { res.status(503).json({ code: 'ORDERS_UNAVAILABLE' }); }
});

adminOrdersRouter.post('/:id/reconcile', async (req, res) => {
  if (!UUID.test(req.params.id)) { res.status(404).json({ code: 'ORDER_NOT_FOUND' }); return; }
  try {
    const order = await db('store_order').where({ id: req.params.id }).first();
    if (!order) { res.status(404).json({ code: 'ORDER_NOT_FOUND' }); return; }
    const client = providerForOrder(order);
    if (!client) { res.status(503).json({ code: 'PAYMENT_PROVIDER_NOT_CONFIGURED', message: 'Chưa cấu hình cổng thanh toán nào.' }); return; }
    res.json({ status: await reconcileOrder(req.params.id, client, { force: true }) });
  } catch { res.status(503).json({ code: 'RECONCILE_UNAVAILABLE' }); }
});

adminOrdersRouter.post('/:id/resend-email', async (req, res) => {
  if (!UUID.test(req.params.id)) { res.status(404).json({ code: 'ORDER_NOT_FOUND' }); return; }
  try {
    const emailId = await db.transaction(async trx => {
      const order = await trx('store_order').where({ id: req.params.id }).forUpdate().first();
      if (!order) return 'missing';
      if (!order.paid_at || !['PAID', 'FULFILLED', 'NEEDS_REVIEW'].includes(order.status)) return 'unpaid';
      // A pending email (possibly being sent right now) is nudged, never cancelled: cancelling an in-flight send
      // and queuing a new one would email the customer twice with different links.
      const pending = await trx('store_order_email').where({ order_id: order.id, status: 'Pending' }).orderBy('created_at').first();
      if (pending) {
        await trx('store_order_email').where({ id: pending.id }).update({ next_attempt_at: trx.fn.now() });
        return pending.id as string;
      }
      return insertFulfillmentEmail(trx, order.id);
    });
    if (emailId === 'missing') { res.status(404).json({ code: 'ORDER_NOT_FOUND' }); return; }
    if (emailId === 'unpaid') { res.status(409).json({ code: 'ORDER_NOT_PAID', message: 'Chỉ gửi lại email cho đơn đã thanh toán.' }); return; }
    await nudgeFulfillment(emailId).catch(() => {});
    res.status(202).json({ queued: true });
  } catch { res.status(503).json({ code: 'ORDERS_UNAVAILABLE' }); }
});

// Fix a mistyped or bounced delivery address, then resend. Links already emailed to the old address are revoked,
// because that address may belong to someone else.
adminOrdersRouter.post('/:id/customer-email', async (req, res) => {
  if (!UUID.test(req.params.id)) { res.status(404).json({ code: 'ORDER_NOT_FOUND' }); return; }
  if (typeof req.body?.email === 'string') req.body.email = req.body.email.trim(); // pasted addresses often carry spaces
  if (!validEmailChange(req.body)) { res.status(400).json({ code: 'INVALID_EMAIL', message: 'Nhập email hợp lệ và ghi chú (ít nhất 3 ký tự).' }); return; }
  const email = (req.body.email as string).trim();
  const note = (req.body.note as string).trim();
  try {
    const result = await db.transaction(async trx => {
      const order = await trx('store_order').where({ id: req.params.id }).forUpdate().first();
      if (!order) return { code: 404 } as const;
      if (!order.paid_at || !['PAID', 'FULFILLED', 'NEEDS_REVIEW'].includes(order.status)) return { code: 409, error: 'ORDER_NOT_PAID' } as const;
      if (email.toLowerCase() === String(order.customer_email).toLowerCase()) return { code: 409, error: 'SAME_EMAIL' } as const;
      // A pending job may already hold a frozen payload for the old address (or be mid-send): never race it.
      if (await trx('store_order_email').where({ order_id: order.id, status: 'Pending' }).first()) return { code: 409, error: 'EMAIL_IN_PROGRESS' } as const;
      await trx('store_download').where({ order_id: order.id }).where('expires_at', '>', trx.fn.now()).update({ expires_at: trx.fn.now() });
      const audit = `Email ${maskEmail(order.customer_email)} → ${maskEmail(email)} by ${res.locals.adminUser.email}: ${note}`.slice(0, 600);
      // Clearing a bounce flag puts the order back on the normal path: the new email completes it as FULFILLED.
      const bounced = order.status === 'NEEDS_REVIEW' && order.review_reason === EMAIL_BOUNCED_REASON && canTransition(order.status, 'PAID');
      await trx('store_order').where({ id: order.id }).update({
        customer_email: email, updated_at: new Date(),
        ...(bounced ? { status: 'PAID', review_reason: audit } : order.status === 'NEEDS_REVIEW' ? {} : { review_reason: audit }),
      });
      return { code: 200, emailId: await insertFulfillmentEmail(trx, order.id) } as const;
    });
    if (result.code === 404) { res.status(404).json({ code: 'ORDER_NOT_FOUND' }); return; }
    if (result.code === 409) {
      const message = { ORDER_NOT_PAID: 'Chỉ đổi email cho đơn đã thanh toán.', SAME_EMAIL: 'Email mới trùng email hiện tại.', EMAIL_IN_PROGRESS: 'Email giao hàng đang được gửi. Thử lại sau ít phút.' }[result.error];
      res.status(409).json({ code: result.error, message }); return;
    }
    await enqueueFulfillment(result.emailId).catch(() => {});
    res.status(202).json({ queued: true });
  } catch { res.status(503).json({ code: 'ORDERS_UNAVAILABLE' }); }
});

adminOrdersRouter.post('/:id/resolve', async (req, res) => {
  if (!UUID.test(req.params.id)) { res.status(404).json({ code: 'ORDER_NOT_FOUND' }); return; }
  if (!validResolve(req.body)) { res.status(400).json({ code: 'INVALID_RESOLUTION', message: 'Chọn kết quả và ghi chú (ít nhất 3 ký tự).' }); return; }
  const { to, note } = req.body as { to: 'PAID' | 'REFUNDED' | 'CANCELLED'; note: string };
  try {
    const result = await db.transaction(async trx => {
      const order = await trx('store_order').where({ id: req.params.id }).forUpdate().first();
      if (!order) return { code: 404 };
      if (order.status !== 'NEEDS_REVIEW' || !canTransition(order.status, to)) return { code: 409 };
      const reason = `${to} by ${res.locals.adminUser.email}: ${note}`.slice(0, 600);
      // Accepting payment for an order whose products were already emailed puts it back to FULFILLED, not PAID.
      const delivered = to === 'PAID' && !!await trx('store_order_email').where({ order_id: order.id, status: 'Sent' }).first();
      const status = delivered ? 'FULFILLED' : to;
      await trx('store_order').where({ id: order.id }).update({
        status, review_reason: reason, updated_at: new Date(),
        ...(to === 'PAID' && !order.paid_at ? { paid_at: new Date() } : {}),
        ...(delivered && !order.fulfilled_at ? { fulfilled_at: new Date() } : {}),
      });
      let emailId: string | null = null;
      if (to === 'PAID' && !delivered && !await trx('store_order_email').where({ order_id: order.id, status: 'Pending' }).first()) emailId = await insertFulfillmentEmail(trx, order.id);
      return { code: 200, emailId, status };
    });
    if (result.code === 404) { res.status(404).json({ code: 'ORDER_NOT_FOUND' }); return; }
    if (result.code === 409) { res.status(409).json({ code: 'INVALID_TRANSITION', message: 'Chỉ xử lý đơn đang ở trạng thái Cần kiểm tra.' }); return; }
    if (result.emailId) await enqueueFulfillment(result.emailId).catch(() => {});
    res.json({ status: result.status });
  } catch { res.status(503).json({ code: 'ORDERS_UNAVAILABLE' }); }
});
