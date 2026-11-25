const {test} = require('node:test');
const assert = require('node:assert/strict');
const {crc16ccitt, buildVietQrPayload} = require('../dist/services/payments/vietqrPayload');
const {enabledProviders, getProvider} = require('../dist/services/payments/registry');
const {createSepayProvider, readSepayConfig} = require('../dist/services/payments/sepay.provider');
const {createVietqrProvider} = require('../dist/services/payments/vietqr.provider');

// Minimal EMVCo TLV parser for assertions.
function tlv(s) {
  const out = {};
  for (let i = 0; i < s.length;) { const id = s.slice(i, i + 2), len = Number(s.slice(i + 2, i + 4)); out[id] = s.slice(i + 4, i + 4 + len); i += 4 + len; }
  return out;
}
const SEPAY_ENV = {SEPAY_WEBHOOK_SECRET: 'w'.repeat(32), SEPAY_BANK_BIN: '970422', SEPAY_BANK_ACCOUNT: '0123456789', SEPAY_ACCOUNT_NAME: 'LEE ANH HUY', SEPAY_BANK_NAME: 'MB Bank'};
const VIETQR_ENV = {VIETQR_API_BASE: 'https://dev.vietqr.org/vqr', VIETQR_USERNAME: 'u', VIETQR_PASSWORD: 'p', VIETQR_BANK_CODE: 'MB', VIETQR_BANK_ACCOUNT: '0123456789', VIETQR_ACCOUNT_NAME: 'LEE ANH HUY'};

test('crc16ccitt matches the CCITT-FALSE check value', () => {
  assert.equal(crc16ccitt('123456789'), '29B1');
});

test('buildVietQrPayload produces a NAPAS dynamic transfer QR with a valid CRC', () => {
  const payload = buildVietQrPayload({bin: '970422', account: '0123456789', amount: 99000, content: 'LAH0123456789'});
  const top = tlv(payload);
  assert.equal(top['00'], '01'); assert.equal(top['01'], '12');
  const merchant = tlv(top['38']);
  assert.equal(merchant['00'], 'A000000727'); assert.equal(merchant['02'], 'QRIBFTTA');
  assert.deepEqual(tlv(merchant['01']), {'00': '970422', '01': '0123456789'});
  assert.equal(top['53'], '704'); assert.equal(top['54'], '99000'); assert.equal(top['58'], 'VN');
  assert.equal(tlv(top['62'])['08'], 'LAH0123456789');
  assert.ok(payload.endsWith('6304' + top['63']));
  assert.equal(top['63'], crc16ccitt(payload.slice(0, -4)));
});

test('buildVietQrPayload rejects invalid bank, account, amount or content', () => {
  const ok = {bin: '970422', account: '0123456789', amount: 1000, content: 'LAH0123456789'};
  for (const bad of [{bin: '97042'}, {account: '12ab'}, {account: '1'.repeat(20)}, {amount: 0}, {amount: 1.5}, {content: 'Đơn'}, {content: 'x'.repeat(26)}]) {
    assert.throws(() => buildVietQrPayload({...ok, ...bad}), JSON.stringify(bad));
  }
});

test('registry enables each method only when its configuration is complete', () => {
  assert.deepEqual(enabledProviders({}).map(p => p.method), []);
  assert.deepEqual(enabledProviders(SEPAY_ENV).map(p => p.method), ['SEPAY']);
  assert.deepEqual(enabledProviders(VIETQR_ENV).map(p => p.method), ['VIETQR']);
  assert.deepEqual(enabledProviders({...VIETQR_ENV, ...SEPAY_ENV}).map(p => p.method), ['VIETQR', 'SEPAY']);
  assert.equal(readSepayConfig({...SEPAY_ENV, SEPAY_WEBHOOK_SECRET: 'short'}), null);
  assert.equal(readSepayConfig({...SEPAY_ENV, SEPAY_ACCOUNT_NAME: 'Lê Anh Huy'}), null);
  assert.equal(getProvider('SEPAY', {}), null);
  assert.equal(getProvider('SEPAY', SEPAY_ENV).label, 'SePay');
});

