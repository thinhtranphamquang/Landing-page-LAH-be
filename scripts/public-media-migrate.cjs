// Targeted migration: creates public.public_media_objects (sync ledger for the public lah-public-media bucket).
// Audit is read-only (default); --apply writes. Requires the public lah-public-media bucket to already exist.
// Never touches buckets, objects or policies.
require('dotenv').config();
const {Client}=require('pg');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const target=new URL(process.env.DATABASE_URL);
assert.equal(target.hostname,'db.lfnaagqmelgibnghkhjr.supabase.co');assert.equal(target.pathname,'/postgres');
const client=new Client({connectionString:process.env.DATABASE_URL,ssl:{rejectUnauthorized:true,ca:fs.readFileSync(process.env.DB_SSL_CA_FILE,'utf8')},connectionTimeoutMillis:8000});
const apply=process.argv.includes('--apply');
const migration='20261126090000_public_media_objects.sql';
async function snapshot(){
  const table=(await client.query("SELECT to_regclass('public.public_media_objects') IS NOT NULL exists")).rows[0].exists;
  return {
    bucket:(await client.query("SELECT id,public FROM storage.buckets WHERE id='lah-public-media'")).rows[0]??null,
    tableExists:table,
    rowCount:table?(await client.query('SELECT count(*)::int n FROM public.public_media_objects')).rows[0].n:null,
    rls:table?(await client.query("SELECT relrowsecurity FROM pg_class WHERE oid='public.public_media_objects'::regclass")).rows[0].relrowsecurity:null,
    policies:table?(await client.query("SELECT count(*)::int n FROM pg_policies WHERE schemaname='public' AND tablename='public_media_objects'")).rows[0].n:null,
    anonAuthenticatedPrivileges:table?(await client.query("SELECT r.role,p.priv,has_table_privilege(r.role,'public.public_media_objects',p.priv) ok FROM (VALUES ('anon'),('authenticated')) r(role),(VALUES ('SELECT'),('INSERT'),('UPDATE'),('DELETE')) p(priv) WHERE has_table_privilege(r.role,'public.public_media_objects',p.priv)")).rows:[],
  };
}
(async()=>{
  try {
    await client.connect();await client.query(apply?'BEGIN':'BEGIN READ ONLY');
    await client.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='20s'");
    const before=await snapshot();
    if(!apply){console.log(JSON.stringify(before,null,2));await client.query('ROLLBACK');return;}
    assert.ok(before.bucket);assert.equal(before.bucket.public,true);
    const sql=fs.readFileSync('src/database/migrations/'+migration,'utf8');
    await client.query(sql);
    const after=await snapshot();
    assert.equal(after.tableExists,true);assert.equal(after.rls,true);assert.equal(after.policies,0);
    assert.deepEqual(after.anonAuthenticatedPrivileges,[]);assert.deepEqual(after.bucket,before.bucket);
    if(before.tableExists)assert.equal(after.rowCount,before.rowCount);
    const report={at:new Date().toISOString(),migration,sha256:createHash('sha256').update(sql).digest('hex'),before,after,committed:false};
    fs.mkdirSync('reports',{recursive:true});const filename='reports/public-media-migration-'+report.at.replace(/[:.]/g,'-')+'.json';
    fs.writeFileSync(filename,JSON.stringify(report,null,2)+'\n');await client.query('COMMIT');report.committed=true;fs.writeFileSync(filename,JSON.stringify(report,null,2)+'\n');
    console.log(JSON.stringify({committed:true,report:filename,rowCount:after.rowCount}));
  }catch(e){await client.query('ROLLBACK').catch(()=>{});console.error(JSON.stringify({message:'Migration aborted; credentials omitted',code:e.code||'CHECK_FAILED'}));process.exitCode=1;}
  finally{await client.end().catch(()=>{});}
})();
