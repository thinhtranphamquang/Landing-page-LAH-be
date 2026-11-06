// Run from backend root. Default: read-only audit. --apply changes only store ACL/RLS.
require('dotenv').config();
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {Client} = require('pg');
const target = new URL(process.env.DATABASE_URL);
if (target.hostname !== 'db.lfnaagqmelgibnghkhjr.supabase.co' || target.pathname !== '/postgres') {
  throw new Error('Unexpected database target; review this script before using another project.');
}
const apply = process.argv.includes('--apply');
const client = new Client({
  connectionString: process.env.DATABASE_URL,
  ssl: {rejectUnauthorized: true, ca: fs.readFileSync(process.env.DB_SSL_CA_FILE, 'utf8')},
  connectionTimeoutMillis: 8000,
});
async function snapshot() {
  const queries = {
    tables: `SELECT c.relname, pg_get_userbyid(c.relowner) AS owner,
      c.relrowsecurity, c.relforcerowsecurity, c.relacl
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname IN ('category','product') ORDER BY c.relname`,
    policies: "SELECT * FROM pg_policies WHERE schemaname='public' AND tablename IN ('category','product') ORDER BY tablename,policyname",
    counts: 'SELECT (SELECT count(*) FROM public.category) AS categories, (SELECT count(*) FROM public.product) AS products',
    permissions: `SELECT r.rolname, t.name AS table_name,
      has_table_privilege(r.rolname, t.name, 'SELECT') AS can_select,
      has_table_privilege(r.rolname, t.name, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS can_mutate,
      has_any_column_privilege(r.rolname, t.name, 'INSERT,UPDATE,REFERENCES') AS can_mutate_columns
      FROM pg_roles r CROSS JOIN (VALUES ('public.category'), ('public.product')) t(name)
      WHERE r.rolname IN ('anon','authenticated') ORDER BY r.rolname,t.name`,
  };
  const state = {};
  for (const [name, sql] of Object.entries(queries)) state[name] = (await client.query(sql)).rows;
  return state;
}
async function verify(state) {
  assert.equal(state.tables.length, 2);
  assert.ok(state.tables.every(t => t.relrowsecurity));
  assert.equal(state.permissions.length, 4);
  assert.ok(state.permissions.every(p => p.can_select && !p.can_mutate && !p.can_mutate_columns));
  for (const role of ['anon','authenticated']) {
    await client.query(`SET LOCAL ROLE ${role}`);
    for (const table of ['category','product']) {
      await client.query(`SELECT * FROM public.${table} LIMIT 1`);
      // No matching rows are needed: PostgreSQL must deny statement permissions.
      for (const sql of [
        `INSERT INTO public.${table} SELECT * FROM public.${table} WHERE false`,
        `UPDATE public.${table} SET ${table === 'category' ? 'label=label' : 'title=title'} WHERE false`,
        `DELETE FROM public.${table} WHERE false`,
      ]) {
        await client.query('SAVEPOINT denied_write');
        await assert.rejects(client.query(sql), {code:'42501'});
        await client.query('ROLLBACK TO SAVEPOINT denied_write');
      }
    }
    await client.query('RESET ROLE');
  }
}
(async () => {
  let committed = false;
  try {
    await client.connect();
    await client.query(apply ? 'BEGIN' : 'BEGIN READ ONLY');
    await client.query("SET LOCAL lock_timeout='5s'");
    await client.query("SET LOCAL statement_timeout='15s'");
    const before = await snapshot();
    if (!apply) {
      console.log(JSON.stringify(before, null, 2));
      await client.query('ROLLBACK');
      return;
    }
    // Persist metadata (no credentials/row contents) before committing changes.
    const reports = path.join(__dirname, '../reports');
    fs.mkdirSync(reports, {recursive:true});
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const reportFile = path.join(reports, `store-access-${stamp}.json`);
    const report = {project:'lfnaagqmelgibnghkhjr', timestamp:new Date().toISOString(), before, committed:false};
    fs.writeFileSync(reportFile, JSON.stringify(report, null, 2)+'\n');
    await client.query(fs.readFileSync(path.join(__dirname, '../src/database/migrations/002_store_data_api_read_only.sql'), 'utf8'));
    const after = await snapshot();
    await verify(after);
    assert.deepEqual(after.counts, before.counts);
    await client.query('COMMIT');
    committed = true;
    fs.writeFileSync(reportFile, JSON.stringify({...report, after, committed:true}, null, 2)+'\n');
    console.log(JSON.stringify({committed:true, report:path.basename(reportFile), permissions:after.permissions, counts:after.counts}, null, 2));
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error(JSON.stringify({committed, code:error.code ?? 'VERIFICATION_FAILED', message:'Store access operation failed; credentials and raw errors withheld.'}));
    process.exitCode = 1;
  } finally {
    await client.end();
  }
})();
