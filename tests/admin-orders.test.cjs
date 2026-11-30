const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
process.env.DATABASE_URL = require('../scripts/local-test-db.cjs');
process.env.DB_SSL = 'false';
process.env.SUPABASE_PUBLISHABLE_KEY = 'orders-test-key';
const app = require('../dist/index').default;
const db = require('../dist/utils/db.util').default;
const {newOrderCode} = require('../dist/services/order.service');
const DB = {skip: process.env.LAH_DB_TEST !== '1'};

// Fake Supabase: Auth for requireAdmin, Storage for signed uploads/info/range reads.
const objects = new Map(), storageCalls = [];
let upstream, server, base;
before(async () => {
  upstream = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/auth/v1/user') {
      const role = req.headers.authorization === 'Bearer admin' ? 'admin' : 'member';
      return res.end(JSON.stringify({id: 'admin-user', email: 'admin@example.com', app_metadata: {role}}));
    }
    storageCalls.push({method: req.method, url: req.url, auth: req.headers.authorization, range: req.headers.range});
    let m;
    if ((m = /^\/storage\/v1\/object\/upload\/sign\/lah-store-files\/(.+)$/.exec(req.url))) return res.end(JSON.stringify({url: `/object/upload/sign/lah-store-files/${m[1]}?token=up`}));
    if ((m = /^\/storage\/v1\/object\/info\/lah-store-files\/(.+)$/.exec(req.url))) {
      const o = objects.get(m[1]); if (!o) { res.statusCode = 404; return res.end('{}'); }
      return res.end(JSON.stringify({size: o.size ?? o.data.length, content_type: o.type}));
    }
    if ((m = /^\/storage\/v1\/object\/authenticated\/lah-store-files\/(.+)$/.exec(req.url))) {
      const o = objects.get(m[1]); if (!o) { res.statusCode = 404; return res.end(); }
      res.setHeader('Content-Type', 'application/octet-stream'); return res.end(o.data.subarray(0, 64));
    }
    res.statusCode = 404; res.end('{}');
  });
  await new Promise(r => upstream.listen(0, '127.0.0.1', r));
  Object.assign(process.env, {SUPABASE_URL: `http://127.0.0.1:${upstream.address().port}`, SUPABASE_SERVICE_ROLE_KEY: 'service-role-test-only'});
  server = http.createServer(app); await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(async () => { await new Promise(r => server.close(r)); await new Promise(r => upstream.close(r)); await db.destroy(); });
const req = (method, path, token = 'admin', body) => fetch(base + path, {method, headers: {'Content-Type': 'application/json', ...(token ? {Authorization: 'Bearer ' + token} : {})}, ...(body !== undefined ? {body: JSON.stringify(body)} : {})});
const tag = crypto.randomBytes(3).toString('hex');
async function order(extra = {}, productId = 'p-' + tag) {
  const id = crypto.randomUUID(), code = newOrderCode();
  await db('store_order').insert({id, order_code: code, status: 'PENDING_PAYMENT', customer_email: `buyer-${tag}@example.com`, customer_name: 'Buyer', total: 70000,
    status_token_hash: crypto.randomBytes(32).toString('hex'), transfer_content: code, expires_at: new Date(Date.now() + 600_000), ...extra});
  await db('store_order_item').insert({order_id: id, product_id: productId, title: 'Item', unit_price: 70000, quantity: 1, line_total: 70000});
  return {id, code};
}
async function product() {
  await db('category').insert({category_id: 'music', label: 'MUSIC'}).onConflict('category_id').ignore();
  const id = 'adm-' + tag + '-' + crypto.randomBytes(2).toString('hex');
  await db('product').insert({product_id: id, category_id: 'music', title: 'PDF', type: 'PDF', delivery_type: 'DIGITAL', price: 1000, status: 'AVAILABLE', ships_on: 'Email', image_url: '/c.png', availability_note: 'Now', description: ['x'], href: '/store'});
  return id;
}