test('SePay createPayment builds the QR locally with the configured MB account', async () => {
  const p = createSepayProvider(readSepayConfig(SEPAY_ENV), {fetch: async () => { throw new Error('no network expected'); }});
  const r = await p.createPayment({orderCode: 'LAH0123456789', amount: 50000, content: 'LAH0123456789'});
  assert.equal(r.bankAccount, '0123456789'); assert.equal(r.accountName, 'LEE ANH HUY'); assert.equal(r.bankName, 'MB Bank'); assert.equal(r.bankCode, '970422');
  assert.equal(tlv(tlv(r.qrCode)['62'])['08'], 'LAH0123456789'); assert.equal(tlv(r.qrCode)['54'], '50000');
  assert.equal(r.qrLink, null);
});

test('SePay findPaidTransactions queries the v2 API with Bearer token and keeps only matching credits', async () => {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({url: new URL(url), init});
    return new Response(JSON.stringify({status: 'success', data: [
      {id: 'u1', transaction_date: '2026-11-25 10:00:05', account_number: '0123456789', transfer_type: 'in', amount_in: 50000, transaction_content: 'IBFT LAH0123456789 chuyen tien', reference_number: 'FT1', code: 'LAH0123456789'},
      {id: 'u2', transaction_date: '2026-11-25 10:01:00', account_number: '0123456789', transfer_type: 'in', amount_in: 50000, transaction_content: 'other LAH9999999999', reference_number: 'FT2', code: 'LAH9999999999'},
      {id: 'u3', transaction_date: '2026-11-25 10:02:00', account_number: '0123456789', transfer_type: 'in', amount_in: 50000, transaction_content: 'lah0123456789', reference_number: '', code: null},
      {id: 'u4', transaction_date: '2026-11-25 10:03:00', account_number: '0123456789', transfer_type: 'out', amount_in: 0, transaction_content: 'LAH0123456789', reference_number: 'FT4', code: 'LAH0123456789'},
    ], meta: {pagination: {has_more: false}}}), {status: 200, headers: {'Content-Type': 'application/json'}});
  };
  const p = createSepayProvider(readSepayConfig({...SEPAY_ENV, SEPAY_API_TOKEN: 'tok'}), {fetch});
  const rows = await p.findPaidTransactions({orderCode: 'LAH0123456789', createdAt: new Date('2026-11-25T02:55:00Z')});
  const c = calls[0];
  assert.equal(c.url.origin + c.url.pathname, 'https://userapi.sepay.vn/v2/transactions');
  assert.equal(c.url.searchParams.get('transaction_content'), 'LAH0123456789');
  assert.equal(c.url.searchParams.get('transfer_type'), 'in');
  assert.equal(c.url.searchParams.get('transaction_date_from'), '2026-11-25 09:50:00'); // created_at - 5 min, Vietnam time
  assert.equal(c.init.headers.Authorization, 'Bearer tok');
  assert.deepEqual(rows.map(r => [r.referenceNumber, r.amount, r.providerTransactionId]), [['FT1', 50000, 'u1'], ['SEPAY-API-u3', 50000, 'u3']]);
  assert.equal(rows[0].paidAt.toISOString(), '2026-11-25T03:00:05.000Z');
  const noToken = createSepayProvider(readSepayConfig(SEPAY_ENV), {fetch: async () => { throw new Error('must not call'); }});
  assert.deepEqual(await noToken.findPaidTransactions({orderCode: 'LAH0123456789', createdAt: new Date()}), []);
});

test('VietQR provider maps check-order paid rows', async () => {
  const client = {generateQr: async () => ({qrCode: 'Q', qrLink: 'L', bankCode: 'MB', bankName: 'MBBank', bankAccount: '1', userBankName: 'A', transactionRefId: 'r'}),
    checkOrder: async code => [{orderId: code, referenceNumber: 'FT9', amount: 1000, status: 1, timePaid: 1764039605}, {orderId: code, referenceNumber: 'FT8', amount: 1000, status: 0, timePaid: null}]};
  const p = createVietqrProvider(client);
  assert.equal(p.method, 'VIETQR');
  assert.deepEqual((await p.createPayment({orderCode: 'LAH0123456789', amount: 1000, content: 'LAH0123456789'})).accountName, 'A');
  const rows = await p.findPaidTransactions({orderCode: 'LAH0123456789', createdAt: new Date()});
  assert.deepEqual(rows.map(r => [r.referenceNumber, r.amount]), [['FT9', 1000]]);
  assert.equal(rows[0].paidAt.getTime(), 1764039605000);
});
