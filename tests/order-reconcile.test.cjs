const {test, after} = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
process.env.DATABASE_URL = require('../scripts/local-test-db.cjs');
process.env.DB_SSL = 'false';
const db = require('../dist/utils/db.util').default;
const {newOrderCode, reconcileOrder} = require('../dist/services/order.service');
const {recordPayment} = require('../dist/services/paymentRecord.service');
const DB = {skip: process.env.LAH_DB_TEST !== '1'};
after(() => db.destroy());

async function order(extra = {}) {
  const code = newOrderCode(), id = crypto.randomUUID();
  await db('store_order').insert({id, order_code: code, status: 'PENDING_PAYMENT', customer_email: 'fan@example.com', customer_name: 'Fan', total: 50000,
    status_token_hash: crypto.randomBytes(32).toString('hex'), transfer_content: code, expires_at: new Date(Date.now() + 600_000), ...extra});
  return {id, code};
}
const {createVietqrProvider} = require('../dist/services/payments/vietqr.provider');
function client(rows) { const raw = rawClient(rows); return Object.assign(createVietqrProvider(raw), {calls: raw.calls}); }
function rawClient(rows) {
  const calls = [];
  return {calls, checkOrder: async code => { calls.push(code); if (rows instanceof Error) throw rows; return rows(code); }};
}
const paid = (ref, amount = 50000, timePaid = Math.floor(Date.now() / 1000)) => code => [{orderId: code, referenceNumber: ref, amount, status: 1, timePaid}];
const emails = async id => Number((await db('store_order_email').where({order_id: id}).count().first()).count);
const status = async id => (await db('store_order').where({id}).first()).status;

test('reconcile marks paid from check-order status 1', DB, async () => {
  const o = await order(), c = client(paid('FT-R1-' + o.code));
  assert.equal(await reconcileOrder(o.id, c), 'PAID');
  assert.deepEqual(c.calls, [o.code]);
  const t = await db('payment_transaction').where({order_id: o.id}).first();
  assert.equal(t.source, 'RECONCILE'); assert.equal(t.match_result, 'MATCHED');
  assert.equal(await emails(o.id), 1);
});

test('reconcile + later webhook for same referenceNumber does not double-enqueue', DB, async () => {
  const o = await order(), ref = 'FT-R2-' + o.code;
  await reconcileOrder(o.id, client(paid(ref)));
  const again = await recordPayment({referenceNumber: ref, providerTransactionId: 'x', amount: 50000, transType: 'C', content: o.code, bankAccount: null, transactionTime: new Date(), orderCode: o.code, source: 'WEBHOOK'}, null);
  assert.equal(again.duplicate, true);
  assert.equal(await emails(o.id), 1); assert.equal(await status(o.id), 'PAID');
});

test('reconcile then webhook with different referenceNumber for same order → second is ALREADY_PAID, no second email', DB, async () => {
  const o = await order();
  await reconcileOrder(o.id, client(paid('FT-R3a-' + o.code, 50000, Math.floor((Date.now() - 40 * 60_000) / 1000)))); // a separate, earlier transfer
  const second = await recordPayment({referenceNumber: 'FT-R3b-' + o.code, providerTransactionId: null, amount: 50000, transType: 'C', content: o.code, bankAccount: null, transactionTime: new Date(), orderCode: o.code, source: 'WEBHOOK'}, null);
  assert.equal(second.matchResult, 'ALREADY_PAID');
  assert.equal(await emails(o.id), 1);
});

test('reconcile throttled within 30s unless forced', DB, async () => {
  const o = await order(), c = client(() => []);
  assert.equal(await reconcileOrder(o.id, c), 'PENDING_PAYMENT');
  assert.equal(await reconcileOrder(o.id, c), 'PENDING_PAYMENT');
  assert.equal(c.calls.length, 1);
  await reconcileOrder(o.id, c, {force: true});
  assert.equal(c.calls.length, 2);
});

test('check-order error leaves status unchanged; final orders are not queried', DB, async () => {
  const o = await order(), c = client(new Error('down'));
  assert.equal(await reconcileOrder(o.id, c), 'PENDING_PAYMENT');
  const done = await order({status: 'CANCELLED'}), d = client(paid('FT-x'));
  assert.equal(await reconcileOrder(done.id, d), 'CANCELLED'); assert.equal(d.calls.length, 0);
});

test('payment made before expiry but found after it is still MATCHED (EXPIRED → PAID)', DB, async () => {
  const expiresAt = Date.now() - 60_000;
  const o = await order({status: 'EXPIRED', expires_at: new Date(expiresAt)});
  assert.equal(await reconcileOrder(o.id, client(paid('FT-R6-' + o.code, 50000, Math.floor((expiresAt - 120_000) / 1000)))), 'PAID');
  const late = await order({status: 'EXPIRED', expires_at: new Date(expiresAt)});
  assert.equal(await reconcileOrder(late.id, client(paid('FT-R6b-' + late.code, 50000, Math.floor(Date.now() / 1000)))), 'NEEDS_REVIEW');
  assert.equal(await emails(late.id), 0);
});