test('all admin order and store-file routes require a verified admin', async () => {
  const id = crypto.randomUUID();
  for (const [method, path, body] of [['GET', '/admin/orders'], ['GET', `/admin/orders/${id}`], ['GET', '/admin/orders/transactions'], ['POST', `/admin/orders/${id}/reconcile`, {}],
    ['POST', `/admin/orders/${id}/resend-email`, {}], ['POST', `/admin/orders/${id}/resolve`, {to: 'PAID', note: 'x'}], ['POST', '/admin/store-files/uploads', {size: 10, contentType: 'application/pdf'}],
    ['GET', '/admin/store-files/products'], ['GET', '/admin/store-files/products/x'], ['PUT', '/admin/store-files/products/x', {fileName: null, youtubeUrl: null}]]) {
    assert.equal((await req(method, path, null, body)).status, 401, path);
    assert.equal((await req(method, path, 'member', body)).status, 403, path);
  }
});

test('order list filters by status and search, pages, and never exposes token hashes', DB, async () => {
  const a = await order(), b = await order({status: 'NEEDS_REVIEW', review_reason: 'AMOUNT_MISMATCH'});
  let r = await req('GET', `/admin/orders?status=NEEDS_REVIEW&q=buyer-${tag}`);
  assert.equal(r.status, 200); assert.equal(r.headers.get('cache-control'), 'no-store');
  let body = await r.json();
  assert.deepEqual(body.items.map(o => o.id), [b.id]);
  assert.deepEqual(Object.keys(body.items[0]).sort(), ['createdAt', 'customerEmail', 'customerName', 'customerPhone', 'id', 'orderCode', 'paidAt', 'paymentMethod', 'reviewReason', 'status', 'total']);
  body = await (await req('GET', `/admin/orders?q=${a.code.toLowerCase()}`)).json();
  assert.deepEqual(body.items.map(o => o.id), [a.id]);
  assert.equal(JSON.stringify(body).includes('status_token'), false);
  assert.equal((await req('GET', '/admin/orders?status=BOGUS')).status, 400);
});

test('order detail includes items, transactions and email status; unknown id is 404', DB, async () => {
  const o = await order({status: 'PAID', paid_at: new Date()});
  await db('payment_transaction').insert({id: crypto.randomUUID(), reference_number: 'FT-adm-' + o.code, order_id: o.id, amount: 70000, trans_type: 'C', content: o.code, match_result: 'MATCHED', source: 'WEBHOOK', bank_account_last4: '6789'});
  await db('store_order_email').insert({id: crypto.randomUUID(), order_id: o.id, expires_at: new Date(Date.now() + 60_000), status: 'Failed', error_code: 'RESEND_HTTP_422', attempts: 1});
  const d = await (await req('GET', `/admin/orders/${o.id}`)).json();
  assert.equal(d.order.orderCode, o.code); assert.equal(d.items[0].title, 'Item');
  assert.equal(d.transactions[0].matchResult, 'MATCHED'); assert.equal(d.transactions[0].bankAccountLast4, '6789');
  assert.equal(d.emails[0].status, 'Failed'); assert.equal(d.emails[0].errorCode, 'RESEND_HTTP_422');
  assert.equal((await req('GET', `/admin/orders/${crypto.randomUUID()}`)).status, 404);
  assert.equal((await req('GET', '/admin/orders/not-a-uuid')).status, 404);
});

