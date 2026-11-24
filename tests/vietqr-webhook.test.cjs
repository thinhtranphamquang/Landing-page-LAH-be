const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
process.env.DATABASE_URL = require('../scripts/local-test-db.cjs');
process.env.DB_SSL = 'false';
const app = require('../dist/index').default;
const db = require('../dist/utils/db.util').default;
const {signPartnerJwt} = require('../dist/utils/partnerJwt.util');
const {newOrderCode} = require('../dist/services/order.service');
const DB = process.env.LAH_DB_TEST === '1';
const SECRET = 's'.repeat(48), ACCOUNT = '0123456789';

let server, url;
before(async () => {
  Object.assign(process.env, {VIETQR_PARTNER_USERNAME: 'p', VIETQR_PARTNER_PASSWORD: 'p', VIETQR_PARTNER_JWT_SECRET: SECRET, VIETQR_BANK_ACCOUNT: ACCOUNT});
  server = http.createServer(app); await new Promise(r => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${server.address().port}/api/vietqr/bank/api/transaction-sync`;
});
after(async () => { await new Promise(r => server.close(r)); await db.destroy(); });
const bearer = () => 'Bearer ' + signPartnerJwt(SECRET, Math.floor(Date.now() / 1000)).token;
const sync = (body, auth = bearer()) => fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json', ...(auth ? {Authorization: auth} : {})}, body: JSON.stringify(body)});
const ok = async r => { const b = await r.json(); assert.equal(r.status, 200, JSON.stringify(b)); assert.equal(b.error, false); assert.equal(b.errorReason, null); return b.object.reftransactionid; };
async function order(extra = {}) {
  const code = newOrderCode(), id = crypto.randomUUID();
  await db('store_order').insert({id, order_code: code, status: 'PENDING_PAYMENT', customer_email: 'fan@example.com', customer_name: 'Fan', total: 99000,
    status_token_hash: crypto.randomBytes(32).toString('hex'), transfer_content: code, expires_at: new Date(Date.now() + 600_000), ...extra});
  return {id, code};
}
const tx = (o, extra = {}) => ({bankaccount: ACCOUNT, amount: 99000, transType: 'C', content: o.code + ' chuyen tien', transactionid: 'TX' + crypto.randomUUID(),
  transactiontime: Date.now(), referencenumber: 'FT' + crypto.randomBytes(6).toString('hex'), orderId: o.code, ...extra});
const state = async id => db('store_order').where({id}).first();
const emails = async id => Number((await db('store_order_email').where({order_id: id}).count().first()).count);
const match = async ref => (await db('payment_transaction').where({reference_number: ref}).first())?.match_result;

test('transaction-sync rejects missing/invalid Bearer with 401 in VietQR format', async () => {
  const body = {bankaccount: ACCOUNT, amount: 1, transType: 'C', content: 'x', transactionid: 't', transactiontime: 1, referencenumber: 'r', orderId: 'o'};
  for (const [auth, reason] of [[null, 'INVALID_AUTH_HEADER'], ['Basic abc', 'INVALID_AUTH_HEADER'], ['Bearer x.y.z', 'INVALID_TOKEN'],
    ['Bearer ' + signPartnerJwt('w'.repeat(48), Math.floor(Date.now() / 1000)).token, 'INVALID_TOKEN'], ['Bearer ' + signPartnerJwt(SECRET, 1000).token, 'INVALID_TOKEN']]) {
    const r = await sync(body, auth);
    assert.equal(r.status, 401);
    assert.deepEqual(await r.json(), {error: true, errorReason: reason, toastMessage: 'Unauthorized', object: null});
  }
});

test('transaction-sync rejects malformed payloads with 400 INVALID_PAYLOAD', async () => {
  const good = {bankaccount: ACCOUNT, amount: 1, transType: 'C', content: 'x', transactionid: 't', transactiontime: 1, referencenumber: 'r', orderId: 'o'};
  for (const bad of [{}, {...good, amount: -1}, {...good, amount: 1.5}, {...good, transType: 'X'}, {...good, referencenumber: ''}, {...good, referencenumber: 'r'.repeat(101)}, {...good, bankaccount: undefined}]) {
    const r = await sync(bad); assert.equal(r.status, 400, JSON.stringify(bad));
    assert.equal((await r.json()).errorReason, 'INVALID_PAYLOAD');
  }
});

test('matched credit marks order PAID and enqueues one email', {skip: !DB}, async () => {
  const o = await order(), t = tx(o);
  const ref = await ok(await sync(t));
  const row = await db('payment_transaction').where({id: ref}).first();
  assert.equal(row.match_result, 'MATCHED'); assert.equal(row.order_id, o.id); assert.equal(row.source, 'WEBHOOK'); assert.equal(row.bank_account_last4, '6789');
  assert.equal(row.provider_transaction_id, t.transactionid);
  const s = await state(o.id); assert.equal(s.status, 'PAID'); assert.ok(s.paid_at);
  assert.equal(await emails(o.id), 1);
});

test('numeric-string amount is accepted; order found from content when orderId is empty', {skip: !DB}, async () => {
  const o = await order();
  await ok(await sync(tx(o, {orderId: '', amount: '99000', content: 'MBVCB.123 ' + o.code.toLowerCase() + ' FT'})));
  assert.equal((await state(o.id)).status, 'PAID');
});

test('transaction-sync is idempotent under concurrent duplicates', {skip: !DB}, async () => {
  const o = await order(), t = tx(o);
  const refs = await Promise.all([sync(t), sync(t), sync(t)].map(p => p.then(ok)));
  assert.equal(new Set(refs).size, 1);
  assert.equal(Number((await db('payment_transaction').where({reference_number: t.referencenumber}).count().first()).count), 1);
  assert.equal(await emails(o.id), 1);
});

test('amount mismatch and late payment go to NEEDS_REVIEW and still return 200', {skip: !DB}, async () => {
  const a = await order(), ta = tx(a, {amount: 90000});
  await ok(await sync(ta));
  assert.equal(await match(ta.referencenumber), 'AMOUNT_MISMATCH');
  let s = await state(a.id); assert.equal(s.status, 'NEEDS_REVIEW'); assert.equal(s.review_reason, 'AMOUNT_MISMATCH'); assert.equal(await emails(a.id), 0);
  for (const extra of [{status: 'EXPIRED', expires_at: new Date(Date.now() - 1000)}, {expires_at: new Date(Date.now() - 1000)}]) {
    const b = await order(extra), tb = tx(b);
    await ok(await sync(tb));
    assert.equal(await match(tb.referencenumber), 'LATE');
    s = await state(b.id); assert.equal(s.status, 'NEEDS_REVIEW'); assert.equal(await emails(b.id), 0);
  }
});

test('second payment for a paid order is ALREADY_PAID, flags review, no second email', {skip: !DB}, async () => {
  const o = await order();
  await ok(await sync(tx(o)));
  const t2 = tx(o);
  await ok(await sync(t2));
  assert.equal(await match(t2.referencenumber), 'ALREADY_PAID');
  assert.equal((await state(o.id)).status, 'NEEDS_REVIEW');
  assert.equal(await emails(o.id), 1);
});

test('unknown order, debit and wrong account are recorded without changing orders', {skip: !DB}, async () => {
  const unknown = tx({code: 'LAHZZZZZZZZZZ'});
  await ok(await sync(unknown)); assert.equal(await match(unknown.referencenumber), 'UNKNOWN_ORDER');
  const o = await order();
  const debit = tx(o, {transType: 'D'}); await ok(await sync(debit)); assert.equal(await match(debit.referencenumber), 'DEBIT_IGNORED');
  const wrong = tx(o, {bankaccount: '999999999'}); await ok(await sync(wrong)); assert.equal(await match(wrong.referencenumber), 'WRONG_ACCOUNT');
  assert.equal((await state(o.id)).status, 'PENDING_PAYMENT');
});

test('response never echoes bank account, content or token', {skip: !DB}, async () => {
  const o = await order(), auth = bearer();
  const text = await (await sync(tx(o), auth)).text();
  for (const secret of [ACCOUNT, o.code, auth.slice(7)]) assert.equal(text.includes(secret), false);
});

test('fix: transactiontime in seconds or zero is normalized; implausible times fall back to receive time', {skip: !DB}, async () => {
  // Late payment into an expired order must stay LATE whatever unit VietQR uses.
  for (const transactiontime of [Math.floor(Date.now() / 1000), 0, 1000]) {
    const o = await order({status: 'EXPIRED', expires_at: new Date(Date.now() - 60_000), created_at: new Date(Date.now() - 20 * 60_000)}), t = tx(o, {transactiontime});
    await ok(await sync(t));
    assert.equal(await match(t.referencenumber), 'LATE', String(transactiontime));
  }
  // On-time payment reported in seconds is still MATCHED.
  const o = await order({created_at: new Date(Date.now() - 60_000)}), t = tx(o, {transactiontime: Math.floor(Date.now() / 1000)});
  await ok(await sync(t)); assert.equal(await match(t.referencenumber), 'MATCHED');
});

test('nit3: money paid into a cancelled, refunded or failed order is recorded as ORDER_CLOSED', {skip: !DB}, async () => {
  for (const status of ['CANCELLED', 'REFUNDED', 'PAYMENT_INIT_FAILED']) {
    const o = await order({status}), t = tx(o);
    await ok(await sync(t));
    assert.equal(await match(t.referencenumber), 'ORDER_CLOSED', status);
    assert.equal((await state(o.id)).status, status);
  }
});
