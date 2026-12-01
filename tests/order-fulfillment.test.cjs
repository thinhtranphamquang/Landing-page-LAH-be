const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
process.env.DATABASE_URL = require('../scripts/local-test-db.cjs');
process.env.DB_SSL = 'false';
const app = require('../dist/index').default;
const db = require('../dist/utils/db.util').default;
const {dispatchFulfillmentEmail, buildFulfillmentEmail} = require('../dist/services/orderFulfillment.service');
const {EmailSendError} = require('../dist/services/newsletterEmail.service');
const {newOrderCode} = require('../dist/services/order.service');
const DB = {skip: process.env.LAH_DB_TEST !== '1'};

const storage = {signed: [], server: null};
let server, base;
before(async () => {
  storage.server = http.createServer((req, res) => {
    storage.signed.push({url: req.url, auth: req.headers.authorization, apikey: req.headers.apikey});
    const m = /^\/storage\/v1\/object\/sign\/lah-store-files\/([a-f0-9-]+\.pdf)$/.exec(req.url);
    res.setHeader('Content-Type', 'application/json');
    if (!m) { res.statusCode = 400; return res.end('{}'); }
    res.end(JSON.stringify({signedURL: `/object/sign/lah-store-files/${m[1]}?token=signed`}));
  });
  await new Promise(r => storage.server.listen(0, '127.0.0.1', r));
  server = http.createServer(app); await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  Object.assign(process.env, {RESEND_API_KEY: 're_store_test_only', RESEND_FROM: 'LAH <store@example.com>', PUBLIC_API_URL: base,
    SUPABASE_URL: `http://127.0.0.1:${storage.server.address().port}`, SUPABASE_SERVICE_ROLE_KEY: 'service-role-test-only'});
});
after(async () => { await new Promise(r => server.close(r)); await new Promise(r => storage.server.close(r)); await db.destroy(); });

const suffix = crypto.randomBytes(4).toString('hex');
async function paidOrder({status = 'PAID', title = 'Songbook <b>PDF</b>', name = 'Fan <script>', withFile = true, youtube = null, paid = true} = {}) {
  await db('category').insert({category_id: 'music', label: 'MUSIC'}).onConflict('category_id').ignore();
  const productId = 'ful-' + suffix + '-' + crypto.randomBytes(3).toString('hex');
  await db('product').insert({product_id: productId, category_id: 'music', title, type: 'PDF', delivery_type: 'DIGITAL', price: 50000, status: 'AVAILABLE', ships_on: 'Email', image_url: '/c.png', availability_note: 'Now', description: ['x'], href: '/store'});
  const file = crypto.randomUUID() + '.pdf';
  await db('product_digital_asset').insert({product_id: productId, file_path: withFile ? file : null, youtube_url: youtube});
  const id = crypto.randomUUID(), code = newOrderCode();
  await db('store_order').insert({id, order_code: code, status, customer_email: 'fan@example.com', customer_name: name, total: 50000,
    status_token_hash: crypto.randomBytes(32).toString('hex'), transfer_content: code, expires_at: new Date(Date.now() + 600_000), paid_at: paid ? new Date() : null});
  await db('store_order_item').insert({order_id: id, product_id: productId, title, unit_price: 50000, quantity: 1, line_total: 50000});
  const emailId = crypto.randomUUID();
  await db('store_order_email').insert({id: emailId, order_id: id, expires_at: new Date(Date.now() + 3_600_000)});
  return {id, code, emailId, file, productId};
}
function sender(result = () => 'resend-id') {
  const calls = [];
  return {calls, send: async (payload, id) => { calls.push({payload, id}); return result(); }};
}
const tokenFrom = payload => /\/api\/downloads\/([A-Za-z0-9_-]{43})/.exec(payload.text)?.[1];

