const {test} = require('node:test');
const assert = require('node:assert/strict');
const {Client} = require('pg');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const migration = fs.readFileSync(path.join(__dirname, '../src/database/migrations/20261125170000_store_order_phone.sql'), 'utf8');

test('store order phone migration: optional, format-checked, idempotent, still private', {skip: process.env.LAH_DB_TEST !== '1'}, async () => {
  const client = new Client({connectionString: require('../scripts/local-test-db.cjs')});
  await client.connect();
  try {
    await client.query('BEGIN');
    for (const role of ['anon', 'authenticated']) {
      if (!(await client.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role])).rowCount) await client.query(`CREATE ROLE ${role} NOLOGIN`);
    }
    await client.query(migration);
    await client.query(migration); // idempotent
    const order = phone => {
      const code = 'LAH' + crypto.randomBytes(5).toString('hex').toUpperCase();
      return client.query(`INSERT INTO public.store_order (id, order_code, status, customer_email, customer_name, total, status_token_hash, transfer_content, expires_at, customer_phone)
        VALUES ($1,$2,'PENDING_PAYMENT','a@b.co','A',1000,$3,$2,now(),$4) RETURNING customer_phone`, [crypto.randomUUID(), code, crypto.randomBytes(32).toString('hex'), phone]);
    };
    assert.equal((await order(null)).rows[0].customer_phone, null);
    assert.equal((await order('+84901234567')).rows[0].customer_phone, '+84901234567');
    for (const bad of ['090 123 4567', '12345', '+84abc456789']) {
      await client.query('SAVEPOINT s');
      await assert.rejects(() => order(bad), {code: '23514'}, bad);
      await client.query('ROLLBACK TO SAVEPOINT s');
    }
    for (const role of ['anon', 'authenticated']) {
      const p = (await client.query("SELECT has_column_privilege($1,'public.store_order','customer_phone','SELECT') s", [role])).rows[0];
      assert.equal(p.s, false, role);
    }
  } finally { await client.query('ROLLBACK'); await client.end(); }
});