test('resolve only allowed from NEEDS_REVIEW; accepting payment queues delivery once', DB, async () => {
  const pending = await order();
  let r = await req('POST', `/admin/orders/${pending.id}/resolve`, 'admin', {to: 'PAID', note: 'checked'});
  assert.equal(r.status, 409); assert.equal((await r.json()).code, 'INVALID_TRANSITION');
  const review = await order({status: 'NEEDS_REVIEW', review_reason: 'LATE'});
  assert.equal((await req('POST', `/admin/orders/${review.id}/resolve`, 'admin', {to: 'PENDING_PAYMENT', note: 'x'})).status, 400);
  assert.equal((await req('POST', `/admin/orders/${review.id}/resolve`, 'admin', {to: 'PAID', note: ''})).status, 400);
  r = await req('POST', `/admin/orders/${review.id}/resolve`, 'admin', {to: 'PAID', note: 'Bank statement checked'});
  assert.equal(r.status, 200); assert.equal((await r.json()).status, 'PAID');
  const row = await db('store_order').where({id: review.id}).first();
  assert.ok(row.paid_at); assert.match(row.review_reason, /Bank statement checked/); assert.match(row.review_reason, /admin@example.com/);
  assert.equal(Number((await db('store_order_email').where({order_id: review.id}).count().first()).count), 1);
  const refund = await order({status: 'NEEDS_REVIEW', review_reason: 'AMOUNT_MISMATCH'});
  r = await req('POST', `/admin/orders/${refund.id}/resolve`, 'admin', {to: 'REFUNDED', note: 'Refunded via VietQR portal'});
  assert.equal((await r.json()).status, 'REFUNDED');
  assert.equal(Number((await db('store_order_email').where({order_id: refund.id}).count().first()).count), 0);
});

test('resend-email requires a paid order and queues a fresh job', DB, async () => {
  const unpaid = await order();
  assert.equal((await req('POST', `/admin/orders/${unpaid.id}/resend-email`, 'admin', {})).status, 409);
  const paid = await order({status: 'FULFILLED', paid_at: new Date()});
  await db('store_order_email').insert({id: crypto.randomUUID(), order_id: paid.id, expires_at: new Date(Date.now() + 60_000), status: 'Sent'});
  const r = await req('POST', `/admin/orders/${paid.id}/resend-email`, 'admin', {});
  assert.equal(r.status, 202);
  assert.equal(Number((await db('store_order_email').where({order_id: paid.id, status: 'Pending'}).count().first()).count), 1);
});

test('reconcile returns 503 when no payment provider is configured', DB, async () => {
  const o = await order();
  for (const k of ['VIETQR_API_BASE', 'VIETQR_USERNAME', 'SEPAY_WEBHOOK_SECRET']) delete process.env[k];
  const r = await req('POST', `/admin/orders/${o.id}/reconcile`, 'admin', {});
  assert.equal(r.status, 503); assert.equal((await r.json()).code, 'PAYMENT_PROVIDER_NOT_CONFIGURED');
});

test('unmatched transactions list shows money not tied to a payable order', DB, async () => {
  const ref = 'FT-unm-' + tag;
  await db('payment_transaction').insert({id: crypto.randomUUID(), reference_number: ref, amount: 12345, trans_type: 'C', content: 'random', match_result: 'UNKNOWN_ORDER', source: 'WEBHOOK'});
  const body = await (await req('GET', '/admin/orders/transactions')).json();
  const row = body.items.find(t => t.referenceNumber === ref);
  assert.equal(row.amount, 12345); assert.equal(row.matchResult, 'UNKNOWN_ORDER');
  assert.equal(body.items.some(t => t.matchResult === 'MATCHED'), false);
});

test('store file upload ticket validates PDF size/type and signs with the service key', async () => {
  for (const body of [{size: 0, contentType: 'application/pdf'}, {size: 51 * 1024 * 1024, contentType: 'application/pdf'}, {size: 10, contentType: 'image/png'}, {size: 10, contentType: 'application/pdf', extra: 1}]) {
    assert.equal((await req('POST', '/admin/store-files/uploads', 'admin', body)).status, 400, JSON.stringify(body));
  }
  const r = await req('POST', '/admin/store-files/uploads', 'admin', {size: 2048, contentType: 'application/pdf'});
  assert.equal(r.status, 201);
  const t = await r.json();
  assert.match(t.name, /^[a-f0-9-]{36}\.pdf$/);
  assert.equal(t.uploadUrl, `${process.env.SUPABASE_URL}/storage/v1/object/upload/sign/lah-store-files/${t.name}?token=up`);
  assert.equal(storageCalls.at(-1).auth, 'Bearer service-role-test-only');
});

