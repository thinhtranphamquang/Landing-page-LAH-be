const {test} = require('node:test');
const assert = require('node:assert/strict');
const {Client} = require('pg');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const MIGRATION = '20261123150000_store_orders.sql';
const migration = fs.readFileSync(path.join(__dirname, '../src/database/migrations/', MIGRATION), 'utf8');
const TABLES = ['store_order', 'store_order_item', 'payment_transaction', 'store_order_email', 'store_download', 'product_digital_asset'];

test('store order tables are private and constrained', {skip: process.env.LAH_DB_TEST !== '1'}, async () => {
  // Disposable local DB only; everything below rolls back.
  const client = new Client({connectionString: require('../scripts/local-test-db.cjs')});
  await client.connect();
  try {
    await client.query('BEGIN');
    for (const role of ['anon', 'authenticated']) {
      if (!(await client.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role])).rowCount) await client.query(`CREATE ROLE ${role} NOLOGIN`);
      await client.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
    }
    for (const t of TABLES) await client.query(`DROP TABLE IF EXISTS public.${t} CASCADE`);
    // Model Supabase: new public tables are granted to API roles by default.
    await client.query('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO PUBLIC, anon, authenticated');
    await client.query(migration);
    await client.query(migration); // idempotent
    for (const role of ['anon', 'authenticated']) for (const t of TABLES) {
      const p = (await client.query("SELECT has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') t, has_any_column_privilege($1,$2,'SELECT,INSERT,UPDATE,REFERENCES') c", [role, 'public.' + t])).rows[0];
      assert.deepEqual(p, {t: false, c: false}, `${role} on ${t}`);
    }
    const rls = (await client.query('SELECT relname, relrowsecurity FROM pg_class WHERE relname = ANY($1) AND relnamespace = $2::regnamespace', [TABLES, 'public'])).rows;
    assert.equal(rls.length, TABLES.length); assert.ok(rls.every(r => r.relrowsecurity));
    // Digital file paths never live on public.product (readable by anon via Data API).
    assert.equal((await client.query("SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='product' AND column_name LIKE 'digital%'")).rowCount, 0);

    const order = (code, extra = {}) => client.query(`INSERT INTO public.store_order
      (id, order_code, status, customer_email, customer_name, total, idempotency_key, status_token_hash, transfer_content, expires_at)
      VALUES ($1,$2,$3,'fan@example.com','Fan',$4,$5,'h',$2,now()+interval '15 minutes') RETURNING id`,
      [crypto.randomUUID(), code, extra.status || 'PENDING_PAYMENT', extra.total ?? 1000, crypto.randomUUID()]);
    const savepoint = async (fn, code) => {
      await client.query('SAVEPOINT s');
      await assert.rejects(fn, {code}); await client.query('ROLLBACK TO SAVEPOINT s');
    };
    const {rows: [o]} = await order('LAH0123456789');
    await savepoint(() => order('lah0123456789'), '23514');
    await savepoint(() => order('LAH01234'), '23514');
    await savepoint(() => order('LAH0123456789'), '23505');
    await savepoint(() => order('LAH0000000001', {status: 'BOGUS'}), '23514');
    await savepoint(() => order('LAH0000000002', {total: 0}), '23514');
    const tx = (ref, match) => client.query(`INSERT INTO public.payment_transaction (id, reference_number, order_id, amount, trans_type, content, match_result, source)
      VALUES ($1,$2,$3,1000,'C','LAH0123456789',$4,'WEBHOOK')`, [crypto.randomUUID(), ref, o.id, match]);
    await tx('REF1', 'MATCHED');
    await savepoint(() => tx('REF1', 'ALREADY_PAID'), '23505');
    await savepoint(() => tx('REF2', 'MATCHED'), '23505');
    await tx('REF3', 'ALREADY_PAID');
    await savepoint(() => tx('REF4', 'NOT_A_RESULT'), '23514');
    await savepoint(() => client.query("INSERT INTO public.product_digital_asset (product_id, youtube_url) VALUES ('x','javascript:alert(1)')"), '23514');
  } finally {
    await client.query('ROLLBACK'); await client.end();
  }
});
