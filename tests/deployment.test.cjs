const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createCorsMiddleware } = require('../dist/utils/cors.util');

test('deployment CORS accepts exact configured origins and preflight, rejects lookalikes without 500', async () => {
  const app = express();
  app.use(createCorsMiddleware(' https://www.leeanhhuy.com, https://admin.leeanhhuy.com ,'));
  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/health`;
  try {
    for (const origin of ['https://www.leeanhhuy.com', 'https://admin.leeanhhuy.com']) {
      const r = await fetch(url, { headers: { Origin: origin } });
      assert.equal(r.status, 200);
      assert.equal(r.headers.get('access-control-allow-origin'), origin);
      const preflight = await fetch(url, { method: 'OPTIONS', headers: {
        Origin: origin, 'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization,content-type',
      } });
      assert.equal(preflight.status, 204);
      assert.match(preflight.headers.get('access-control-allow-headers'), /Authorization/);
      // Checkout sends an Idempotency-Key from the public site.
      assert.match(preflight.headers.get('access-control-allow-headers'), /Idempotency-Key/);
    }
    for (const origin of ['https://admin.leeanhhuy.com.evil.example', 'null', 'http://admin.leeanhhuy.com']) {
      const r = await fetch(url, { headers: { Origin: origin } });
      assert.equal(r.status, 403);
      assert.equal(r.headers.get('access-control-allow-origin'), null);
    }
    assert.equal((await fetch(url)).status, 200);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
