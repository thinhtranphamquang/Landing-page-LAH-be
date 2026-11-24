const {test} = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {createVietqrClient, readVietqrConfig, VietqrError} = require('../dist/services/vietqr.client');

const cfg = {apiBase: 'https://dev.vietqr.org/vqr', username: 'vq-user', password: 'vq-pass', bankCode: 'MB', bankAccount: '0123456789', accountName: 'LEE ANH HUY'};
const json = (status, body) => new Response(JSON.stringify(body), {status, headers: {'Content-Type': 'application/json'}});
const QR = {bankCode: 'MB', bankName: 'MBBank', bankAccount: '0123456789', userBankName: 'LEE ANH HUY', amount: '6868', content: 'LAH0123456789', qrCode: '000201010212...', qrLink: 'https://vietqr.vn/q/x', transactionRefId: 'ref-1', orderId: 'LAH0123456789'};
function fake(routes) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({url, init, body: init.body ? JSON.parse(init.body) : undefined});
    const handler = routes[new URL(url).pathname];
    if (!handler) throw new Error('unexpected ' + url);
    return handler(calls.at(-1), calls);
  };
  return {fetch, calls};
}
const token = (n = 1) => () => json(200, {access_token: 'tok' + n, token_type: 'Bearer', expires_in: 300});

test('readVietqrConfig returns null unless every VietQR variable is set and base is https', () => {
  const env = {VIETQR_API_BASE: cfg.apiBase, VIETQR_USERNAME: 'u', VIETQR_PASSWORD: 'p', VIETQR_BANK_CODE: 'MB', VIETQR_BANK_ACCOUNT: '0123456789', VIETQR_ACCOUNT_NAME: 'LEE ANH HUY'};
  assert.deepEqual(readVietqrConfig(env), {apiBase: cfg.apiBase, username: 'u', password: 'p', bankCode: 'MB', bankAccount: '0123456789', accountName: 'LEE ANH HUY'});
  for (const key of Object.keys(env)) assert.equal(readVietqrConfig({...env, [key]: ''}), null, key);
  assert.equal(readVietqrConfig({...env, VIETQR_API_BASE: 'http://dev.vietqr.org/vqr'}), null);
  assert.equal(readVietqrConfig({...env, VIETQR_ACCOUNT_NAME: 'Lê Anh Huy'}), null);
});

test('getToken sends Basic auth and caches until expiry-30s', async () => {
  let now = 1_000_000;
  const f = fake({'/vqr/api/token_generate': token()});
  const client = createVietqrClient(cfg, {fetch: f.fetch, now: () => now});
  assert.equal(await client.getToken(), 'tok1');
  assert.equal(f.calls[0].init.method, 'POST');
  assert.equal(f.calls[0].init.headers.Authorization, 'Basic ' + Buffer.from('vq-user:vq-pass').toString('base64'));
  now += 269_000; await client.getToken(); assert.equal(f.calls.length, 1);
  now += 2_000; await client.getToken(); assert.equal(f.calls.length, 2);
});

test('generateQr sends qrType 0, transType C, numeric amount and parses string amount', async () => {
  const f = fake({'/vqr/api/token_generate': token(), '/vqr/api/qr/generate-customer': () => json(200, QR)});
  const qr = await createVietqrClient(cfg, {fetch: f.fetch}).generateQr({orderCode: 'LAH0123456789', amount: 6868, content: 'LAH0123456789'});
  const call = f.calls[1];
  assert.equal(call.init.headers.Authorization, 'Bearer tok1');
  assert.deepEqual(call.body, {bankCode: 'MB', bankAccount: '0123456789', userBankName: 'LEE ANH HUY', content: 'LAH0123456789', qrType: 0, amount: 6868, orderId: 'LAH0123456789', transType: 'C'});
  assert.deepEqual(qr, {qrCode: QR.qrCode, qrLink: QR.qrLink, bankCode: 'MB', bankName: 'MBBank', bankAccount: '0123456789', userBankName: 'LEE ANH HUY', transactionRefId: 'ref-1'});
});

