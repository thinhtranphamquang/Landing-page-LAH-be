const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
process.env.DATABASE_URL = require('../scripts/local-test-db.cjs');
process.env.DB_SSL = 'false';
const app = require('../dist/index').default;
const db = require('../dist/utils/db.util').default;
// A developer .env may hold SePay Test-mode values; each test enables the providers it needs.
disableSepay();
const {transition, OrderStateError} = require('../dist/services/orderState');
const DB = process.env.LAH_DB_TEST === '1';

// Local stand-in for VietQR: records requests, can be told to fail.
const vietqr = {requests: [], fail: null, server: null, checkRows: () => []};
let server, base;
before(async () => {
  vietqr.server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const json = body ? JSON.parse(body) : undefined;
      vietqr.requests.push({path: req.url, body: json});
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/vqr/api/token_generate') return res.end(JSON.stringify({access_token: 'tok', token_type: 'Bearer', expires_in: 300}));
      if (req.url === '/vqr/api/qr/generate-customer') {
        if (vietqr.fail) { res.statusCode = 400; return res.end(JSON.stringify({status: 'FAILED', message: vietqr.fail})); }
        return res.end(JSON.stringify({bankCode: 'MB', bankName: 'MBBank', bankAccount: json.bankAccount, userBankName: json.userBankName, amount: String(json.amount), content: json.content, qrCode: 'QR:' + json.orderId, qrLink: null, transactionRefId: 'ref-' + json.orderId}));
      }
      if (req.url === '/vqr/api/transactions/check-order') return res.end(JSON.stringify(vietqr.checkRows(json.value)));
      res.statusCode = 404; res.end('{}');
    });
  });
  await new Promise(r => vietqr.server.listen(0, '127.0.0.1', r));
  server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(async () => {
  if (DB) await db('product_digital_asset').whereIn('product_id', [ids.pdf, ids.free]).del();
  await new Promise(r => server.close(r)); await new Promise(r => vietqr.server.close(r)); await db.destroy();
});
function enable() {
  Object.assign(process.env, {CHECKOUT_ENABLED: 'true', VIETQR_API_BASE: `http://127.0.0.1:${vietqr.server.address().port}/vqr`, VIETQR_USERNAME: 'u', VIETQR_PASSWORD: 'p',
    VIETQR_BANK_CODE: 'MB', VIETQR_BANK_ACCOUNT: '0123456789', VIETQR_ACCOUNT_NAME: 'LEE ANH HUY'});
}
const customer = {email: 'Fan@Example.com', fullName: 'Fan LAH'};
const checkout = (body, key = crypto.randomUUID()) => fetch(base + '/checkout', {method: 'POST', headers: {'Content-Type': 'application/json', ...(key ? {'Idempotency-Key': key} : {})}, body: JSON.stringify(body)});
const qrCalls = () => vietqr.requests.filter(r => r.path.endsWith('generate-customer'));
const suffix = crypto.randomBytes(4).toString('hex');
const ids = {pdf: 'ord-pdf-' + suffix, book: 'ord-book-' + suffix, sold: 'ord-sold-' + suffix, free: 'ord-free-' + suffix};
async function fixtures() {
  await db('category').insert({category_id: 'music', label: 'MUSIC'}).onConflict('category_id').ignore();
  const p = {category_id: 'music', title: 'Songbook PDF', type: 'PDF', delivery_type: 'DIGITAL', price: 99000, status: 'AVAILABLE', ships_on: 'Email', image_url: '/c.png', availability_note: 'Now', description: ['PDF'], href: '/store'};
  await db('product').insert([{...p, product_id: ids.pdf}, {...p, product_id: ids.book, delivery_type: 'PHYSICAL'}, {...p, product_id: ids.sold, status: 'SOLD_OUT'}, {...p, product_id: ids.free, price: 0}]).onConflict('product_id').ignore();
  await db('product_digital_asset').insert([ids.pdf, ids.free].map(product_id => ({
    product_id, file_path: crypto.randomUUID() + '.pdf',
  }))).onConflict('product_id').ignore();
}

