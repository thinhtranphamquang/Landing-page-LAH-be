// Targeted policy migration: product images in private lah-cms become publicly readable like Published CMS images.
// Audit is read-only; --apply requires review. Never touches buckets, objects or other policies.
require('dotenv').config();
const {Client}=require('pg');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const target=new URL(process.env.DATABASE_URL);
assert.equal(target.hostname,'db.lfnaagqmelgibnghkhjr.supabase.co');assert.equal(target.pathname,'/postgres');
const client=new Client({connectionString:process.env.DATABASE_URL,ssl:{rejectUnauthorized:true,ca:fs.readFileSync(process.env.DB_SSL_CA_FILE,'utf8')},connectionTimeoutMillis:8000});
const apply=process.argv.includes('--apply');
const migration='20261125150000_store_product_images.sql';
async function snapshot(){return {
  bucket:(await client.query("SELECT id,public FROM storage.buckets WHERE id='lah-cms'")).rows[0]??null,
  products:(await client.query("SELECT count(*) total,count(*) FILTER (WHERE image_url LIKE '/api/media/%') uploaded FROM public.product")).rows[0],
  imagePolicies:(await client.query("SELECT policyname,cmd,roles::text,qual,with_check FROM pg_policies WHERE schemaname='storage' AND tablename='objects' AND policyname LIKE 'lah_cms_image%' ORDER BY policyname")).rows,
  productAnonSelect:(await client.query("SELECT has_table_privilege('anon','public.product','SELECT') ok")).rows[0].ok,
};}
(async()=>{
  try {
    await client.connect();await client.query(apply?'BEGIN':'BEGIN READ ONLY');
    await client.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='20s'");
    const before=await snapshot();
    if(!apply){console.log(JSON.stringify(before,null,2));await client.query('ROLLBACK');return;}
    assert.equal(before.bucket?.public,false);assert.equal(before.productAnonSelect,true);
    const sql=fs.readFileSync('src/database/migrations/'+migration,'utf8');
    await client.query(sql);
    const after=await snapshot();
    const read=after.imagePolicies.find(p=>p.policyname==='lah_cms_image_read');
    assert.ok(read);assert.equal(read.cmd,'SELECT');assert.match(read.qual,/cms_content/);assert.match(read.qual,/product/);
    const upload=p=>p.policyname==='lah_cms_image_upload';
    assert.deepEqual(after.imagePolicies.filter(upload),before.imagePolicies.filter(upload));
    assert.equal(after.imagePolicies.length,before.imagePolicies.length);assert.deepEqual(after.bucket,before.bucket);
    const report={at:new Date().toISOString(),migration,sha256:createHash('sha256').update(sql).digest('hex'),before,after,committed:false};
    fs.mkdirSync('reports',{recursive:true});const filename='reports/store-product-images-migration-'+report.at.replace(/[:.]/g,'-')+'.json';
    fs.writeFileSync(filename,JSON.stringify(report,null,2)+'\n');await client.query('COMMIT');report.committed=true;fs.writeFileSync(filename,JSON.stringify(report,null,2)+'\n');
    console.log(JSON.stringify({committed:true,report:filename,products:after.products}));
  }catch(e){await client.query('ROLLBACK').catch(()=>{});console.error(JSON.stringify({message:'Migration aborted; credentials omitted',code:e.code||'CHECK_FAILED'}));process.exitCode=1;}
  finally{await client.end();}
})();