test('worker sends once and marks FULFILLED', DB, async () => {
  const o = await paidOrder({youtube: 'https://www.youtube.com/watch?v=abc123'}), s = sender();
  assert.equal(await dispatchFulfillmentEmail(s.send, o.emailId), 'sent');
  assert.equal(s.calls.length, 1); assert.equal(s.calls[0].id, o.emailId);
  const {payload} = s.calls[0];
  assert.deepEqual(payload.to, ['fan@example.com']); assert.equal(payload.from, 'LAH <store@example.com>');
  assert.ok(payload.subject.includes(o.code));
  assert.ok(tokenFrom(payload)); assert.ok(payload.html.includes(`${base}/api/downloads/${tokenFrom(payload)}`));
  assert.ok(payload.text.includes('https://www.youtube.com/watch?v=abc123'));
  const order = await db('store_order').where({id: o.id}).first();
  assert.equal(order.status, 'FULFILLED'); assert.ok(order.fulfilled_at);
  const job = await db('store_order_email').where({id: o.emailId}).first();
  assert.equal(job.status, 'Sent'); assert.deepEqual(job.payload, {}); assert.equal(job.provider_id, 'resend-id');
  assert.equal(await dispatchFulfillmentEmail(s.send, o.emailId), 'idle');
  assert.equal(s.calls.length, 1);
});

test('Resend 5xx retries with backoff and keeps the same links; 4xx marks Failed', DB, async () => {
  const o = await paidOrder();
  const flaky = sender(() => { throw new EmailSendError('RESEND_HTTP_500', true); });
  assert.equal(await dispatchFulfillmentEmail(flaky.send, o.emailId), 'retry');
  let job = await db('store_order_email').where({id: o.emailId}).first();
  assert.equal(job.status, 'Pending'); assert.equal(job.attempts, 1); assert.ok(new Date(job.next_attempt_at) > new Date());
  await db('store_order_email').where({id: o.emailId}).update({next_attempt_at: new Date()});
  const ok = sender();
  assert.equal(await dispatchFulfillmentEmail(ok.send, o.emailId), 'sent');
  assert.equal(tokenFrom(ok.calls[0].payload), tokenFrom(flaky.calls[0].payload));
  assert.equal(Number((await db('store_download').where({order_id: o.id}).count().first()).count), 1);
  const bad = await paidOrder();
  assert.equal(await dispatchFulfillmentEmail(sender(() => { throw new EmailSendError('RESEND_HTTP_422', false); }).send, bad.emailId), 'failed');
  job = await db('store_order_email').where({id: bad.emailId}).first();
  assert.equal(job.status, 'Failed'); assert.equal(job.error_code, 'RESEND_HTTP_422');
  assert.equal((await db('store_order').where({id: bad.id}).first()).status, 'PAID');
});

test('jobs for refunded/cancelled orders are cancelled without sending', DB, async () => {
  const o = await paidOrder({status: 'REFUNDED'}), s = sender();
  assert.equal(await dispatchFulfillmentEmail(s.send, o.emailId), 'idle');
  assert.equal(s.calls.length, 0);
  assert.equal((await db('store_order_email').where({id: o.emailId}).first()).status, 'Cancelled');
});

test('email html escapes product titles and customer name', () => {
  const p = buildFulfillmentEmail({orderCode: 'LAH0000000001', customerName: 'Fan <script>alert(1)</script>', customerEmail: 'fan@example.com', total: 50000,
    items: [{title: 'Songbook <b>PDF</b> & "more"', quantity: 1, lineTotal: 50000, downloadUrl: 'https://api.example.com/api/downloads/x', youtubeUrl: null}]},
    {from: 'LAH <store@example.com>'});
  assert.equal(p.html.includes('<script>'), false); assert.equal(p.html.includes('<b>PDF'), false);
  assert.ok(p.html.includes('Fan &lt;script&gt;')); assert.ok(p.html.includes('&amp; &quot;more&quot;'));
  assert.ok(p.text.includes('50.000 VND') || p.text.includes('50,000 VND'));
  // One template for every provider (VietQR, SePay): never name a payment gateway.
  assert.ok(p.text.includes('We received your payment for order LAH0000000001'));
  assert.equal(/VietQR|SePay/i.test(p.text + p.html), false);
});

