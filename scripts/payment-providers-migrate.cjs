// Targeted additive migration: SePay provider + store_order.payment_method. Audit is read-only; --apply requires review.
require('dotenv').config();
const {Client}=require('pg');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const target=new URL(process.env.DATABASE_URL);
assert.equal(target.hostname,'db.lfnaagqmelgibnghkhjr.supabase.co');assert.equal(target.pathname,'/postgres');
const client=new Client({connectionString:process.env.DATABASE_URL,ssl:{rejectUnauthorized:true,ca:fs.readFileSync(process.env.DB_SSL_CA_FILE,'utf8')},connectionTimeoutMillis:8000});
const apply=process.argv.includes('--apply');
const migration='20261125090000_payment_providers.sql';
async function snapshot(){return {
  counts:(await client.query('SELECT (SELECT count(*) FROM public.store_order) orders,(SELECT count(*) FROM public.payment_transaction) transactions,(SELECT count(*) FROM public.product) products')).rows[0],
  paymentMethodColumn:(await client.query("SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='store_order' AND column_name='payment_method'")).rowCount===1,
  providerCheck:(await client.query("SELECT pg_get_constraintdef(oid) def FROM pg_constraint WHERE conname='payment_transaction_provider_check'")).rows[0]?.def??null,
  policies:(await client.query("SELECT tablename,policyname FROM pg_policies WHERE schemaname='public' AND tablename IN ('store_order','payment_transaction')")).rows,
};}
(async()=>{
  try {
    await client.connect();await client.query(apply?'BEGIN':'BEGIN READ ONLY');
    await client.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='20s'");
    const before=await snapshot();
    if(!apply){console.log(JSON.stringify(before,null,2));await client.query('ROLLBACK');return;}
    const sql=fs.readFileSync('src/database/migrations/'+migration,'utf8');
    await client.query(sql);
    const after=await snapshot();
    assert.equal(after.paymentMethodColumn,true);assert.match(after.providerCheck,/SEPAY/);
    assert.deepEqual(after.counts,before.counts);assert.equal(after.policies.length,0);
    const grants=[];
    for(const role of ['anon','authenticated']) for(const table of ['store_order','payment_transaction']) {
      const p=(await client.query("SELECT has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE') table_access,has_any_column_privilege($1,$2,'SELECT,INSERT,UPDATE,REFERENCES') column_access",[role,'public.'+table])).rows[0];
      assert.equal(p.table_access,false);assert.equal(p.column_access,false);grants.push({role,table,...p});
    }
    await client.query("NOTIFY pgrst, 'reload schema'");
    const report={at:new Date().toISOString(),migration,sha256:createHash('sha256').update(sql).digest('hex'),before,after,grants,committed:false};
    fs.mkdirSync('reports',{recursive:true});const filename='reports/payment-providers-migration-'+report.at.replace(/[:.]/g,'-')+'.json';
    fs.writeFileSync(filename,JSON.stringify(report,null,2)+'\n');await client.query('COMMIT');report.committed=true;fs.writeFileSync(filename,JSON.stringify(report,null,2)+'\n');
    console.log(JSON.stringify({committed:true,report:filename,counts:after.counts}));
  }catch(e){await client.query('ROLLBACK').catch(()=>{});console.error(JSON.stringify({message:'Migration aborted; credentials omitted',code:e.code||'CHECK_FAILED'}));process.exitCode=1;}
  finally{await client.end();}
})();