test('check-order rows for other orders or with wrong amount are not matched as paid', DB, async () => {
  const o = await order();
  assert.equal(await reconcileOrder(o.id, client(() => [{orderId: 'LAHOTHER000000', referenceNumber: 'FT-o', amount: 50000, status: 1, timePaid: null}])), 'PENDING_PAYMENT');
  const w = await order();
  assert.equal(await reconcileOrder(w.id, client(paid('FT-R7-' + w.code, 1000))), 'NEEDS_REVIEW');
});

test('fix: malformed check-order rows (missing/invalid amount) are ignored without throwing', DB, async () => {
  const o = await order();
  const c = client(code => [{orderId: code, referenceNumber: 'FT-nan-' + code, amount: NaN, status: 1, timePaid: null}, {orderId: code, referenceNumber: '', amount: 50000, status: 1, timePaid: null}]);
  assert.equal(await reconcileOrder(o.id, c), 'PENDING_PAYMENT');
});

test('fix3: webhook for a payment already found by reconcile under another reference is the same payment, not a double payment', DB, async () => {
  const o = await order();
  const t = Math.floor(Date.now() / 1000);
  await reconcileOrder(o.id, client(paid('FT-A-' + o.code, 50000, t)));
  const same = await recordPayment({referenceNumber: 'FT-B-' + o.code, providerTransactionId: 'x', amount: 50000, transType: 'C', content: o.code, bankAccount: null, transactionTime: new Date((t + 20) * 1000), orderCode: o.code, source: 'WEBHOOK'}, null);
  assert.equal(same.matchResult, 'SAME_PAYMENT');
  assert.equal(await status(o.id), 'PAID'); assert.equal(await emails(o.id), 1);
  // A genuinely separate transfer (30 min later) is still a double payment.
  const second = await recordPayment({referenceNumber: 'FT-C-' + o.code, providerTransactionId: 'y', amount: 50000, transType: 'C', content: o.code, bankAccount: null, transactionTime: new Date((t + 1800) * 1000), orderCode: o.code, source: 'WEBHOOK'}, null);
  assert.equal(second.matchResult, 'ALREADY_PAID');
  assert.equal(await status(o.id), 'NEEDS_REVIEW');
});

test('a late webhook for the first payment of an order already under review is the same payment', DB, async () => {
  const o = await order();
  const t = Math.floor(Date.now() / 1000);
  await reconcileOrder(o.id, client(paid('FT-A-' + o.code, 50000, t)));
  const extra = await recordPayment({referenceNumber: 'FT-X-' + o.code, providerTransactionId: 'x', amount: 50000, transType: 'C', content: o.code, bankAccount: null, transactionTime: new Date((t + 1800) * 1000), orderCode: o.code, source: 'RECONCILE'}, null);
  assert.equal(extra.matchResult, 'ALREADY_PAID');
  assert.equal(await status(o.id), 'NEEDS_REVIEW');
  const late = await recordPayment({referenceNumber: 'FT-B-' + o.code, providerTransactionId: 'y', amount: 50000, transType: 'C', content: o.code, bankAccount: null, transactionTime: new Date((t + 20) * 1000), orderCode: o.code, source: 'WEBHOOK'}, null);
  assert.equal(late.matchResult, 'SAME_PAYMENT');
  assert.equal(await status(o.id), 'NEEDS_REVIEW');
});


test('sepay: reconcile through the SePay transactions API marks the order paid with provider SEPAY', DB, async () => {
  const {createSepayProvider, readSepayConfig} = require('../dist/services/payments/sepay.provider');
  const o = await order({payment_method: 'SEPAY'});
  const vn = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 19).replace('T', ' ');
  const fetch = async () => new Response(JSON.stringify({status: 'success', data: [
    {id: 'uuid-1', transaction_date: vn, account_number: '0123456789', transfer_type: 'in', amount_in: 50000, transaction_content: o.code + ' chuyen tien', reference_number: 'FT-SP-' + o.code, code: o.code},
  ]}), {status: 200, headers: {'Content-Type': 'application/json'}});
  const provider = createSepayProvider(readSepayConfig({SEPAY_WEBHOOK_SECRET: 's'.repeat(20), SEPAY_BANK_BIN: '970422', SEPAY_BANK_ACCOUNT: '0123456789', SEPAY_ACCOUNT_NAME: 'LEE ANH HUY', SEPAY_API_TOKEN: 'tok'}), {fetch});
  assert.equal(await reconcileOrder(o.id, provider), 'PAID');
  const t = await db('payment_transaction').where({order_id: o.id}).first();
  assert.equal(t.provider, 'SEPAY'); assert.equal(t.source, 'RECONCILE'); assert.equal(t.reference_number, 'FT-SP-' + o.code);
  assert.equal(await emails(o.id), 1);
});