test('generateQr rejects orderId > 13, content > 23 or with accents, non-integer amount, without calling VietQR', async () => {
  const f = fake({});
  const client = createVietqrClient(cfg, {fetch: f.fetch});
  for (const input of [{orderCode: 'LAH01234567890', amount: 1, content: 'X'}, {orderCode: 'LAH1', amount: 1, content: 'X'.repeat(24)},
    {orderCode: 'LAH1', amount: 1, content: 'Đơn'}, {orderCode: 'LAH1', amount: 1.5, content: 'X'}, {orderCode: 'LAH1', amount: 0, content: 'X'}]) {
    await assert.rejects(client.generateQr(input), e => e instanceof VietqrError && e.code === 'INVALID_INPUT' && !e.retryable);
  }
  assert.equal(f.calls.length, 0);
});

test('E74 triggers one token refresh then succeeds; a second E74 fails', async () => {
  let n = 0, attempts = 0;
  const f = fake({'/vqr/api/token_generate': () => json(200, {access_token: 'tok' + (++n), token_type: 'Bearer', expires_in: 300}),
    '/vqr/api/qr/generate-customer': call => (++attempts === 1 ? json(400, {status: 'FAILED', message: 'E74'}) : json(200, QR))});
  const client = createVietqrClient(cfg, {fetch: f.fetch});
  await client.generateQr({orderCode: 'LAH0123456789', amount: 1, content: 'LAH0123456789'});
  assert.equal(f.calls.filter(c => c.url.endsWith('generate-customer')).at(-1).init.headers.Authorization, 'Bearer tok2');
  const g = fake({'/vqr/api/token_generate': token(), '/vqr/api/qr/generate-customer': () => json(400, {status: 'FAILED', message: 'E74'})});
  await assert.rejects(createVietqrClient(cfg, {fetch: g.fetch}).generateQr({orderCode: 'LAH0123456789', amount: 1, content: 'X'}), {code: 'E74'});
});

test('VietQR errors map to codes: FAILED message, HTTP 5xx retryable, timeout and network retryable, bad payload', async () => {
  const run = handler => createVietqrClient(cfg, {fetch: fake({'/vqr/api/token_generate': token(), '/vqr/api/qr/generate-customer': handler}).fetch})
    .generateQr({orderCode: 'LAH0123456789', amount: 1, content: 'X'});
  await assert.rejects(run(() => json(400, {status: 'FAILED', message: 'E165'})), e => e.code === 'E165' && !e.retryable);
  await assert.rejects(run(() => new Response('<html>', {status: 502})), e => e.code === 'HTTP_502' && e.retryable);
  await assert.rejects(run(() => { throw Object.assign(new Error('t'), {name: 'TimeoutError'}); }), e => e.code === 'TIMEOUT' && e.retryable);
  await assert.rejects(run(() => { throw new TypeError('fetch failed'); }), e => e.code === 'NETWORK' && e.retryable);
  await assert.rejects(run(() => json(200, {status: 'SUCCESS'})), e => e.code === 'INVALID_RESPONSE');
  await assert.rejects(createVietqrClient(cfg, {fetch: fake({'/vqr/api/token_generate': () => json(400, {status: 'FAILED', message: 'E76'})}).fetch}).getToken(), {code: 'E76'});
});

test('every request uses an 8s timeout signal and never follows redirects', async () => {
  const f = fake({'/vqr/api/token_generate': token(), '/vqr/api/qr/generate-customer': () => json(200, QR)});
  await createVietqrClient(cfg, {fetch: f.fetch}).generateQr({orderCode: 'LAH0123456789', amount: 1, content: 'X'});
  for (const c of f.calls) { assert.ok(c.init.signal instanceof AbortSignal); assert.equal(c.init.redirect, 'error'); }
});

test('checkOrder sends checkSum md5(bankAccount + username) and normalizes rows', async () => {
  const f = fake({'/vqr/api/token_generate': token(), '/vqr/api/transactions/check-order': () => json(200, [
    {referenceNumber: 'FT1', orderId: 'LAH0123456789', amount: '6868', content: 'LAH0123456789', transType: 'C', status: 1, type: 0, timeCreated: 1757342000, timePaid: 1757342061},
  ])});
  const rows = await createVietqrClient(cfg, {fetch: f.fetch}).checkOrder('LAH0123456789');
  assert.deepEqual(f.calls[1].body, {bankAccount: '0123456789', type: '0', value: 'LAH0123456789', checkSum: crypto.createHash('md5').update('0123456789' + 'vq-user').digest('hex')});
  assert.deepEqual(rows, [{orderId: 'LAH0123456789', referenceNumber: 'FT1', amount: 6868, status: 1, timePaid: 1757342061}]);
});
