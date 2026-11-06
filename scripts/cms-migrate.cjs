// Targeted, additive CMS migration. Default is read-only; never logs credentials.
require('dotenv').config();
const {Client}=require('pg');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const target=new URL(process.env.DATABASE_URL);
if(target.hostname!=='db.lfnaagqmelgibnghkhjr.supabase.co'||target.pathname!=='/postgres')throw new Error('Unexpected DB target');
const client=new Client({connectionString:process.env.DATABASE_URL,ssl:{rejectUnauthorized:true,ca:fs.readFileSync(process.env.DB_SSL_CA_FILE,'utf8')},connectionTimeoutMillis:8000});
const apply=process.argv.includes('--apply');
async function snapshot(){
  return {
    storeCounts:(await client.query('SELECT (SELECT count(*) FROM public.category) categories,(SELECT count(*) FROM public.product) products')).rows[0],
    cms:(await client.query("SELECT to_regclass('public.cms_content') name")).rows[0],
    bucket:(await client.query("SELECT id,public,file_size_limit,allowed_mime_types FROM storage.buckets WHERE id='lah-cms'")).rows,
    policies:(await client.query("SELECT schemaname,tablename,policyname,cmd,roles,qual,with_check FROM pg_policies WHERE (schemaname='storage' AND tablename='objects') OR (schemaname='public' AND tablename='cms_content') ORDER BY policyname")).rows,
  };
}
(async()=>{
 try {
  await client.connect();await client.query(apply?'BEGIN':'BEGIN READ ONLY');
  await client.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='15s'");
  const before=await snapshot();
  if(!apply){console.log(JSON.stringify(before,null,2));await client.query('ROLLBACK');return;}
  assert.equal(before.bucket.length,1);assert.equal(before.bucket[0].public,false);
  assert.ok(Number(before.bucket[0].file_size_limit)<=5*1024*1024);
  assert.deepEqual([...before.bucket[0].allowed_mime_types].sort(),['image/jpeg','image/png','image/webp']);
  // Existing unrelated Storage policies may broaden access; require review first.
  assert.ok(before.policies.every(p=>p.schemaname!=='storage'||['lah_cms_image_read','lah_cms_image_upload'].includes(p.policyname)));
  await client.query(fs.readFileSync('src/database/migrations/004_cms_content.sql','utf8'));
  await client.query(fs.readFileSync('src/database/migrations/005_cms_storage_policies.sql','utf8'));
  for(const role of ['anon','authenticated']) {
    const p=(await client.query("SELECT has_table_privilege($1,'public.cms_content','INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') writes,has_any_column_privilege($1,'public.cms_content','INSERT,UPDATE,REFERENCES') column_writes",[role])).rows[0];
    assert.equal(p.writes,false);assert.equal(p.column_writes,false);
  }
  const after=await snapshot();assert.deepEqual(after.storeCounts,before.storeCounts);
  const report={at:new Date().toISOString(),before,after,committed:false};
  fs.mkdirSync('reports',{recursive:true});const reportPath='reports/cms-migration-'+report.at.replace(/[:.]/g,'-')+'.json';
  fs.writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n');
  await client.query('COMMIT');report.committed=true;fs.writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify({committed:true,report:reportPath,storeCounts:after.storeCounts,bucket:after.bucket}));
 }catch(e){await client.query('ROLLBACK').catch(()=>{});console.error(JSON.stringify({message:'CMS migration failed; no credentials logged',code:e.code||'CHECK_FAILED'}));process.exitCode=1;}
 finally{await client.end();}
})();