test('normalisePhone: blank is null, separators dropped, bad input refused', () => {
  const {normalisePhone} = require('../dist/services/order.service');
  for (const blank of [undefined, null, '', '   ']) assert.equal(normalisePhone(blank), null);
  assert.equal(normalisePhone(' +84 (90) 123-4567 '), '+84901234567');
  assert.equal(normalisePhone('090.123.4567'), '0901234567');
  for (const bad of ['12345', '12ab345678', '+' + '1'.repeat(16), '++84901234567', 84901234567]) assert.equal(normalisePhone(bad), false, String(bad));
});

test('transition allows only the documented order state machine', () => {
  for (const [from, to] of [['PENDING_PAYMENT', 'PAID'], ['PENDING_PAYMENT', 'EXPIRED'], ['PENDING_PAYMENT', 'NEEDS_REVIEW'], ['PENDING_PAYMENT', 'PAYMENT_INIT_FAILED'],
    ['EXPIRED', 'NEEDS_REVIEW'], ['EXPIRED', 'PAID'], ['PAID', 'FULFILLED'], ['NEEDS_REVIEW', 'PAID'], ['NEEDS_REVIEW', 'REFUNDED'], ['NEEDS_REVIEW', 'CANCELLED'], ['PAID', 'NEEDS_REVIEW'], ['FULFILLED', 'NEEDS_REVIEW']]) transition(from, to);
  for (const [from, to] of [['PAID', 'PENDING_PAYMENT'], ['FULFILLED', 'PAID'], ['REFUNDED', 'PAID'], ['CANCELLED', 'NEEDS_REVIEW'], ['PAYMENT_INIT_FAILED', 'PAID'], ['PENDING_PAYMENT', 'FULFILLED']])
    assert.throws(() => transition(from, to), OrderStateError, `${from}->${to}`);
});

test('checkout stays 503 CHECKOUT_NOT_READY when flag off even with full config', async () => {
  enable(); process.env.CHECKOUT_ENABLED = 'false';
  const r = await checkout({items: [{productId: 'x', quantity: 1}], customer, acceptTerms: true});
  assert.equal(r.status, 503); assert.equal((await r.json()).code, 'CHECKOUT_NOT_READY');
  enable(); delete process.env.VIETQR_ACCOUNT_NAME;
  assert.equal((await checkout({items: [{productId: 'x', quantity: 1}], customer, acceptTerms: true})).status, 503);
});

test('checkout validates body, terms, email and Idempotency-Key before touching the DB', async () => {
  enable();
  const good = {items: [{productId: 'x', quantity: 1}], customer, acceptTerms: true};
  for (const [body, key] of [[good, null], [good, 'not-a-uuid'], [{...good, acceptTerms: false}], [{...good, customer: {...customer, email: 'nope'}}],
    [{...good, customer: {...customer, fullName: ''}}], [{...good, customer: {...customer, fullName: 'x'.repeat(121)}}], [{...good, total: 1}], [{...good, items: [{productId: 'x', quantity: 1, price: 1}]}]]) {
    const r = await checkout(body, key === undefined ? crypto.randomUUID() : key);
    assert.equal(r.status, 400, JSON.stringify(body) + key); assert.equal((await r.json()).code, 'INVALID_CHECKOUT');
  }
});