test('saving a product file verifies the uploaded object is a PDF; YouTube link validated', DB, async () => {
  const pid = await product();
  const pdf = crypto.randomUUID() + '.pdf', fake = crypto.randomUUID() + '.pdf';
  objects.set(pdf, {data: Buffer.from('%PDF-1.7\n...'), type: 'application/pdf'});
  objects.set(fake, {data: Buffer.from('<html>'), type: 'application/pdf'});
  assert.equal((await req('PUT', `/admin/store-files/products/${pid}`, 'admin', {fileName: fake, youtubeUrl: null})).status, 422);
  assert.equal((await req('PUT', `/admin/store-files/products/${pid}`, 'admin', {fileName: crypto.randomUUID() + '.pdf', youtubeUrl: null})).status, 422);
  assert.equal((await req('PUT', `/admin/store-files/products/${pid}`, 'admin', {fileName: '../x.pdf', youtubeUrl: null})).status, 400);
  assert.equal((await req('PUT', `/admin/store-files/products/${pid}`, 'admin', {fileName: null, youtubeUrl: 'javascript:alert(1)'})).status, 400);
  assert.equal((await req('PUT', `/admin/store-files/products/missing-${tag}`, 'admin', {fileName: pdf, youtubeUrl: null})).status, 404);
  let r = await req('PUT', `/admin/store-files/products/${pid}`, 'admin', {fileName: pdf, youtubeUrl: 'https://youtu.be/abc'});
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), {productId: pid, fileName: pdf, fileSize: 12, youtubeUrl: 'https://youtu.be/abc'});
  r = await req('GET', `/admin/store-files/products/${pid}`);
  assert.deepEqual(await r.json(), {productId: pid, fileName: pdf, fileSize: 12, youtubeUrl: 'https://youtu.be/abc'});
  r = await req('PUT', `/admin/store-files/products/${pid}`, 'admin', {fileName: null, youtubeUrl: null});
  assert.deepEqual(await r.json(), {productId: pid, fileName: null, fileSize: null, youtubeUrl: null});
});

test('store file list returns only products that have a delivery PDF', DB, async () => {
  const withPdf = await product(), withoutPdf = await product(), videoOnly = await product();
  const pdf = crypto.randomUUID() + '.pdf';
  objects.set(pdf, {data: Buffer.from('%PDF-1.7 list'), type: 'application/pdf'});
  assert.equal((await req('PUT', `/admin/store-files/products/${withPdf}`, 'admin', {fileName: pdf, youtubeUrl: null})).status, 200);
  assert.equal((await req('PUT', `/admin/store-files/products/${videoOnly}`, 'admin', {fileName: null, youtubeUrl: 'https://youtu.be/abc'})).status, 200);
  const r = await req('GET', '/admin/store-files/products');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const ids = (await r.json()).items.map(item => item.productId);
  assert.ok(ids.includes(withPdf));
  assert.ok(!ids.includes(withoutPdf));
  assert.ok(!ids.includes(videoOnly));
});

test('paid order protects its product and existing PDF from removal', DB, async t => {
  const pid = await product();
  t.after(() => db('product').where({product_id: pid}).del());
  const paid = await order({status: 'FULFILLED', paid_at: new Date()}, pid);
  t.after(() => db('store_order').where({id: paid.id}).del());
  const [asset] = await db('product_digital_asset').insert({
    product_id: pid, file_path: crypto.randomUUID() + '.pdf', file_size: 1024,
  }).returning('*');

  const removed = await req('DELETE', '/products/' + pid);
  assert.equal(removed.status, 409);
  assert.equal((await removed.json()).code, 'PRODUCT_HAS_ORDERS');
  assert.ok(await db('product').where({product_id: pid}).first());

  const cleared = await req('PUT', '/admin/store-files/products/' + pid, 'admin', {fileName: null, youtubeUrl: null});
  assert.equal(cleared.status, 409);
  assert.equal((await cleared.json()).code, 'PRODUCT_HAS_ORDERS');
  assert.deepEqual(await db('product_digital_asset').where({product_id: pid}).first(), asset);
});