test('order email routes replies and help requests to the published support address', () => {
  const p = buildFulfillmentEmail({orderCode: 'LAH0000000002', customerName: 'Fan', customerEmail: 'fan@example.com', total: 50000,
    items: [{title: 'Tab', quantity: 1, lineTotal: 50000, downloadUrl: 'https://api.example.com/api/downloads/x', youtubeUrl: null}]},
    {from: 'LAH <store@example.com>'});
  assert.equal(p.reply_to, 'huytackebong2004@gmail.com');
  for (const body of [p.text, p.html]) {
    assert.ok(body.includes('huytackebong2004@gmail.com'));
    assert.ok(body.includes('https://www.leeanhhuy.com/refund-policy'));
    assert.ok(body.includes('LAH0000000002'));
  }
});

test('download redirects to a 60s signed URL signed with the service key, then enforces expiry and max downloads', DB, async () => {
  const o = await paidOrder(), s = sender();
  await dispatchFulfillmentEmail(s.send, o.emailId);
  const token = tokenFrom(s.calls[0].payload);
  const get = t => fetch(`${base}/api/downloads/${t}`, {redirect: 'manual'});
  let r = await get(token);
  assert.equal(r.status, 302); assert.equal(r.headers.get('cache-control'), 'no-store'); assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(r.headers.get('location'), `${process.env.SUPABASE_URL}/storage/v1/object/sign/lah-store-files/${o.file}?token=signed`);
  const call = storage.signed.at(-1);
  assert.equal(call.auth, 'Bearer service-role-test-only'); assert.equal(call.apikey, 'service-role-test-only');
  await db('store_download').where({order_id: o.id}).update({max_downloads: 2});
  assert.equal((await get(token)).status, 302);
  assert.equal((await get(token)).status, 410);
  await db('store_download').where({order_id: o.id}).update({max_downloads: 10, expires_at: new Date(Date.now() - 1000)});
  assert.equal((await get(token)).status, 410);
  for (const t of ['x'.repeat(43), 'short', crypto.randomBytes(32).toString('base64url')]) assert.equal((await get(t)).status, 404);
});

test('download refuses unpaid review orders and refunded orders but allows a paid order under review', DB, async () => {
  const s = sender();
  const ok = await paidOrder(); await dispatchFulfillmentEmail(s.send, ok.emailId);
  const token = tokenFrom(s.calls.at(-1).payload);
  const get = () => fetch(`${base}/api/downloads/${token}`, {redirect: 'manual'});
  await db('store_order').where({id: ok.id}).update({status: 'NEEDS_REVIEW'});
  assert.equal((await get()).status, 302);
  await db('store_order').where({id: ok.id}).update({paid_at: null});
  assert.equal((await get()).status, 404);
  await db('store_order').where({id: ok.id}).update({status: 'REFUNDED', paid_at: new Date()});
  assert.equal((await get()).status, 404);
});

test('delivering to an order under review keeps the NEEDS_REVIEW flag', DB, async () => {
  const o = await paidOrder(), s = sender();
  await db('store_order').where({id: o.id}).update({status: 'NEEDS_REVIEW', review_reason: 'ALREADY_PAID'});
  assert.equal(await dispatchFulfillmentEmail(s.send, o.emailId), 'sent');
  const order = await db('store_order').where({id: o.id}).first();
  assert.equal(order.status, 'NEEDS_REVIEW');
  assert.equal(order.review_reason, 'ALREADY_PAID');
  assert.ok(order.fulfilled_at);
});

test('items without a file still get a confirmation email without download links', DB, async () => {
  const o = await paidOrder({withFile: false}), s = sender();
  assert.equal(await dispatchFulfillmentEmail(s.send, o.emailId), 'sent');
  assert.equal(tokenFrom(s.calls[0].payload), undefined);
  assert.equal(Number((await db('store_download').where({order_id: o.id}).count().first()).count), 0);
});