test('order snapshots current DB price and returns QR, bank and transfer content', {skip: !DB}, async () => {
  enable(); await fixtures(); vietqr.fail = null;
  await db('product').where({product_id: ids.pdf}).update({price: 120000});
  const r = await checkout({items: [{productId: ids.pdf, quantity: 3}], customer: {...customer, phone: ' +84 (90) 123-4567 '}, acceptTerms: true});
  assert.equal(r.status, 201);
  const o = await r.json();
  assert.match(o.orderCode, /^LAH[0-9A-Z]{10}$/); assert.equal(o.transferContent, o.orderCode); assert.ok(o.transferContent.length <= 23);
  assert.equal(o.amount, 120000); assert.equal(o.currency, 'VND'); assert.equal(o.status, 'PENDING_PAYMENT'); assert.equal(o.qrCode, 'QR:' + o.orderCode);
  assert.deepEqual(o.bank, {bankCode: 'MB', bankName: 'MBBank', bankAccount: '0123456789', accountName: 'LEE ANH HUY'});
  assert.ok(Date.parse(o.expiresAt) - Date.now() > 14 * 60_000);
  assert.deepEqual(qrCalls().at(-1).body, {bankCode: 'MB', bankAccount: '0123456789', userBankName: 'LEE ANH HUY', content: o.orderCode, qrType: 0, amount: 120000, orderId: o.orderCode, transType: 'C'});
  const row = await db('store_order').where({id: o.orderId}).first();
  assert.equal(row.customer_email, 'fan@example.com'); assert.equal(Number(row.total), 120000);
  assert.equal(row.customer_phone, '+84901234567'); // optional phone stored normalised
  assert.deepEqual((await db('store_order_item').where({order_id: o.orderId})).map(i => [i.product_id, Number(i.unit_price), i.quantity, Number(i.line_total)]), [[ids.pdf, 120000, 1, 120000]]);
  assert.equal(JSON.stringify(o).includes(row.status_token_hash), false);
});

test('physical, sold-out and free carts are rejected with 409', {skip: !DB}, async () => {
  enable(); await fixtures();
  const before = qrCalls().length;
  const code = async items => { const r = await checkout({items, customer, acceptTerms: true}); assert.equal(r.status, 409); return r.json(); };
  assert.equal((await code([{productId: ids.pdf, quantity: 1}, {productId: ids.book, quantity: 1}])).code, 'PHYSICAL_NOT_SUPPORTED');
  assert.deepEqual(await code([{productId: ids.sold, quantity: 1}]), {code: 'CART_CHANGED', unavailableIds: [ids.sold], message: 'Some items are no longer available. Update your cart.'});
  assert.equal((await code([{productId: ids.free, quantity: 1}])).code, 'FREE_ORDER_NOT_SUPPORTED');
  assert.equal(qrCalls().length, before);
});

test('same Idempotency-Key returns same order without second generateQr, also when concurrent', {skip: !DB}, async () => {
  enable(); await fixtures(); vietqr.fail = null;
  const key = crypto.randomUUID(), body = {items: [{productId: ids.pdf, quantity: 1}], customer, acceptTerms: true};
  const before = qrCalls().length;
  const [a, b] = await Promise.all([checkout(body, key), checkout(body, key)]);
  const results = [[a.status, await a.json()], [b.status, await b.json()]];
  const created = results.find(([s]) => s === 201)?.[1];
  assert.ok(created, JSON.stringify(results));
  const other = results.find(([, o]) => o !== created);
  assert.ok(other[0] === 200 ? other[1].orderId === created.orderId : other[0] === 409 && other[1].code === 'ORDER_IN_PROGRESS', JSON.stringify(other));
  const c = await checkout(body, key); assert.equal(c.status, 200);
  assert.equal((await c.json()).orderId, created.orderId);
  assert.equal(qrCalls().length, before + 1);
  assert.equal(await db('store_order').where({order_code: created.orderCode}).count().first().then(r => Number(r.count)), 1);
});

test('generateQr failure → 502 QR_UNAVAILABLE and order PAYMENT_INIT_FAILED', {skip: !DB}, async () => {
  enable(); await fixtures(); vietqr.fail = 'E46';
  const key = crypto.randomUUID();
  const r = await checkout({items: [{productId: ids.pdf, quantity: 1}], customer, acceptTerms: true}, key);
  vietqr.fail = null;
  assert.equal(r.status, 502); assert.equal((await r.json()).code, 'QR_UNAVAILABLE');
  const row = await db('store_order').where({order_code: qrCalls().at(-1).body.orderId}).first();
  assert.equal(row.status, 'PAYMENT_INIT_FAILED');
  assert.equal((await checkout({items: [{productId: ids.pdf, quantity: 1}], customer, acceptTerms: true}, key)).status, 502);
});

