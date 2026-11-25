const {test,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const crypto=require('node:crypto');
process.env.DATABASE_URL=require('../scripts/local-test-db.cjs');
process.env.DB_SSL='false';
const db=require('../dist/utils/db.util').default;
after(async()=>{await db.destroy();});
const migrationFile='src/database/migrations/20261126090000_public_media_objects.sql';
const good='11111111-1111-4111-8111-111111111111';
// Runs fn inside a private schema (migration SQL rewritten from public.), then drops it.
async function withSchema(fn){
 const schema='lah_pubmedia_test_'+crypto.randomBytes(6).toString('hex');
 await db.raw('CREATE SCHEMA ??',[schema]);await db.client.destroy();db.client.config.pool={min:0,max:1};db.client.initializePool(db.client.config);
 const migrate=()=>fs.readFileSync(migrationFile,'utf8').replaceAll('public.',schema+'.');
 try{await db.raw('SET search_path TO ??',[schema]);await fn({schema,migrate});}
 finally{await db.raw('SET search_path TO public');await db.raw('DROP SCHEMA ?? CASCADE',[schema]);}
}
const rejects=async(sql,bindings)=>{await db.raw('SAVEPOINT s');await assert.rejects(db.raw(sql,bindings),{code:'23514'});await db.raw('ROLLBACK TO SAVEPOINT s');};
test('public_media_objects migration is idempotent, locked down and constrains rows',{skip:process.env.LAH_DB_TEST!=='1'},async()=>{
 await withSchema(async({schema,migrate})=>{
  await db.raw(migrate());await db.raw(migrate());
  assert.equal((await db.raw('SELECT relrowsecurity FROM pg_class WHERE oid=?::regclass',[schema+'.public_media_objects'])).rows[0].relrowsecurity,true);
  assert.equal((await db.raw('SELECT count(*)::int n FROM pg_policies WHERE schemaname=? AND tablename=?',[schema,'public_media_objects'])).rows[0].n,0);
  for(const role of ['anon','authenticated']){
   if(!(await db.raw('SELECT 1 FROM pg_roles WHERE rolname=?',[role])).rows.length)continue;
   for(const priv of ['SELECT','INSERT','UPDATE','DELETE'])assert.equal((await db.raw('SELECT has_table_privilege(?,?,?) ok',[role,schema+'.public_media_objects',priv])).rows[0].ok,false);
  }
  await db.raw('BEGIN');
  try{
   await db('public_media_objects').insert([{name:good+'.png',source_bucket:'lah-cms',size_bytes:1},{name:good.replace(/1/g,'2')+'.mp4',source_bucket:'lah-cms-video',size_bytes:9}]);
   assert.equal((await db('public_media_objects')).length,2);
   assert.ok((await db('public_media_objects').first()).synced_at);
   for(const [name,bucket,size] of [[good+'.gif','lah-cms',1],['not-a-uuid.png','lah-cms',1],['AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA.png','lah-cms',1],['../'+good+'.png','lah-cms',1],[good+'.webm','lah-cms-video',1],[good+'.jpg','lah-public-media',1],[good+'.jpg','lah-cms',0]])
    await rejects('INSERT INTO public_media_objects(name,source_bucket,size_bytes) VALUES (?,?,?)',[name,bucket,size]);
  }finally{await db.raw('ROLLBACK');}
 });
});
