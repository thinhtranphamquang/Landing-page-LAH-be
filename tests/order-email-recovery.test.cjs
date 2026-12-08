const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
process.env.DATABASE_URL = require('../scripts/local-test-db.cjs');
process.env.DB_SSL = 'false';
process.env.SUPABASE_PUBLISHABLE_KEY = 'email-recovery-test-key';
const app = require('../dist/index').default;
const db = require('../dist/utils/db.util').default;
const {newOrderCode} = require('../dist/services/order.service');
const {EMAIL_BOUNCED_REASON} = require('../dist/routes/resendWebhook.route');
const DB = {skip: process.env.LAH_DB_TEST !== '1'};
const SECRET = 'whsec_' + Buffer.from('resend-webhook-test-secret-bytes').toString('base64');

let upstream, server, base;
before(async () => {
  upstream = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/auth/v1/user') {
      const role = req.headers.authorization === 'Bearer admin' ? 'admin' : 'member';
      return res.end(JSON.stringify({id: 'admin-user', email: 'admin@example.com', app_metadata: {role}}));
    }
    res.statusCode = 404; res.end('{}');
  });
  await new Promise(r => upstream.listen(0, '127.0.0.1', r));
  process.env.SUPABASE_URL = `http://127.0.0.1:${upstream.address().port}`;
  server = http.createServer(app); await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(async () => { await new Promise(r => server.close(r)); await new Promise(r => upstream.close(r)); await db.destroy(); });

const req = (method, path, token = 'admin', body) => fetch(base + path, {method, headers: {'Content-Type': 'application/json', ...(token ? {Authorization: 'Bearer ' + token} : {})}, ...(body !== undefined ? {body: JSON.stringify(body)} : {})});
const tag = crypto.randomBytes(3).toString('hex');
let n = 0;
async function paidOrder(extra = {}) {
  const id = crypto.randomUUID(), code = newOrderCode(), email = `buyer-${tag}-${++n}@example.com`;
  await db('store_order').insert({id, order_code: code, status: 'FULFILLED', customer_email: email, customer_name: 'Buyer', total: 70000, paid_at: new Date(), fulfilled_at: new Date(),
    status_token_hash: crypto.randomBytes(32).toString('hex'), transfer_content: code, expires_at: new Date(Date.now() + 600_000), ...extra});
  const providerId = 're_' + crypto.randomBytes(8).toString('hex');
  await db('store_order_email').insert({id: crypto.randomUUID(), order_id: id, status: 'Sent', provider_id: providerId, sent_at: new Date(), expires_at: new Date(Date.now() + 3_600_000)});
  await db('store_download').insert({id: crypto.randomUUID(), order_id: id, product_id: 'p', token_hash: crypto.randomBytes(32).toString('hex'), expires_at: new Date(Date.now() + 86_400_000), max_downloads: 5});
  return {id, email, providerId};
}
function signed(body, {secret = SECRET, timestamp = Math.floor(Date.now() / 1000), id = 'msg_' + crypto.randomBytes(6).toString('hex')} = {}) {
  const raw = JSON.stringify(body);
  const sig = crypto.createHmac('sha256', Buffer.from(secret.slice(6), 'base64')).update(`${id}.${timestamp}.${raw}`).digest('base64');
  return fetch(base + '/resend/webhook', {method: 'POST', headers: {'Content-Type': 'application/json', 'svix-id': id, 'svix-timestamp': String(timestamp), 'svix-signature': `v1,bogus v1,${sig}`}, body: raw});
}
const bounce = (providerId, to) => ({type: 'email.bounced', created_at: new Date().toISOString(), data: {email_id: providerId, to: [to]}});

test('change-email route requires a verified admin', async () => {
  const path = `/admin/orders/${crypto.randomUUID()}/customer-email`, body = {email: 'a@b.co', note: 'typo'};
  assert.equal((await req('POST', path, null, body)).status, 401);
  assert.equal((await req('POST', path, 'member', body)).status, 403);
});

test('resend webhook: 503 without secret, 401 on bad or stale signature, 200 for other events', async () => {
  delete process.env.RESEND_WEBHOOK_SECRET;
  assert.equal((await signed({type: 'email.sent', data: {}})).status, 503);
  process.env.RESEND_WEBHOOK_SECRET = SECRET;
  assert.equal((await signed({type: 'email.sent', data: {}}, {secret: 'whsec_' + Buffer.from('other').toString('base64')})).status, 401);
  assert.equal((await signed({type: 'email.sent', data: {}}, {timestamp: Math.floor(Date.now() / 1000) - 3600})).status, 401);
  const r = await signed({type: 'email.delivered', data: {email_id: 're_x'}});
  assert.equal(r.status, 200); assert.equal(r.headers.get('cache-control'), 'no-store');
});