test('status endpoint 404 on wrong token, lazily returns EXPIRED after expires_at', {skip: !DB}, async () => {
  enable(); await fixtures(); vietqr.fail = null;
  const key = crypto.randomUUID();
  const o = await (await checkout({items: [{productId: ids.pdf, quantity: 1}], customer, acceptTerms: true}, key)).json();
  const status = (id, token) => fetch(`${base}/checkout/orders/${id}?token=${encodeURIComponent(token)}`);
  for (const [id, token] of [[o.orderId, crypto.randomUUID()], [o.orderId, ''], [crypto.randomUUID(), key], ['not-a-uuid', key]]) {
    const r = await status(id, token); assert.equal(r.status, 404); assert.deepEqual(await r.json(), {code: 'ORDER_NOT_FOUND'});
  }
  let r = await status(o.orderId, key); assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await r.json(), {status: 'PENDING_PAYMENT', expiresAt: o.expiresAt, paidAt: null});
  await db('store_order').where({id: o.orderId}).update({expires_at: new Date(Date.now() - 1000)});
  r = await status(o.orderId, key); assert.equal((await r.json()).status, 'EXPIRED');
  assert.equal((await db('store_order').where({id: o.orderId}).first()).status, 'EXPIRED');
});

test('quote reports vietqr and opens checkout only for digital carts when enabled', {skip: !DB}, async () => {
  enable(); await fixtures();
  const quote = async items => (await fetch(base + '/checkout/quote', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({items})})).json();
  const digital = await quote([{productId: ids.pdf, quantity: 1}]);
  assert.deepEqual(digital.paymentMethods, [{id: 'VIETQR', label: 'VietQR'}]); assert.equal(digital.checkoutAvailable, true); assert.deepEqual(digital.blockers, []);
  const mixed = await quote([{productId: ids.pdf, quantity: 1}, {productId: ids.book, quantity: 1}]);
  assert.equal(mixed.checkoutAvailable, false); assert.ok(mixed.blockers.includes('PHYSICAL_NOT_SUPPORTED'));
  process.env.CHECKOUT_ENABLED = 'false';
  const off = await quote([{productId: ids.pdf, quantity: 1}]);
  assert.equal(off.checkoutAvailable, false); assert.deepEqual(off.blockers, ['PAYMENT_NOT_READY']);
});

test('status poll reconciles with check-order once an order has been pending for 60s', {skip: !DB}, async () => {
  enable(); await fixtures(); vietqr.fail = null;
  const key = crypto.randomUUID();
  const o = await (await checkout({items: [{productId: ids.pdf, quantity: 1}], customer, acceptTerms: true}, key)).json();
  vietqr.checkRows = code => code === o.orderCode ? [{orderId: code, referenceNumber: 'FT-poll-' + code, amount: o.amount, status: 1, timePaid: Math.floor(Date.now() / 1000)}] : [];
  const poll = async () => (await (await fetch(`${base}/checkout/orders/${o.orderId}?token=${key}`)).json()).status;
  assert.equal(await poll(), 'PENDING_PAYMENT'); // younger than 60s: no VietQR call
  assert.equal(vietqr.requests.filter(r => r.path.endsWith('check-order') && r.body.value === o.orderCode).length, 0);
  await db('store_order').where({id: o.orderId}).update({created_at: new Date(Date.now() - 61_000)});
  assert.equal(await poll(), 'PAID');
  vietqr.checkRows = () => [];
});

