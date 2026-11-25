const {test} = require('node:test');
const assert = require('node:assert/strict');
const {Client} = require('pg');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const migration = fs.readFileSync(path.join(__dirname, '../src/database/migrations/20261125090000_payment_providers.sql'), 'utf8');

test('payment providers migration: SEPAY allowed, payment_method constrained, still private', {skip: process.env.LAH_DB_TEST !== '1'}, async () => {
  const client = new Client({connectionString: require('../scripts/local-test-db.cjs')});
  await client.connect();
  try {
    await client.query('BEGIN');
    for (const role of ['anon', 'authenticated']) {
      if (!(await client.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role])).rowCount) await client.query(`CREATE ROLE ${role} NOLOGIN`);
    }
    await client.query(migration);
    await client.query(migration); // idempotent
    const save = async (fn, code) => { await client.query('SAVEPOINT s'); await assert.rejects(fn, {code}); await client.query('ROLLBACK TO SAVEPOINT s'); };
    const code = 'LAH' + crypto.randomBytes(5).toString('hex').toUpperCase();
    const order = (method) => client.query(`INSERT INTO public.store_order (id, order_code, status, customer_email, customer_name, total, status_token_hash, transfer_content, expires_at${method ? ', payment_method' : ''})
      VALUES ($1,$2,'PENDING_PAYMENT','a@b.co','A',1000,$3,$2,now()${method ? ',$4' : ''}) RETURNING id, payment_method`,
      [crypto.randomUUID(), method === undefined ? code : 'LAH' + crypto.randomBytes(5).toString('hex').toUpperCase(), crypto.randomBytes(32).toString('hex'), ...(method ? [method] : [])]);
    const {rows: [defaulted]} = await order();
    assert.equal(defaulted.payment_method, 'VIETQR');
    assert.equal((await order('SEPAY')).rows[0].payment_method, 'SEPAY');
    await save(() => order('MOMO_NOT_YET'), '23514');
    const tx = (provider, ref) => client.query(`INSERT INTO public.payment_transaction (id, provider, reference_number, amount, trans_type, match_result, source)
      VALUES ($1,$2,$3,1000,'C','UNKNOWN_ORDER','WEBHOOK')`, [crypto.randomUUID(), provider, ref]);
    await tx('SEPAY', 'FT-1'); await tx('VIETQR', 'FT-1'); // same bank reference seen by both providers
    await save(() => tx('SEPAY', 'FT-1'), '23505');
    await save(() => tx('PAYPAL', 'FT-2'), '23514');
    for (const role of ['anon', 'authenticated']) {
      const p = (await client.query("SELECT has_column_privilege($1,'public.store_order','payment_method','SELECT') s", [role])).rows[0];
      assert.equal(p.s, false, role);
    }
  } finally { await client.query('ROLLBACK'); await client.end(); }
});