test('a recent unpaid order still protects its product; failed or old unpaid ones do not', DB, async t => {
  const pid = await product();
  t.after(() => db('product').where({product_id: pid}).del());
  const pending = await order({paid_at: null}, pid);
  t.after(() => db('store_order').where({id: pending.id}).del());
  const blocked = await req('DELETE', '/products/' + pid);
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).code, 'PRODUCT_HAS_ORDERS');
  // A QR that never got created, and an order expired days ago, can no longer be paid.
  await db('store_order').where({id: pending.id}).update({status: 'PAYMENT_INIT_FAILED'});
  const old = await order({status: 'EXPIRED', paid_at: null, created_at: new Date(Date.now() - 2 * 86_400_000)}, pid);
  t.after(() => db('store_order').where({id: old.id}).del());
  const removed = await req('DELETE', '/products/' + pid);
  assert.equal(removed.status, 200);
  assert.equal(await db('product').where({product_id: pid}).first(), undefined);
});

test('a sold pre-order without a PDF can still have its video link edited', DB, async t => {
  const pid = await product();
  t.after(() => db('product').where({product_id: pid}).del());
  const paid = await order({status: 'PAID', paid_at: new Date()}, pid);
  t.after(() => db('store_order').where({id: paid.id}).del());
  await db('product_digital_asset').insert({product_id: pid, file_path: null, youtube_url: 'https://youtu.be/old'});
  const saved = await req('PUT', '/admin/store-files/products/' + pid, 'admin', {fileName: null, youtubeUrl: 'https://youtu.be/new'});
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).youtubeUrl, 'https://youtu.be/new');
});

test('fix4: resolve→PAID does not queue a second email while one is pending', DB, async () => {
  const o = await order({status: 'NEEDS_REVIEW', paid_at: new Date(), review_reason: 'ALREADY_PAID'});
  await db('store_order_email').insert({id: crypto.randomUUID(), order_id: o.id, expires_at: new Date(Date.now() + 60_000), status: 'Pending'});
  assert.equal((await req('POST', `/admin/orders/${o.id}/resolve`, 'admin', {to: 'PAID', note: 'Double payment refunded'})).status, 200);
  assert.equal(Number((await db('store_order_email').where({order_id: o.id}).count().first()).count), 1);
});

test('fix4: resend-email nudges an existing pending email instead of cancelling an in-flight send', DB, async () => {
  const o = await order({status: 'PAID', paid_at: new Date()});
  const id = crypto.randomUUID();
  await db('store_order_email').insert({id, order_id: o.id, expires_at: new Date(Date.now() + 60_000), status: 'Pending', lease_id: crypto.randomUUID(), lease_until: new Date(Date.now() + 60_000), next_attempt_at: new Date(Date.now() + 600_000)});
  assert.equal((await req('POST', `/admin/orders/${o.id}/resend-email`, 'admin', {})).status, 202);
  const rows = await db('store_order_email').where({order_id: o.id});
  assert.equal(rows.length, 1); assert.equal(rows[0].status, 'Pending'); assert.ok(rows[0].lease_id);
  assert.ok(new Date(rows[0].next_attempt_at) <= new Date());
});

test('nit1: accepting review on an order whose email was already sent returns it to FULFILLED', DB, async () => {
  const o = await order({status: 'NEEDS_REVIEW', paid_at: new Date(), review_reason: 'ALREADY_PAID'});
  await db('store_order_email').insert({id: crypto.randomUUID(), order_id: o.id, expires_at: new Date(Date.now() + 60_000), status: 'Sent', sent_at: new Date()});
  const r = await req('POST', `/admin/orders/${o.id}/resolve`, 'admin', {to: 'PAID', note: 'Second transfer refunded'});
  assert.equal(r.status, 200); assert.equal((await r.json()).status, 'FULFILLED');
  const row = await db('store_order').where({id: o.id}).first();
  assert.equal(row.status, 'FULFILLED'); assert.ok(row.fulfilled_at);
});
