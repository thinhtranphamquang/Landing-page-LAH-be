const {test} = require('node:test');
const assert = require('node:assert/strict');
const {Client} = require('pg');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const migration = fs.readFileSync(path.join(__dirname, '../src/database/migrations/002_store_data_api_read_only.sql'), 'utf8');

test('store Data API roles read but cannot write; RLS also denies writes after accidental DML grants',
  {skip: process.env.LAH_DB_TEST !== '1'}, async () => {
    // Never read a developer's .env or connect to a remote database.
    const client = new Client({connectionString: 'postgresql://lah_test:lah_test_local@127.0.0.1:55432/lah_test'});
    await client.connect();
    try {
      await client.query('BEGIN');
      for (const role of ['anon', 'authenticated']) {
        if (!(await client.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role])).rowCount) {
          await client.query(`CREATE ROLE ${role} NOLOGIN`);
        }
        await client.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
      }
      // Requires db:test:setup. All fixtures, grants and policies roll back.
      const id = 'access-test-' + crypto.randomBytes(6).toString('hex');
      await client.query("INSERT INTO public.category VALUES ('music','MUSIC') ON CONFLICT DO NOTHING");
      await client.query(`INSERT INTO public.product
        (product_id,category_id,title,type,delivery_type,price,ships_on,image_url,availability_note,description,href)
        VALUES ($1,'music','Access test','DIGITAL','DIGITAL',1,'test','test','test',ARRAY['test'],'test')`, [id]);
      // Model the permissive pre-migration Supabase grants, including PUBLIC.
      await client.query('GRANT ALL ON public.category, public.product TO PUBLIC, anon, authenticated');
      await client.query(migration);
      await client.query(migration); // Repeat application is safe.

      for (const role of ['anon', 'authenticated']) {
        await client.query(`SET LOCAL ROLE ${role}`);
        // Even a user claiming app admin may only write through Express.
        await client.query("SELECT set_config('request.jwt.claims', $1, true)",
          [JSON.stringify({role, app_metadata: {role: 'admin'}})]);
        for (const table of ['category', 'product']) {
          assert.ok((await client.query(`SELECT * FROM public.${table}`)).rowCount > 0);
          const statements = table === 'category' ? [
            "INSERT INTO public.category VALUES ('blocked-test','Blocked')",
            "UPDATE public.category SET label='Blocked' WHERE category_id='music'",
            "DELETE FROM public.category WHERE category_id='music'",
            'TRUNCATE public.category CASCADE',
          ] : [
            `INSERT INTO public.product SELECT * FROM public.product WHERE product_id='${id}'`,
            `UPDATE public.product SET title='Blocked' WHERE product_id='${id}'`,
            `DELETE FROM public.product WHERE product_id='${id}'`,
            'TRUNCATE public.product',
          ];
          for (const sql of statements) {
            await client.query('SAVEPOINT denied_write');
            await assert.rejects(client.query(sql), {code: '42501'});
            await client.query('ROLLBACK TO SAVEPOINT denied_write');
          }
        }
        await client.query('RESET ROLE');
      }
      // The backend DB identity retains its CRUD path.
      assert.equal((await client.query('UPDATE public.product SET title=$1 WHERE product_id=$2', ['Backend works', id])).rowCount, 1);

      // Separate proof that RLS denies DML even if someone accidentally regrants it.
      await client.query('GRANT INSERT, UPDATE, DELETE ON public.category, public.product TO anon, authenticated');
      for (const role of ['anon', 'authenticated']) {
        await client.query(`SET LOCAL ROLE ${role}`);
        await client.query('SAVEPOINT rls_insert');
        await assert.rejects(client.query("INSERT INTO public.category VALUES ('rls-blocked','Blocked')"), {code:'42501'});
        await client.query('ROLLBACK TO SAVEPOINT rls_insert');
        assert.equal((await client.query("UPDATE public.category SET label='Blocked' WHERE category_id='music'")).rowCount, 0);
        assert.equal((await client.query('DELETE FROM public.product WHERE product_id=$1', [id])).rowCount, 0);
        await client.query('RESET ROLE');
      }
      assert.equal((await client.query('SELECT title FROM public.product WHERE product_id=$1', [id])).rows[0].title, 'Backend works');
    } finally {
      await client.query('ROLLBACK');
      await client.end();
    }
  });
