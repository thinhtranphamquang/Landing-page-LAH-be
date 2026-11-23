// Targeted additive migration for VietQR digital orders. Audit is read-only; --apply requires a reviewed/tested SQL file.
require('dotenv').config();
const {Client}=require('pg');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const target=new URL(process.env.DATABASE_URL);
assert.equal(target.hostname,'db.lfnaagqmelgibnghkhjr.supabase.co');assert.equal(target.pathname,'/postgres');
const client=new Client({connectionString:process.env.DATABASE_URL,ssl:{rejectUnauthorized:true,ca:fs.readFileSync(process.env.DB_SSL_CA_FILE,'utf8')},connectionTimeoutMillis:8000});
const apply=process.argv.includes('--apply');
const migration='20261123150000_store_orders.sql';
const tables=['store_order','store_order_item','payment_transaction','store_order_email','store_download','product_digital_asset'];
async function snapshot(){return {
  counts:(await client.query('SELECT (SELECT count(*) FROM public.category) categories,(SELECT count(*) FROM public.product) products')).rows[0],
  existing:(await client.query('SELECT relname FROM pg_class WHERE relnamespace=$1::regnamespace AND relname = ANY($2) ORDER BY relname',['public',tables])).rows.map(r=>r.relname),
  policies:(await client.query('SELECT tablename,policyname FROM pg_policies WHERE schemaname=$1 AND tablename = ANY($2)',['public',tables])).rows,
};}
(async()=>{
  try {
    await client.connect();await client.query(apply?'BEGIN':'BEGIN READ ONLY');
    await client.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='20s'");
    const before=await snapshot();
    if(!apply){console.log(JSON.stringify(before,null,2));await client.query('ROLLBACK');return;}
    const sql=fs.readFileSync('src/database/migrations/'+migration,'utf8');
    await client.query(sql);
    const grants=[];
    for(const role of ['anon','authenticated'])for(const table of tables) {
      const p=(await client.query("SELECT has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') table_access,has_any_column_privilege($1,$2,'SELECT,INSERT,UPDATE,REFERENCES') column_access",[role,'public.'+table])).rows[0];
      assert.equal(p.table_access,false);assert.equal(p.column_access,false);grants.push({role,table,...p});
    }
    const rls=(await client.query('SELECT relname,relrowsecurity FROM pg_class WHERE relnamespace=$1::regnamespace AND relname = ANY($2)',['public',tables])).rows;
    assert.equal(rls.length,tables.length);assert.ok(rls.every(r=>r.relrowsecurity));
    const after=await snapshot();assert.deepEqual(after.counts,before.counts);assert.equal(after.policies.length,0);
    await client.query("NOTIFY pgrst, 'reload schema'");
    const report={at:new Date().toISOString(),migration,sha256:createHash('sha256').update(sql).digest('hex'),before,after,grants,rls,committed:false};
    fs.mkdirSync('reports',{recursive:true});const filename='reports/store-orders-migration-'+report.at.replace(/[:.]/g,'-')+'.json';
    fs.writeFileSync(filename,JSON.stringify(report,null,2)+'\n');await client.query('COMMIT');report.committed=true;fs.writeFileSync(filename,JSON.stringify(report,null,2)+'\n');
    console.log(JSON.stringify({committed:true,report:filename,counts:after.counts}));
  }catch(e){await client.query('ROLLBACK').catch(()=>{});console.error(JSON.stringify({message:'Migration aborted; credentials omitted',code:e.code||'CHECK_FAILED'}));process.exitCode=1;}
  finally{await client.end();}
})();