test('FE checkout client contract: submitCheckout + getOrderStatus work against the real API', {skip: !DB}, async () => {
  const {pathToFileURL} = require('node:url'); const path = require('node:path');
  const {createCheckoutApi} = await import(pathToFileURL(path.resolve('../Landing-page-LAH-fe/src/services/checkoutApiCore.js')).href);
  enable(); await fixtures(); vietqr.fail = null;
  // Minimal axios-shaped adapter over fetch.
  const call = async (method, url, body, config = {}) => {
    const q = config.params ? '?' + new URLSearchParams(config.params) : '';
    const r = await fetch(base + url + q, {method, headers: {'Content-Type': 'application/json', ...(config.headers || {})}, body: body === undefined ? undefined : JSON.stringify(body)});
    const data = await r.json();
    if (!r.ok) throw {response: {status: r.status, data}};
    return {status: r.status, data};
  };
  const api = createCheckoutApi({post: (u, b, c) => call('POST', u, b, c), get: (u, c) => call('GET', u, undefined, c)});
  const key = crypto.randomUUID();
  const created = await api.submitCheckout({items: [{id: ids.pdf, quantity: 1, price: 1}], customer: {email: 'fe@example.com', fullName: 'FE'}, idempotencyKey: key});
  assert.equal(created.ok, true, JSON.stringify(created));
  assert.deepEqual(await api.getOrderStatus(created.order.orderId, key), {ok: true, status: 'PENDING_PAYMENT', expiresAt: created.order.expiresAt, paidAt: null});
  const physical = await api.submitCheckout({items: [{id: ids.book, quantity: 1}], customer: {email: 'fe@example.com', fullName: 'FE'}, idempotencyKey: crypto.randomUUID()});
  assert.equal(physical.code, 'PHYSICAL_NOT_SUPPORTED');
});

test('fix: stale PENDING order without QR is failed after 60s and returns QR_UNAVAILABLE', {skip: !DB}, async () => {
  enable(); await fixtures();
  const key = crypto.randomUUID(), code = require('../dist/services/order.service').newOrderCode();
  await db('store_order').insert({id: crypto.randomUUID(), order_code: code, status: 'PENDING_PAYMENT', customer_email: 'fan@example.com', customer_name: 'Fan', total: 1000,
    status_token_hash: crypto.createHash('sha256').update(key).digest('hex'), transfer_content: code, expires_at: new Date(Date.now() + 600_000), created_at: new Date(Date.now() - 61_000)});
  const r = await checkout({items: [{productId: ids.pdf, quantity: 1}], customer, acceptTerms: true}, key);
  assert.equal(r.status, 502); assert.equal((await r.json()).code, 'QR_UNAVAILABLE');
  assert.equal((await db('store_order').where({order_code: code}).first()).status, 'PAYMENT_INIT_FAILED');
});

test('fix: expiring order is reconciled with VietQR once before being marked EXPIRED', {skip: !DB}, async () => {
  enable(); await fixtures(); vietqr.fail = null;
  const key = crypto.randomUUID();
  const o = await (await checkout({items: [{productId: ids.pdf, quantity: 1}], customer, acceptTerms: true}, key)).json();
  await db('store_order').where({id: o.orderId}).update({expires_at: new Date(Date.now() - 5_000), last_reconciled_at: new Date()});
  vietqr.checkRows = code => code === o.orderCode ? [{orderId: code, referenceNumber: 'FT-exp-' + code, amount: o.amount, status: 1, timePaid: Math.floor((Date.now() - 20_000) / 1000)}] : [];
  const r = await fetch(`${base}/checkout/orders/${o.orderId}?token=${key}`);
  vietqr.checkRows = () => [];
  assert.equal((await r.json()).status, 'PAID');
});

test('fix: order total above the VietQR cap is rejected before creating an order', {skip: !DB}, async t => {
  enable(); await fixtures();
  await db('product').insert({product_id: ids.pdf + '-big', category_id: 'music', title: 'Big', type: 'PDF', delivery_type: 'DIGITAL', price: 99999999, status: 'AVAILABLE', ships_on: 'Email', image_url: '/c.png', availability_note: 'Now', description: ['x'], href: '/store'}).onConflict('product_id').ignore();
  const before = qrCalls().length;
  t.after(() => db('product').where({product_id: ids.pdf + '-big'}).del());
  await db('product_digital_asset').insert({product_id: ids.pdf + '-big', file_path: crypto.randomUUID() + '.pdf'});
  const r = await checkout({items: [{productId: ids.pdf + '-big', quantity: 1}, {productId: ids.pdf, quantity: 1}], customer, acceptTerms: true});
  assert.equal(r.status, 409); assert.equal((await r.json()).code, 'AMOUNT_TOO_LARGE');
  assert.equal(qrCalls().length, before);
});