test('queue consumer retries orphan messages briefly, ignores bad ids, dispatches pending jobs', DB, async () => {
  const {consumeFulfillment, FulfillmentRetry} = require('../dist/services/orderFulfillmentQueue.service');
  await consumeFulfillment({emailId: 'nope'}, new Date());
  await assert.rejects(consumeFulfillment({emailId: crypto.randomUUID()}, new Date()), FulfillmentRetry);
  await consumeFulfillment({emailId: crypto.randomUUID()}, new Date(Date.now() - 300_000));
  const o = await paidOrder(); const seen = [];
  await consumeFulfillment({emailId: o.emailId}, new Date(), async (_send, id) => { seen.push(id); await db('store_order_email').where({id}).update({status: 'Sent'}); return 'sent'; });
  assert.deepEqual(seen, [o.emailId]);
});

test('fix: fulfillment sweep requires CRON_SECRET and dispatches pending jobs', DB, async () => {
  const sweep = (auth) => fetch(`${base}/api/internal/fulfillment-sweep`, {headers: auth ? {Authorization: auth} : {}});
  delete process.env.CRON_SECRET;
  assert.equal((await sweep('Bearer x')).status, 503);
  process.env.CRON_SECRET = 'cron-secret-test-only-1234567890';
  assert.equal((await sweep()).status, 401);
  assert.equal((await sweep('Bearer wrong')).status, 401);
  const {sweepFulfillment} = require('../dist/services/orderFulfillmentQueue.service');
  const o = await paidOrder(); const sent = [];
  const result = await sweepFulfillment(async (_send, id) => { if (sent.length) return 'idle'; sent.push(id); await db('store_order_email').where({id: o.emailId}).update({status: 'Sent'}); return 'sent'; }, 5);
  assert.deepEqual(result, {sent: 1, other: 0}); assert.equal(sent.length, 1);
  // Authorized call with email config removed: the sweep can never reach Resend from tests.
  const key = process.env.RESEND_API_KEY; delete process.env.RESEND_API_KEY;
  try {
    const r = await sweep('Bearer cron-secret-test-only-1234567890');
    const body = await r.json();
    assert.ok([200, 503].includes(r.status)); assert.notEqual(body.code, 'UNAUTHORIZED'); assert.notEqual(body.code, 'CRON_NOT_CONFIGURED');
    // public schema has no public_media_objects table: the reconcile step reports itself disabled.
    if (r.status === 200) assert.deepEqual(body.publicMedia, {added: 0, removed: 0, skipped: 0, failed: 0, pending: 0, enabled: false});
  } finally { process.env.RESEND_API_KEY = key; }
});

test('fix: stale pending fulfillment for a paid order is re-published, fresh ones are not', DB, async () => {
  const {republishStaleFulfillment} = require('../dist/services/orderFulfillmentQueue.service');
  const o = await paidOrder(); const published = [];
  await republishStaleFulfillment(o.id, async id => published.push(id));
  assert.deepEqual(published, []);
  await db('store_order_email').where({id: o.emailId}).update({created_at: new Date(Date.now() - 3 * 60_000)});
  await republishStaleFulfillment(o.id, async id => published.push(id));
  assert.deepEqual(published, [o.emailId]);
});

test('fix2: an unsent delivery past its retry window is renewed and sent, not cancelled', DB, async () => {
  const o = await paidOrder(), s = sender();
  await db('store_order_email').where({id: o.emailId}).update({expires_at: new Date(Date.now() - 60_000)});
  assert.equal(await dispatchFulfillmentEmail(s.send, o.emailId), 'sent');
  assert.equal(s.calls.length, 1);
  assert.equal((await db('store_order').where({id: o.id}).first()).status, 'FULFILLED');
});

