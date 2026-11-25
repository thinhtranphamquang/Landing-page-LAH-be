const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
process.env.DATABASE_URL = require('../scripts/local-test-db.cjs');
process.env.DB_SSL = 'false';
const app = require('../dist/index').default;
const db = require('../dist/utils/db.util').default;
const {newOrderCode} = require('../dist/services/order.service');
const {recordPayment} = require('../dist/services/paymentRecord.service');
const DB = {skip: process.env.LAH_DB_TEST !== '1'};
const SECRET = 'sepay-webhook-secret-test-only', ACCOUNT = '0123456789';

let server, url;
before(async () => {
  Object.assign(process.env, {SEPAY_WEBHOOK_SECRET: SECRET, SEPAY_BANK_BIN: '970422', SEPAY_BANK_ACCOUNT: ACCOUNT, SEPAY_ACCOUNT_NAME: 'LEE ANH HUY'});
  server = http.createServer(app); await new Promise(r => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${server.address().port}/api/sepay/webhook`;
});
after(async () => { await new Promise(r => server.close(r)); await db.destroy(); });
const sign = (raw, ts, secret = SECRET) => 'sha256=' + crypto.createHmac('sha256', secret).update(`${ts}.${raw}`).digest('hex');
function send(body, {ts = Math.floor(Date.now() / 1000), signature, raw} = {}) {
  const text = raw ?? JSON.stringify(body);
  return fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json', 'X-SePay-Timestamp': String(ts), 'X-SePay-Signature': signature ?? sign(text, ts)}, body: text});
}
const vnNow = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 19).replace('T', ' ');
async function order(extra = {}) {
  const code = newOrderCode(), id = crypto.randomUUID();
  await db('store_order').insert({id, order_code: code, status: 'PENDING_PAYMENT', customer_email: 'fan@example.com', customer_name: 'Fan', total: 75000,
    status_token_hash: crypto.randomBytes(32).toString('hex'), transfer_content: code, expires_at: new Date(Date.now() + 600_000), payment_method: 'SEPAY', ...extra});
  return {id, code};
}
let nextId = Math.floor(Math.random() * 1e8);
const payload = (o, extra = {}) => ({id: ++nextId, gateway: 'MBBank', transactionDate: vnNow(), accountNumber: ACCOUNT, subAccount: '', code: o.code,
  content: `IBFT ${o.code} chuyen tien`, transferType: 'in', description: '', transferAmount: 75000, accumulated: 0, referenceCode: 'FT' + nextId, ...extra});
const emails = async id => Number((await db('store_order_email').where({order_id: id}).count().first()).count);

test('SePay webhook is 503 without a configured secret', async () => {
  const saved = process.env.SEPAY_WEBHOOK_SECRET; delete process.env.SEPAY_WEBHOOK_SECRET;
  try { const r = await send({id: 1}); assert.equal(r.status, 503); assert.equal((await r.json()).success, false); }
  finally { process.env.SEPAY_WEBHOOK_SECRET = saved; }
});

test('SePay webhook rejects missing/invalid signatures, stale timestamps and tampered bodies with 401', async () => {
  const body = JSON.stringify({id: 1, transferType: 'in'});
  const now = Math.floor(Date.now() / 1000), old = now - 600;
  const responses = [
    await fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json'}, body}),
    await send(null, {raw: body, signature: 'sha256=' + '0'.repeat(64)}),
    await send(null, {raw: body, signature: sign(body, now, 'wrong-secret-wrong-secret')}),
    await send(null, {raw: body, ts: old, signature: sign(body, old)}),
    await send(null, {raw: body.replace('1', '2'), ts: now, signature: sign(body, now)}),
  ];
  for (const r of responses) { assert.equal(r.status, 401); assert.equal((await r.json()).success, false); }
});

test('SePay webhook rejects malformed payloads with 400', async () => {
  for (const raw of ['not json', JSON.stringify({transferType: 'in'}),
    JSON.stringify({id: 5, transferType: 'in', transferAmount: 1.5, content: 'x', accountNumber: ACCOUNT, transactionDate: vnNow(), code: null, referenceCode: ''})]) {
    const r = await send(null, {raw}); assert.equal(r.status, 400, raw);
  }
});

test('matched SePay credit marks the order PAID and answers exactly success true', DB, async () => {
  const o = await order(), p = payload(o);
  const r = await send(p);
  assert.equal(r.status, 200); assert.deepEqual(await r.json(), {success: true});
  const t = await db('payment_transaction').where({order_id: o.id}).first();
  assert.equal(t.provider, 'SEPAY'); assert.equal(t.reference_number, p.referenceCode); assert.equal(t.provider_transaction_id, String(p.id));
  assert.equal(t.match_result, 'MATCHED'); assert.equal(t.bank_account_last4, '6789');
  assert.equal((await db('store_order').where({id: o.id}).first()).status, 'PAID');
  assert.equal(await emails(o.id), 1);
});

test('SePay retries of the same id are recorded once; missing bank reference falls back to SEPAY-<id>', DB, async () => {
  const o = await order(), p = payload(o, {referenceCode: ''});
  await Promise.all([send(p), send(p), send(p)]);
  const rows = await db('payment_transaction').where({provider: 'SEPAY', reference_number: `SEPAY-${p.id}`});
  assert.equal(rows.length, 1); assert.equal(await emails(o.id), 1);
});

test('order code is found in content when SePay sends code null; debits are ignored', DB, async () => {
  const o = await order();
  assert.equal((await send(payload(o, {code: null, content: `chuyen khoan ${o.code.toLowerCase()}`}))).status, 200);
  assert.equal((await db('store_order').where({id: o.id}).first()).status, 'PAID');
  const d = await order(), out = payload(d, {transferType: 'out'});
  assert.equal((await send(out)).status, 200);
  assert.equal((await db('payment_transaction').where({provider: 'SEPAY', reference_number: out.referenceCode}).first()).match_result, 'DEBIT_IGNORED');
  assert.equal((await db('store_order').where({id: d.id}).first()).status, 'PENDING_PAYMENT');
});

test('the same transfer reported by VietQR and then SePay is one payment (shared MB account)', DB, async () => {
  const o = await order({payment_method: 'VIETQR'});
  const first = await recordPayment({provider: 'VIETQR', referenceNumber: 'FT-shared-' + o.code, providerTransactionId: 'vq', amount: 75000, transType: 'C',
    content: o.code, bankAccount: ACCOUNT, transactionTime: new Date(), orderCode: o.code, source: 'WEBHOOK'}, ACCOUNT);
  assert.equal(first.matchResult, 'MATCHED');
  assert.equal((await send(payload(o, {referenceCode: 'FT-shared-' + o.code}))).status, 200);
  const sepay = await db('payment_transaction').where({provider: 'SEPAY', order_id: o.id}).first();
  assert.equal(sepay.match_result, 'SAME_PAYMENT');
  assert.equal((await db('store_order').where({id: o.id}).first()).status, 'PAID');
  assert.equal(await emails(o.id), 1);
});

test('payments to another account are recorded as WRONG_ACCOUNT', DB, async () => {
  const o = await order(), p = payload(o, {accountNumber: '999999999'});
  await send(p);
  assert.equal((await db('payment_transaction').where({provider: 'SEPAY', reference_number: p.referenceCode}).first()).match_result, 'WRONG_ACCOUNT');
});