test('a bounce of the current address flags the order; unknown or old-address bounces do not', DB, async () => {
  process.env.RESEND_WEBHOOK_SECRET = SECRET;
  const o = await paidOrder();
  assert.equal((await signed(bounce('re_unknown_' + tag, o.email))).status, 200); // e.g. newsletter mail
  assert.equal((await db('store_order').where({id: o.id}).first()).status, 'FULFILLED');
  assert.equal((await signed(bounce(o.providerId, o.email.toUpperCase()))).status, 200);
  let row = await db('store_order').where({id: o.id}).first();
  assert.equal(row.status, 'NEEDS_REVIEW'); assert.equal(row.review_reason, EMAIL_BOUNCED_REASON);
  assert.equal((await db('store_order_email').where({order_id: o.id}).first()).error_code, 'BOUNCED');
  assert.equal((await signed(bounce(o.providerId, o.email))).status, 200); // redelivery is idempotent

  const old = await paidOrder();
  await db('store_order').where({id: old.id}).update({customer_email: 'fixed-' + old.email});
  await signed(bounce(old.providerId, old.email));
  row = await db('store_order').where({id: old.id}).first();
  assert.equal(row.status, 'FULFILLED');
  assert.equal((await db('store_order_email').where({order_id: old.id}).first()).error_code, 'BOUNCED');
});

test('changing the email validates input and refuses unpaid, same-address or in-flight orders', DB, async () => {
  const o = await paidOrder();
  assert.equal((await req('POST', `/admin/orders/${o.id}/customer-email`, 'admin', {email: 'not an email', note: 'typo'})).status, 400);
  assert.equal((await req('POST', `/admin/orders/${o.id}/customer-email`, 'admin', {email: 'ok@example.com', note: 'x'})).status, 400);
  let r = await req('POST', `/admin/orders/${o.id}/customer-email`, 'admin', {email: o.email.toUpperCase(), note: 'same'});
  assert.equal(r.status, 409); assert.equal((await r.json()).code, 'SAME_EMAIL');
  await db('store_order_email').insert({id: crypto.randomUUID(), order_id: o.id, status: 'Pending', expires_at: new Date(Date.now() + 3_600_000)});
  r = await req('POST', `/admin/orders/${o.id}/customer-email`, 'admin', {email: 'new@example.com', note: 'typo'});
  assert.equal(r.status, 409); assert.equal((await r.json()).code, 'EMAIL_IN_PROGRESS');
  const unpaid = await paidOrder({status: 'PENDING_PAYMENT', paid_at: null, fulfilled_at: null});
  r = await req('POST', `/admin/orders/${unpaid.id}/customer-email`, 'admin', {email: 'new@example.com', note: 'typo'});
  assert.equal(r.status, 409); assert.equal((await r.json()).code, 'ORDER_NOT_PAID');
  assert.equal((await req('POST', `/admin/orders/${crypto.randomUUID()}/customer-email`, 'admin', {email: 'new@example.com', note: 'typo'})).status, 404);
});

test('changing the email revokes old links, queues a new email and clears a bounce flag', DB, async () => {
  const o = await paidOrder({status: 'NEEDS_REVIEW', review_reason: EMAIL_BOUNCED_REASON});
  const r = await req('POST', `/admin/orders/${o.id}/customer-email`, 'admin', {email: ' fixed@example.com ', note: 'Khách nhắn Zalo'});
  assert.equal(r.status, 202);
  const row = await db('store_order').where({id: o.id}).first();
  assert.equal(row.customer_email, 'fixed@example.com'); assert.equal(row.status, 'PAID');
  assert.match(row.review_reason, /^Email b\*\*\*@example\.com → f\*\*\*@example\.com by admin@example\.com: Khách nhắn Zalo$/);
  assert.equal(row.review_reason.includes(o.email), false);
  const dl = await db('store_download').where({order_id: o.id}).first();
  assert.ok(new Date(dl.expires_at).getTime() <= Date.now());
  assert.equal(await db('store_order_email').where({order_id: o.id, status: 'Pending'}).count('* as c').first().then(x => Number(x.c)), 1);

  // A payment-review flag is not cleared by an email fix: the admin still has to resolve it.
  const review = await paidOrder({status: 'NEEDS_REVIEW', review_reason: 'AMOUNT_MISMATCH'});
  assert.equal((await req('POST', `/admin/orders/${review.id}/customer-email`, 'admin', {email: 'x@example.com', note: 'typo'})).status, 202);
  const kept = await db('store_order').where({id: review.id}).first();
  assert.equal(kept.status, 'NEEDS_REVIEW'); assert.equal(kept.review_reason, 'AMOUNT_MISMATCH');
});