test('fix2: jobs that exhaust their attempts end Failed (visible), not Cancelled', DB, async () => {
  const o = await paidOrder();
  await db('store_order_email').where({id: o.emailId}).update({attempts: 6});
  assert.equal(await dispatchFulfillmentEmail(sender().send, o.emailId), 'failed');
  assert.equal((await db('store_order_email').where({id: o.emailId}).first()).status, 'Failed');
});

test('fix2: missing email config records an error and backs off instead of throwing', DB, async () => {
  const o = await paidOrder(), s = sender();
  const saved = process.env.PUBLIC_API_URL; delete process.env.PUBLIC_API_URL;
  try {
    assert.equal(await dispatchFulfillmentEmail(s.send, o.emailId), 'retry');
  } finally { process.env.PUBLIC_API_URL = saved; }
  const job = await db('store_order_email').where({id: o.emailId}).first();
  assert.equal(job.status, 'Pending'); assert.equal(job.attempts, 1); assert.equal(job.error_code, 'EMAIL_CONFIG_UNAVAILABLE');
  assert.ok(new Date(job.next_attempt_at) > new Date()); assert.equal(s.calls.length, 0);
  assert.equal(Number((await db('store_download').where({order_id: o.id}).count().first()).count), 0);
});

test('nit2: fulfillment sweep stops when its time budget is used up', async () => {
  const {sweepFulfillment} = require('../dist/services/orderFulfillmentQueue.service');
  let clock = 0, calls = 0;
  const result = await sweepFulfillment(async () => { calls++; clock += 15_000; return 'sent'; }, 20, {budgetMs: 40_000, now: () => clock});
  assert.equal(calls, 3); assert.deepEqual(result, {sent: 3, other: 0});
});

test('fulfillment sweep reports public media reconcile and survives its failure', async () => {
  // The route looks both services up at call time, so stubbing the exports isolates it from DB, Resend and Storage.
  const queue = require('../dist/services/orderFulfillmentQueue.service'), media = require('../dist/services/publicMedia.service');
  const original = {sweep: queue.sweepFulfillment, reconcile: media.reconcilePublicMedia, secret: process.env.CRON_SECRET, error: console.error};
  const sweep = () => fetch(`${base}/api/internal/fulfillment-sweep`, {headers: {Authorization: 'Bearer cron-secret-test-only-1234567890'}});
  const logged = [];
  process.env.CRON_SECRET = 'cron-secret-test-only-1234567890';
  queue.sweepFulfillment = async () => ({sent: 2, other: 1});
  try {
    let options;
    media.reconcilePublicMedia = async (opts) => { options = opts; return {added: 1, removed: 2, skipped: 3, failed: 4, pending: 5, enabled: true}; };
    const before = Date.now();
    let r = await sweep();
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), {sent: 2, other: 1, publicMedia: {added: 1, removed: 2, skipped: 3, failed: 4, pending: 5, enabled: true}});
    // Reconcile gets a 45 s budget measured from the start of the request (function maxDuration is 60 s).
    assert.ok(options.deadline >= before + 45000 && options.deadline <= Date.now() + 45000);
    media.reconcilePublicMedia = async () => { throw Object.assign(new Error('postgres://user:secret@db/x'), {code: 'ECONNREFUSED'}); };
    console.error = (...args) => logged.push(args);
    r = await sweep();
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), {sent: 2, other: 1, publicMedia: {error: 'RECONCILE_FAILED'}});
    assert.deepEqual(logged, [['public-media reconcile failed', {code: 'ECONNREFUSED'}]]);
    // A failed sweep keeps its own 503 response.
    queue.sweepFulfillment = async () => { throw new Error('down'); };
    r = await sweep();
    assert.equal(r.status, 503); assert.deepEqual(await r.json(), {code: 'SWEEP_FAILED'});
  } finally {
    console.error = original.error; queue.sweepFulfillment = original.sweep; media.reconcilePublicMedia = original.reconcile;
    if (original.secret === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = original.secret;
  }
});