test('nit4: an order superseded while its QR was being created fails cleanly, not as a VietQR error', {skip: !DB}, async () => {
  enable(); await fixtures();
  const {createOrder} = require('../dist/services/order.service');
  const errors = []; const original = console.error; console.error = m => errors.push(String(m));
  try {
    const client = {method: 'VIETQR', label: 'VietQR', findPaidTransactions: async () => [], createPayment: async ({orderCode}) => {
      await db('store_order').where({order_code: orderCode}).update({status: 'PAYMENT_INIT_FAILED', review_reason: 'QR_NOT_CREATED'});
      return {qrCode: 'QR', qrLink: null, bankCode: 'MB', bankName: 'MB', bankAccount: '0123456789', accountName: 'LEE ANH HUY', providerRef: null};
    }};
    await assert.rejects(createOrder({items: [{productId: ids.pdf, quantity: 1}], customer}, crypto.randomUUID(), client), {code: 'QR_UNAVAILABLE'});
  } finally { console.error = original; }
  assert.ok(errors.some(e => e.includes('order_superseded_during_qr')), errors.join('|'));
  assert.equal(errors.some(e => e.includes('vietqr_generate_failed')), false);
});


function enableSepay() {
  Object.assign(process.env, {SEPAY_WEBHOOK_SECRET: 'sepay-webhook-secret-test-only', SEPAY_BANK_BIN: '970422', SEPAY_BANK_ACCOUNT: '0987654321', SEPAY_ACCOUNT_NAME: 'LEE ANH HUY', SEPAY_BANK_NAME: 'MB Bank'});
}
function disableSepay() { for (const k of ['SEPAY_WEBHOOK_SECRET', 'SEPAY_BANK_BIN', 'SEPAY_BANK_ACCOUNT', 'SEPAY_ACCOUNT_NAME', 'SEPAY_BANK_NAME']) delete process.env[k]; }

test('sepay: quote lists every enabled payment method in display order', {skip: !DB}, async () => {
  enable(); enableSepay(); await fixtures();
  try {
    const q = await (await fetch(base + '/checkout/quote', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({items: [{productId: ids.pdf, quantity: 1}]})})).json();
    assert.deepEqual(q.paymentMethods, [{id: 'VIETQR', label: 'VietQR'}, {id: 'SEPAY', label: 'SePay'}]);
    assert.equal(q.checkoutAvailable, true);
  } finally { disableSepay(); }
});

test('sepay: order with paymentMethod SEPAY gets a locally built QR, no VietQR call, and stores the method', {skip: !DB}, async () => {
  enable(); enableSepay(); await fixtures();
  try {
    const before = qrCalls().length;
    const r = await checkout({items: [{productId: ids.pdf, quantity: 1}], customer, acceptTerms: true, paymentMethod: 'SEPAY'});
    assert.equal(r.status, 201);
    const o = await r.json();
    assert.equal(o.paymentMethod, 'SEPAY'); assert.equal(o.bank.bankAccount, '0987654321'); assert.equal(o.bank.bankName, 'MB Bank');
    assert.ok(o.qrCode.startsWith('000201010212')); assert.ok(o.qrCode.includes(o.orderCode));
    assert.equal(qrCalls().length, before);
    assert.equal((await db('store_order').where({id: o.orderId}).first()).payment_method, 'SEPAY');
  } finally { disableSepay(); }
});

test('sepay: a disabled or unknown payment method is refused', {skip: !DB}, async () => {
  enable(); disableSepay(); await fixtures();
  let r = await checkout({items: [{productId: ids.pdf, quantity: 1}], customer, acceptTerms: true, paymentMethod: 'SEPAY'});
  assert.equal(r.status, 409); assert.equal((await r.json()).code, 'PAYMENT_METHOD_UNAVAILABLE');
  r = await checkout({items: [{productId: ids.pdf, quantity: 1}], customer, acceptTerms: true, paymentMethod: 'PAYPAL'});
  assert.equal(r.status, 400);
  r = await checkout({items: [{productId: ids.pdf, quantity: 1}], customer, acceptTerms: true});
  assert.equal(r.status, 201); assert.equal((await r.json()).paymentMethod, 'VIETQR'); // default = first enabled
});
