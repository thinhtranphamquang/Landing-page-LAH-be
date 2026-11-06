// Targeted additive migrations 006/007. Read-only audit unless --apply is supplied.
require('dotenv').config();
const {Client}=require('pg');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const target=new URL(process.env.DATABASE_URL);
assert.equal(target.hostname,'db.lfnaagqmelgibnghkhjr.supabase.co');assert.equal(target.pathname,'/postgres');
const client=new Client({connectionString:process.env.DATABASE_URL,ssl:{rejectUnauthorized:true,ca:fs.readFileSync(process.env.DB_SSL_CA_FILE,'utf8')},connectionTimeoutMillis:8000});
const apply=process.argv.includes('--apply');
async function snapshot(){return {
  storeCounts:(await client.query('SELECT (SELECT count(*) FROM public.category) categories,(SELECT count(*) FROM public.product) products')).rows[0],
  newsletter:(await client.query("SELECT to_regclass('public.newsletter_subscriber') name")).rows[0],
  deliveryColumn:(await client.query("SELECT column_name,is_nullable FROM information_schema.columns WHERE table_schema='public' AND table_name='product' AND column_name='delivery_type'")).rows,
  policies:(await client.query("SELECT schemaname,tablename,policyname,cmd,roles FROM pg_policies WHERE schemaname='public' AND tablename IN ('product','category','newsletter_subscriber') ORDER BY tablename,policyname")).rows,
};}
(async()=>{
  try {
    await client.connect();await client.query(apply?'BEGIN':'BEGIN READ ONLY');
    await client.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='15s'");
    if(apply)await client.query('LOCK TABLE public.product IN SHARE ROW EXCLUSIVE MODE');
    const before=await snapshot();
    if(!apply){console.log(JSON.stringify(before,null,2));await client.query('ROLLBACK');return;}
    // Known empty store: do not silently reinterpret any existing monetary amounts.
    assert.equal(Number(before.storeCounts.products),0,'Existing products require currency review');
    for(const name of ['006_newsletter.sql','007_store_vnd_delivery.sql']) await client.query(fs.readFileSync('src/database/migrations/'+name,'utf8'));
    const grants=[];
    for(const role of ['anon','authenticated'])for(const table of ['product','category','newsletter_subscriber']) {
      const p=(await client.query("SELECT has_table_privilege($1,$2,'SELECT') reads,has_table_privilege($1,$2,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') writes,has_any_column_privilege($1,$2,'INSERT,UPDATE,REFERENCES') column_writes",[role,'public.'+table])).rows[0];
      assert.equal(p.reads,table!=='newsletter_subscriber');assert.equal(p.writes,false);assert.equal(p.column_writes,false);
      if(table==='newsletter_subscriber')assert.equal((await client.query("SELECT has_any_column_privilege($1,$2,'SELECT') allowed",[role,'public.'+table])).rows[0].allowed,false);
      grants.push({role,table,...p});
    }
    const after=await snapshot();assert.deepEqual(after.storeCounts,before.storeCounts);
    assert.equal(after.policies.filter(p=>p.tablename==='newsletter_subscriber').length,0);
    await client.query("NOTIFY pgrst, 'reload schema'");
    const report={at:new Date().toISOString(),before,after,grants,committed:false};
    fs.mkdirSync('reports',{recursive:true});const filename='reports/commerce-prep-migration-'+report.at.replace(/[:.]/g,'-')+'.json';
    fs.writeFileSync(filename,JSON.stringify(report,null,2)+'\n');await client.query('COMMIT');report.committed=true;fs.writeFileSync(filename,JSON.stringify(report,null,2)+'\n');
    console.log(JSON.stringify({committed:true,report:filename,storeCounts:after.storeCounts}));
  }catch(e){await client.query('ROLLBACK').catch(()=>{});console.error(JSON.stringify({message:'Migration aborted; credentials omitted',code:e.code||'CHECK_FAILED'}));process.exitCode=1;}
  finally{await client.end();}
})();
