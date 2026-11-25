const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const fs=require('node:fs');
const crypto=require('node:crypto');
process.env.DATABASE_URL=require('../scripts/local-test-db.cjs');
process.env.DB_SSL='false';process.env.SUPABASE_PUBLISHABLE_KEY='video-test-key';
const app=require('../dist/index').default;
const db=require('../dist/utils/db.util').default;
const {videoSignature}=require('../dist/routes/videoMedia.route');
const {isFastStartMp4}=require('../dist/utils/mp4.util');
let server,upstream,base,storageFail=false,signReads=0;
const objects=new Map();
const box=(type,size)=>{const b=Buffer.alloc(size);b.writeUInt32BE(size,0);b.write(type,4,'ascii');return b;};
const fast=Buffer.concat([box('ftyp',24),box('moov',64),box('mdat',40)]);
const slow=Buffer.concat([box('ftyp',24),box('free',16),box('mdat',40),box('moov',48)]);
const video=Buffer.alloc(128);video.write('ftyp',4);video.write('isom',8);
before(async()=>{
 upstream=http.createServer((req,res)=>{
  res.setHeader('Content-Type','application/json');
  if(req.url==='/auth/v1/user') { res.end(JSON.stringify({id:'test-admin',app_metadata:{role:req.headers.authorization==='Bearer admin'?'admin':'member'}}));return; }
  if(storageFail){res.writeHead(503);res.end('{}');return;}
  const name=req.url.split('/').pop();
  if(req.url.startsWith('/storage/v1/object/upload/sign/')){res.end(JSON.stringify({url:'/object/upload/sign/lah-cms-video/'+name+'?token=fixture'}));return;}
  if(req.url.startsWith('/storage/v1/object/sign/')){signReads++;res.end(JSON.stringify({signedURL:'/object/sign/lah-cms-video/'+name+'?token=fixture'}));return;}
  const object=objects.get(name); if(!object){res.writeHead(404);res.end('{}');return;}
  // Storage's info API returns authoritative size/type at the top level.
  // `metadata` is user-supplied and must not decide upload validation.
  if(req.url.includes('/object/info/')){res.end(JSON.stringify({size:object.bytes.length,content_type:object.mime,metadata:object.userMetadata??null}));return;}
  if(req.headers.range==='bytes=0-262143'){res.writeHead(206,{'Content-Type':object.mime});res.end(object.bytes.subarray(0,262144));return;}
  res.writeHead(400);res.end('{}');
 });
 await new Promise(r=>upstream.listen(0,'127.0.0.1',r));
 process.env.SUPABASE_URL=`http://127.0.0.1:${upstream.address().port}`;
 server=http.createServer(app);await new Promise(r=>server.listen(0,'127.0.0.1',r));base=`http://127.0.0.1:${server.address().port}/api`;
});
after(async()=>{await new Promise(r=>server.close(r));await new Promise(r=>upstream.close(r));await db.destroy();});
const request=(method,path,body,token='admin')=>fetch(base+path,{method,redirect:'manual',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
test('video media endpoints enforce verified admin and validate metadata before storage/DB',async()=>{
 for(const [method,path] of [['POST','/uploads'],['POST','/uploads/11111111-1111-4111-8111-111111111111.mp4/complete'],['GET','/11111111-1111-4111-8111-111111111111.mp4']]){
  assert.equal((await request(method,'/admin/video-media'+path,undefined,null)).status,401);
  assert.equal((await request(method,'/admin/video-media'+path,undefined,'member')).status,403);
 }
 for(const body of [{},{size:15728641,contentType:'video/mp4',duration:15},{size:128,contentType:'video/webm',duration:15},{size:128,contentType:'video/mp4',duration:9.9},{size:128,contentType:'video/mp4',duration:20.6},{size:128,contentType:'__proto__',duration:20},{size:128,contentType:'video/mp4',duration:0},{size:128,contentType:'video/mp4',duration:1801},{size:128,contentType:'video/mp4',duration:15,extra:true}]) assert.equal((await request('POST','/admin/video-media/uploads',body)).status,400);
 assert.equal((await request('GET','/video-media/not-a-video',undefined,null)).status,404);
});
test('video container signatures reject malformed content',()=>{
 assert.equal(videoSignature(video,'video/mp4'),true);
 assert.equal(videoSignature(Buffer.from([0x1a,0x45,0xdf,0xa3]),'video/webm'),true);
 assert.equal(videoSignature(Buffer.from('<html>bad file</html>'),'video/mp4'),false);
});
test('isFastStartMp4 requires moov before mdat in top-level boxes',()=>{
 assert.equal(isFastStartMp4(fast),true);
 assert.equal(isFastStartMp4(slow),false);
 assert.equal(isFastStartMp4(box('ftyp',24)),false);
 assert.equal(isFastStartMp4(Buffer.alloc(4)),false);
 const zero=Buffer.alloc(16);zero.writeUInt32BE(4,0);zero.write('moov',4,'ascii');
 assert.equal(isFastStartMp4(zero),false);
 const large=Buffer.alloc(16);large.writeUInt32BE(1,0);large.write('moov',4,'ascii');large.writeBigUInt64BE(16n,8);
 assert.equal(isFastStartMp4(Buffer.concat([box('ftyp',24),large])),true);
 large.writeBigUInt64BE(15n,8);
 assert.equal(isFastStartMp4(Buffer.concat([box('ftyp',24),large])),false);
 assert.equal(isFastStartMp4(Buffer.concat([box('ftyp',24),large.subarray(0,12)])),false);
 const bigFree=Buffer.alloc(16);bigFree.writeUInt32BE(1,0);bigFree.write('free',4,'ascii');bigFree.writeBigUInt64BE(16n,8);
 assert.equal(isFastStartMp4(Buffer.concat([box('ftyp',24),bigFree,box('moov',16)])),true);
});
test('video upload completion, whole-clip saves, cached capabilities and publication privacy', {skip:process.env.LAH_DB_TEST!=='1'}, async()=>{
 const schema='lah_video_test_'+crypto.randomBytes(6).toString('hex');
 await db.raw('CREATE SCHEMA ??',[schema]);await db.client.destroy();db.client.config.pool={min:0,max:1};db.client.initializePool(db.client.config);
 const migrate=name=>fs.readFileSync('src/database/migrations/'+name,'utf8').replaceAll('public.',schema+'.').replaceAll("schemaname='public'",`schemaname='${schema}'`);
 try {
  await db.raw('SET search_path TO ??',[schema]);
  await db.raw(migrate('004_cms_content.sql'));await db.raw(migrate('20261107101642_cms_video_uploads.sql'));await db.raw(migrate('20261107101642_cms_video_uploads.sql'));
  // Accepted boundaries of the ticket validation (min/max duration with rounding slack, exact size cap).
  for(const body of [{size:128,contentType:'video/mp4',duration:10},{size:128,contentType:'video/mp4',duration:20.5},{size:15728640,contentType:'video/mp4',duration:15}]) assert.equal((await request('POST','/admin/video-media/uploads',body)).status,201);
  const ticketResponse=await request('POST','/admin/video-media/uploads',{size:128,contentType:'video/mp4',duration:15});assert.equal(ticketResponse.status,201);
  const ticket=await ticketResponse.json();assert.equal(ticket.bucket,'lah-cms-video');assert.equal(ticket.endpoint,`${process.env.SUPABASE_URL}/storage/v1/upload/resumable/sign`);
  const mediaUrl='/video-media/'+ticket.name;
  assert.equal((await request('GET',mediaUrl,undefined,null)).status,404);
  const draft={title:'QA loop',label:'NEW VIDEO',videoUrl:'https://youtu.be/upC0R-u8XhQ',teaserUrl:'/api'+mediaUrl,status:'Published',teaserStartSeconds:5,teaserEndSeconds:17};
  assert.equal((await request('POST','/admin/videos',draft)).status,400);
  objects.set(ticket.name,{bytes:Buffer.alloc(128),mime:'video/mp4'});
  assert.equal((await request('POST',`/admin/video-media/uploads/${ticket.name}/complete`,{})).status,422);
  objects.set(ticket.name,{bytes:video,mime:'video/webm',userMetadata:{size:128,mimetype:'video/mp4'}});
  assert.equal((await request('POST',`/admin/video-media/uploads/${ticket.name}/complete`,{})).status,422);
  objects.set(ticket.name,{bytes:Buffer.concat([video,Buffer.from([0])]),mime:'video/mp4',userMetadata:{size:128,mimetype:'video/mp4'}});
  assert.equal((await request('POST',`/admin/video-media/uploads/${ticket.name}/complete`,{})).status,422);
  objects.set(ticket.name,{bytes:video,mime:'video/mp4'});
  const notOptimized=await request('POST',`/admin/video-media/uploads/${ticket.name}/complete`,{});
  assert.equal(notOptimized.status,422);assert.deepEqual(await notOptimized.json(),{message:'Video is not web-optimized'});
  assert.equal((await db('cms_video_uploads').where({name:ticket.name}).first()).status,'Pending');
  objects.set(ticket.name,{bytes:slow,mime:'video/mp4'});
  assert.equal((await request('POST',`/admin/video-media/uploads/${ticket.name}/complete`,{})).status,422);
  assert.equal((await db('cms_video_uploads').where({name:ticket.name}).first()).status,'Pending');
  objects.set(ticket.name,{bytes:fast,mime:'video/mp4'});
  assert.equal((await request('POST',`/admin/video-media/uploads/${ticket.name}/complete`,{})).status,200);
  assert.equal((await request('POST',`/admin/video-media/uploads/${ticket.name}/complete`,{})).status,200);
  assert.equal((await request('GET',mediaUrl,undefined,null)).status,404);
  const privatePreview=await request('GET','/admin'+mediaUrl);assert.equal(privatePreview.status,200);assert.ok((await privatePreview.json()).url.includes('/object/sign/'));
  const created=await request('POST','/admin/videos',{...draft,status:'Draft'});assert.equal(created.status,201);const row=await created.json();
  assert.equal((await request('GET',mediaUrl,undefined,null)).status,404);
  for(const patch of [{teaserStartSeconds:'5'}]) assert.equal((await request('PATCH','/admin/videos/'+row.id,patch)).status,400);
  assert.equal((await request('PATCH','/admin/videos/'+row.id,{status:'Published',teaserStartSeconds:5.5,teaserEndSeconds:17.5})).status,200);
  const published=await (await request('GET','/videos',undefined,null)).json();assert.equal(published[0].teaserStartSeconds,null);assert.equal(published[0].teaserEndSeconds,null);
  const publicVideo=await request('GET',mediaUrl,undefined,null);assert.equal(publicVideo.status,307);assert.equal(publicVideo.headers.get('cache-control'),'no-store');assert.ok(publicVideo.headers.get('location').includes('/object/sign/'));
  const signs = signReads;
  const repeated = await request('GET',mediaUrl,undefined,null);
  assert.equal(repeated.status,307);assert.equal(repeated.headers.get('location'),publicVideo.headers.get('location'));assert.equal(signReads,signs);
  // A valid cache entry survives a temporary signing outage; publication is still checked.
  storageFail=true;assert.equal((await request('GET',mediaUrl,undefined,null)).status,307);storageFail=false;
  await db.transaction(async trx=>{
   await trx.raw(`CREATE TABLE ${schema}.buckets(id text, public boolean); CREATE TABLE ${schema}.objects(bucket_id text,name text); ALTER TABLE ${schema}.objects ENABLE ROW LEVEL SECURITY`);
   await trx.raw(`INSERT INTO ${schema}.buckets VALUES ('lah-cms-video',false)`);
   await trx.raw(`CREATE FUNCTION ${schema}.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$`);
   for(const role of ['anon','authenticated']) {
    if(!(await trx.raw('SELECT 1 FROM pg_roles WHERE rolname=?',[role])).rows.length)await trx.raw(`CREATE ROLE ${role} NOLOGIN`);
    await trx.raw(`GRANT USAGE ON SCHEMA ${schema} TO ${role}; GRANT SELECT,INSERT,UPDATE,DELETE ON ${schema}.objects TO ${role}; GRANT SELECT ON ${schema}.cms_content TO ${role}`);
   }
   const policies=fs.readFileSync('src/database/migrations/20261107101708_cms_video_storage_policies.sql','utf8').replaceAll('storage.',schema+'.').replaceAll('public.cms_content',schema+'.cms_content').replaceAll('auth.jwt()',schema+'.jwt()');
   await trx.raw(policies);await trx.raw(policies);
   await trx('objects').insert([{bucket_id:'lah-cms-video',name:ticket.name},{bucket_id:'lah-cms-video',name:'22222222-2222-4222-8222-222222222222.mp4'}]);
   for(const role of ['anon','authenticated']) {
    await trx.raw(`SET LOCAL ROLE ${role}`);await trx.raw("SELECT set_config('request.jwt.claims',?,true)",[JSON.stringify({user_metadata:{role:'admin'}})]);
    assert.deepEqual((await trx('objects')).map(x=>x.name),[ticket.name]);
    for(const sql of [`SELECT * FROM ${schema}.cms_video_uploads`,`INSERT INTO ${schema}.objects VALUES ('lah-cms-video','33333333-3333-4333-8333-333333333333.mp4')`]) {await trx.raw('SAVEPOINT forbidden');await assert.rejects(trx.raw(sql),{code:'42501'});await trx.raw('ROLLBACK TO SAVEPOINT forbidden');}
    await trx.raw('RESET ROLE');
   }
   await trx.raw('SET LOCAL ROLE authenticated');await trx.raw("SELECT set_config('request.jwt.claims',?,true)",[JSON.stringify({app_metadata:{role:'admin'}})]);
   assert.equal((await trx('objects')).length,2);
   await trx('objects').insert({bucket_id:'lah-cms-video',name:'33333333-3333-4333-8333-333333333333.mp4'});
   assert.equal(await trx('objects').update({name:'overwritten.mp4'}),0);assert.equal(await trx('objects').delete(),0);await trx.raw('RESET ROLE');
  });
  assert.equal((await request('PATCH','/admin/videos/'+row.id,{status:'Draft'})).status,200);
  assert.equal((await request('GET',mediaUrl,undefined,null)).status,404);
  // Legacy WebM uploads that are already Ready keep serving on the read routes.
  const legacyName='44444444-4444-4444-8444-444444444444.webm';
  await db('cms_video_uploads').insert({name:legacyName,size_bytes:8,mime_type:'video/webm',duration_seconds:15,created_by:'test-admin',status:'Ready'});
  assert.equal((await request('GET','/admin/video-media/'+legacyName)).status,200);
  assert.equal((await request('PATCH','/admin/videos/'+row.id,{teaserUrl:'/api/video-media/'+legacyName,status:'Published'})).status,200);
  const legacy=await request('GET','/video-media/'+legacyName,undefined,null);assert.equal(legacy.status,307);assert.ok(legacy.headers.get('location').includes('/object/sign/'));
  assert.equal((await request('PATCH','/admin/videos/'+row.id,{teaserUrl:'',teaserStartSeconds:null,teaserEndSeconds:null})).status,200);
 } finally { storageFail=false;await db.raw('SET search_path TO public');await db.raw('DROP SCHEMA ?? CASCADE',[schema]); }
});
