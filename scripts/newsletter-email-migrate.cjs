// Targeted additive migration. Audit is read-only; --apply requires a reviewed/tested SQL file.
require('dotenv').config();
const {Client}=require('pg');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const target=new URL(process.env.DATABASE_URL);
assert.equal(target.hostname,'db.lfnaagqmelgibnghkhjr.supabase.co');assert.equal(target.pathname,'/postgres');
const client=new Client({connectionString:process.env.DATABASE_URL,ssl:{rejectUnauthorized:true,ca:fs.readFileSync(process.env.DB_SSL_CA_FILE,'utf8')},connectionTimeoutMillis:8000});
const apply=process.argv.includes('--apply');
const migration='20261106101724_newsletter_email.sql';
async function snapshot(){return {
  counts:(await client.query('SELECT (SELECT count(*) FROM public.category) categories,(SELECT count(*) FROM public.product) products,(SELECT count(*) FROM public.newsletter_subscriber) subscribers')).rows[0],
  queue:(await client.query("SELECT to_regclass('public.newsletter_email') name")).rows[0],
  columns:(await client.query("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='newsletter_subscriber' ORDER BY ordinal_position")).rows.map(r=>r.column_name),
  policies:(await client.query("SELECT tablename,policyname FROM pg_policies WHERE schemaname='public' AND tablename IN ('newsletter_subscriber','newsletter_email')")).rows,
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
    for(const role of ['anon','authenticated'])for(const table of ['newsletter_subscriber','newsletter_email']) {
      const p=(await client.query("SELECT has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') table_access,has_any_column_privilege($1,$2,'SELECT,INSERT,UPDATE,REFERENCES') column_access",[role,'public.'+table])).rows[0];
      assert.equal(p.table_access,false);assert.equal(p.column_access,false);grants.push({role,table,...p});
    }
    const rls=(await client.query("SELECT relname,relrowsecurity FROM pg_class WHERE oid IN ('public.newsletter_subscriber'::regclass,'public.newsletter_email'::regclass)")).rows;
    assert.ok(rls.every(r=>r.relrowsecurity));
    const after=await snapshot();assert.deepEqual(after.counts,before.counts);assert.equal(after.policies.length,0);
    await client.query("NOTIFY pgrst, 'reload schema'");
    const report={at:new Date().toISOString(),migration,sha256:createHash('sha256').update(sql).digest('hex'),before,after,grants,rls,committed:false};
    fs.mkdirSync('reports',{recursive:true});const filename='reports/newsletter-email-migration-'+report.at.replace(/[:.]/g,'-')+'.json';
    fs.writeFileSync(filename,JSON.stringify(report,null,2)+'\n');await client.query('COMMIT');report.committed=true;fs.writeFileSync(filename,JSON.stringify(report,null,2)+'\n');
    console.log(JSON.stringify({committed:true,report:filename,counts:after.counts}));
  }catch(e){await client.query('ROLLBACK').catch(()=>{});console.error(JSON.stringify({message:'Migration aborted; credentials omitted',code:e.code||'CHECK_FAILED'}));process.exitCode=1;}
  finally{await client.end();}
})();
