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

// ---- publicMedia.service: sync Published media into the public CDN bucket ----
const http=require('node:http');
const {before}=require('node:test');
const svc=()=>require('../dist/services/publicMedia.service');
const requests=[];const objects=new Map();const bucket=new Set();let storageFail=false,upstream,onGet=null;
before(async()=>{
 upstream=http.createServer((req,res)=>{
  const chunks=[];req.on('data',c=>chunks.push(c));req.on('end',async()=>{
   // Admin auth for route-level tests; not a Storage request, so never recorded or failed.
   if(req.url==='/auth/v1/user'){res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({id:'pm-admin',app_metadata:{role:req.headers.authorization==='Bearer admin'?'admin':'member'}}));return;}
   const body=Buffer.concat(chunks);requests.push({method:req.method,url:req.url,headers:req.headers,body});
   if(storageFail){res.writeHead(503);res.end('{}');return;}
   // Object metadata (size/content_type); `infoSize` lets a test declare a large file without allocating it.
   if(req.method==='GET'&&req.url.startsWith('/storage/v1/object/info/')){
    const object=objects.get(req.url.slice('/storage/v1/object/info/'.length));
    if(!object){res.writeHead(404);res.end('{}');return;}
    res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({name:'x',size:object.infoSize??object.bytes.length,content_type:object.mime}));return;
   }
   if(req.method==='GET'&&req.url.startsWith('/storage/v1/object/authenticated/')){
    if(onGet){const hook=onGet;onGet=null;await hook(req);}
    const object=objects.get(req.url.slice('/storage/v1/object/authenticated/'.length));
    if(!object){res.writeHead(404);res.end('{}');return;}
    res.writeHead(200,{'Content-Type':object.mime,'Content-Length':object.bytes.length});res.end(object.bytes);return;
   }
   // R2 (S3 API) for the public bucket: ListObjectsV2 pages of 1000, the offset as continuation token.
   if(req.method==='GET'&&req.url.startsWith('/lah-public-media?')){
    const query=new URL(req.url,'http://x').searchParams;assert.equal(query.get('list-type'),'2');
    const offset=Number(query.get('continuation-token')||0),limit=Number(query.get('max-keys'));
    const keys=[...bucket].sort(),page=keys.slice(offset,offset+limit),more=offset+limit<keys.length;
    res.writeHead(200,{'Content-Type':'application/xml'});
    res.end(`<?xml version="1.0" encoding="UTF-8"?><ListBucketResult>${page.map(k=>`<Contents><Key>${k}</Key></Contents>`).join('')}<IsTruncated>${more}</IsTruncated>${more?`<NextContinuationToken>${offset+limit}</NextContinuationToken>`:''}</ListBucketResult>`);return;
   }
   if(req.method==='PUT'&&req.url.startsWith('/lah-public-media/')){bucket.add(req.url.split('/').pop());res.writeHead(200);res.end();return;}
   if(req.method==='DELETE'&&req.url.startsWith('/lah-public-media/')){bucket.delete(req.url.split('/').pop());res.writeHead(204);res.end();return;}
   res.writeHead(404);res.end('{}');
  });
 });
 await new Promise(r=>upstream.listen(0,'127.0.0.1',r));
 const origin=`http://127.0.0.1:${upstream.address().port}`;
 process.env.SUPABASE_URL=origin;process.env.SUPABASE_SERVICE_ROLE_KEY='service-test-key';
 Object.assign(process.env,{R2_ENDPOINT:origin,R2_ACCESS_KEY_ID:'test-ak',R2_SECRET_ACCESS_KEY:'test-sk',R2_PUBLIC_BUCKET:'lah-public-media',PUBLIC_MEDIA_BASE_URL:'https://media.test'});
});
after(async()=>{await new Promise(r=>upstream.close(r));});
const uuid=()=>crypto.randomUUID();
const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),Buffer.alloc(24)]);
const uploads=()=>requests.filter(r=>r.method==='PUT'&&r.url.startsWith('/lah-public-media/'));
const lists=()=>requests.filter(r=>r.method==='GET'&&r.url.startsWith('/lah-public-media?'));
const deletes=()=>requests.filter(r=>r.method==='DELETE'&&r.url.startsWith('/lah-public-media/'));
const deletedOf=()=>deletes().map(r=>r.url.split('/').pop());
const reset=()=>{requests.length=0;objects.clear();bucket.clear();storageFail=false;onGet=null;svc().resetPublicMediaCacheForTests();};
async function withMediaSchema(fn,{fullProduct=false}={}){
 await withSchema(async({schema,migrate})=>{
  const file=name=>fs.readFileSync('src/database/migrations/'+name,'utf8').replaceAll('public.',schema+'.').replaceAll("schemaname='public'",`schemaname='${schema}'`);
  await db.raw(file('004_cms_content.sql'));await db.raw(file('20261107101642_cms_video_uploads.sql'));await db.raw(migrate());
  if(!fullProduct)await db.raw(`CREATE TABLE ${schema}.product(product_id text PRIMARY KEY, image_url text NOT NULL)`);
  else{
   // Columns the product routes read and write (create_tables.sql + 007), enum simplified to a CHECK.
   await db.raw(`CREATE TABLE ${schema}.category(category_id varchar(20) PRIMARY KEY, label varchar(50) NOT NULL)`);
   await db.raw(`CREATE TABLE ${schema}.product(product_id varchar(100) PRIMARY KEY, category_id varchar(20) NOT NULL REFERENCES ${schema}.category,
    title text NOT NULL, type text NOT NULL, price numeric(10,2) NOT NULL, delivery_type text NOT NULL CHECK (delivery_type IN ('DIGITAL','PHYSICAL')),
    status text NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE','PRE_ORDER','SOLD_OUT')), ships_on text NOT NULL, image_url text NOT NULL,
    availability_note text NOT NULL, description text[] NOT NULL DEFAULT '{}', href text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`);
   await db('category').insert({category_id:'music',label:'MUSIC'});
   await db.raw('CREATE TABLE store_order (LIKE public.store_order)');
   await db.raw('CREATE TABLE store_order_item (LIKE public.store_order_item)');
   await db.raw('CREATE TABLE product_digital_asset (LIKE public.product_digital_asset INCLUDING ALL)');
  }
  reset();await fn();
 });
}
const errors=async fn=>{const original=console.error,logged=[];console.error=(...args)=>logged.push(args);try{await fn();}finally{console.error=original;}return logged;};

test('mediaRef and normalizeMediaPath recognise only our own media references',()=>{
 const {mediaRef,normalizeMediaPath,publicMediaUrl,PUBLIC_MEDIA_BUCKET}=svc();
 const img=good+'.png',vid=good+'.mp4';
 assert.equal(PUBLIC_MEDIA_BUCKET,'lah-public-media');
 assert.deepEqual(mediaRef('/api/media/'+img),{name:img,source:'lah-cms',path:'/api/media/'+img});
 assert.deepEqual(mediaRef('/api/video-media/'+vid),{name:vid,source:'lah-cms-video',path:'/api/video-media/'+vid});
 assert.deepEqual(mediaRef('/api/video-media/'+good+'.webm'),{name:good+'.webm',source:'lah-cms-video',path:'/api/video-media/'+good+'.webm'});
 assert.equal(publicMediaUrl(img),'https://media.test/'+img);
 assert.equal(normalizeMediaPath(publicMediaUrl(img)),'/api/media/'+img);
 assert.equal(normalizeMediaPath(publicMediaUrl(vid)),'/api/video-media/'+vid);
 // Legacy Supabase public-bucket URLs (old data, old carts) still normalise to /api paths.
 const legacy=`${process.env.SUPABASE_URL}/storage/v1/object/public/lah-public-media/`;
 assert.equal(normalizeMediaPath(legacy+img),'/api/media/'+img);assert.equal(normalizeMediaPath(legacy+vid),'/api/video-media/'+vid);
 assert.equal(normalizeMediaPath('https://api.leeanhhuy.com/api/media/'+img),'/api/media/'+img);
 assert.equal(normalizeMediaPath('http://localhost:3001/api/video-media/'+vid),'/api/video-media/'+vid);
 for(const value of ['https://evil.example/x.png','https://evil.example/api/media/'+img,'https://evil.example/storage/v1/object/public/lah-public-media/'+img,
  'https://api.leeanhhuy.com/api/media/'+img+'?x=1','javascript:alert(1)','/api/media/'+good+'.gif',publicMediaUrl(good+'.webm'),'/api/media/'+vid,'/api/video-media/'+img,'']){
  assert.equal(mediaRef(value),null,value);assert.equal(normalizeMediaPath(value),value);
 }
 assert.equal(mediaRef('/api/media/../x'),null);assert.equal(mediaRef(null),null);assert.equal(normalizeMediaPath(42),42);
});

test('syncPublicMedia uploads Published media and removes it when no longer referenced',{skip:process.env.LAH_DB_TEST!=='1'},async()=>{
 await withMediaSchema(async()=>{
  const {syncPublicMedia}=svc();
  const name=uuid()+'.png',path='/api/media/'+name;objects.set('lah-cms/'+name,{bytes:png,mime:'image/png'});
  await db('cms_content').insert({kind:'news',id:'a',status:'Published',data:{imageUrl:path}});
  await syncPublicMedia([path,'https://evil.example/x.png',null]);
  const [up]=uploads();assert.equal(uploads().length,1);
  assert.equal(up.url,'/lah-public-media/'+name);
  assert.equal(up.headers['cache-control'],'public, max-age=604800');assert.equal(up.headers['content-type'],'image/png');
  assert.match(up.headers.authorization,/^AWS4-HMAC-SHA256 Credential=test-ak\//);assert.deepEqual(up.body,png);
  const row=await db('public_media_objects').where({name}).first();assert.equal(row.source_bucket,'lah-cms');assert.equal(Number(row.size_bytes),png.length);
  requests.length=0;await syncPublicMedia([path]);assert.equal(requests.length,0,'already synced: no re-upload');
  await db('cms_content').where({id:'a'}).update({status:'Draft'});
  await syncPublicMedia([path]);
  assert.equal(uploads().length,0);assert.equal(deletes().length,1);
  assert.equal(deletes()[0].url,'/lah-public-media/'+name);
  assert.equal(await db('public_media_objects').where({name}).first(),undefined);
 });
});

test('shared image stays public while a product still references it',{skip:process.env.LAH_DB_TEST!=='1'},async()=>{
 await withMediaSchema(async()=>{
  const {syncPublicMedia}=svc();
  const name=uuid()+'.jpg',path='/api/media/'+name;objects.set('lah-cms/'+name,{bytes:Buffer.from([255,216,255,0,1,2,3,4,5,6,7,8]),mime:'image/jpeg'});
  await db('cms_content').insert({kind:'news',id:'a',status:'Published',data:{imageUrl:path}});await db('product').insert({product_id:'p',image_url:path});
  await syncPublicMedia([path]);assert.equal(uploads()[0].headers['content-type'],'image/jpeg');
  await db('cms_content').where({id:'a'}).update({status:'Draft'});requests.length=0;
  await syncPublicMedia([path]);
  assert.equal(deletes().length,0);assert.ok(await db('public_media_objects').where({name}).first());
 });
});

test('drafts, unready, oversized and webm teasers are never uploaded',{skip:process.env.LAH_DB_TEST!=='1'},async()=>{
 await withMediaSchema(async()=>{
  const {syncPublicMedia,reconcilePublicMedia}=svc();
  const draft=uuid()+'.png',pending=uuid()+'.mp4',big=uuid()+'.mp4',liar=uuid()+'.mp4',webm=uuid()+'.webm',wrongMime=uuid()+'.webp',bigImg=uuid()+'.png';
  objects.set('lah-cms/'+draft,{bytes:png,mime:'image/png'});objects.set('lah-cms/'+wrongMime,{bytes:png,mime:'text/html'});
  objects.set('lah-cms/'+bigImg,{bytes:png,mime:'image/png',infoSize:16*1024*1024});
  objects.set('lah-cms-video/'+pending,{bytes:Buffer.alloc(64),mime:'video/mp4'});
  objects.set('lah-cms-video/'+big,{bytes:Buffer.alloc(64),mime:'video/mp4'});
  // Safety net: the upload row claims 64 bytes but the stored file is 16 MiB.
  objects.set('lah-cms-video/'+liar,{bytes:Buffer.alloc(16*1024*1024),mime:'video/mp4'});
  objects.set('lah-cms-video/'+webm,{bytes:Buffer.alloc(64),mime:'video/webm'});
  const upload=(name,status,size_bytes=64)=>({name,size_bytes,mime_type:name.endsWith('.webm')?'video/webm':'video/mp4',duration_seconds:15,status,created_by:'admin'});
  await db('cms_video_uploads').insert([upload(pending,'Pending'),upload(big,'Ready',16*1024*1024),upload(liar,'Ready'),upload(webm,'Ready')]);
  await db('cms_content').insert([{kind:'news',id:'d',status:'Draft',data:{imageUrl:'/api/media/'+draft}},{kind:'news',id:'w',status:'Published',data:{imageUrl:'/api/media/'+wrongMime}},
   {kind:'news',id:'b',status:'Published',data:{imageUrl:'/api/media/'+bigImg}},
   ...[pending,big,liar,webm].map((name,i)=>({kind:'video',id:'v'+i,status:'Published',data:{teaserUrl:'/api/video-media/'+name}}))]);
  const logged=await errors(async()=>{
   await syncPublicMedia(['/api/media/'+draft,'/api/video-media/'+pending,'/api/video-media/'+big,'/api/video-media/'+liar,'/api/video-media/'+webm,'/api/media/'+wrongMime,'/api/media/'+bigImg]);
   assert.deepEqual(await reconcilePublicMedia(),{added:0,removed:0,skipped:5,failed:0,pending:0,enabled:true});
  });
  assert.deepEqual(logged,[]);assert.equal(uploads().length,0);assert.equal(deletes().length,0);
  assert.equal((await db('public_media_objects')).length,0);
  assert.ok(!requests.some(r=>r.url.includes(draft)||r.url.includes(pending)||r.url.includes(webm)),'draft/unready/webm never read');
  // Oversized or mismatched media is decided from metadata: the object itself is never downloaded.
  const downloads=requests.filter(r=>r.url.startsWith('/storage/v1/object/authenticated/'));
  assert.ok(!downloads.some(r=>r.url.includes(big)||r.url.includes(bigImg)||r.url.includes(wrongMime)),'oversized/mismatched never downloaded');
  assert.equal(downloads.filter(r=>r.url.includes(liar)).length,2,'row-size mismatch still capped by maxContentLength');
 });
});

test('storage failures are logged without URLs and leave the table unchanged',{skip:process.env.LAH_DB_TEST!=='1'},async()=>{
 await withMediaSchema(async()=>{
  const {syncPublicMedia}=svc();
  const name=uuid()+'.png',path='/api/media/'+name,ok=uuid()+'.png';
  objects.set('lah-cms/'+name,{bytes:png,mime:'image/png'});
  await db('cms_content').insert({kind:'news',id:'a',status:'Published',data:{imageUrl:path}});
  storageFail=true;
  const logged=await errors(()=>syncPublicMedia([path]));
  assert.equal((await db('public_media_objects')).length,0);
  assert.deepEqual(logged,[['public-media sync failed',{code:503}]]);
  // one failing name does not block the others
  storageFail=false;objects.set('lah-cms/'+ok,{bytes:png,mime:'image/png'});await db('product').insert({product_id:'p',image_url:'/api/media/'+ok});
  const missing=uuid()+'.png';await db('product').insert({product_id:'q',image_url:'/api/media/'+missing});
  const logged2=await errors(()=>syncPublicMedia(['/api/media/'+missing,'/api/media/'+ok]));
  assert.deepEqual(logged2,[['public-media sync failed',{code:404}]]);
  assert.deepEqual((await db('public_media_objects')).map(r=>r.name),[ok]);
  // reconcile reports per-name failures in `failed` instead of hiding them; the earlier 503 name is added now.
  let result;
  const logged3=await errors(async()=>{result=await svc().reconcilePublicMedia();});
  assert.deepEqual(result,{added:1,removed:0,skipped:0,failed:1,pending:0,enabled:true});
  assert.deepEqual((await db('public_media_objects').orderBy('name')).map(r=>r.name),[name,ok].sort());
  assert.deepEqual(logged3,[['public-media sync failed',{code:404}]]);
 });
});

test('reconcilePublicMedia adds missing objects and removes stale rows',{skip:process.env.LAH_DB_TEST!=='1'},async()=>{
 await withMediaSchema(async()=>{
  const {reconcilePublicMedia}=svc();
  const news=uuid()+'.webp',teaser=uuid()+'.mp4',prod=uuid()+'.png',stale=uuid()+'.png',kept=uuid()+'.png';
  const webp=Buffer.concat([Buffer.from('RIFF'),Buffer.alloc(4),Buffer.from('WEBP'),Buffer.alloc(8)]);
  objects.set('lah-cms/'+news,{bytes:webp,mime:'image/webp'});objects.set('lah-cms-video/'+teaser,{bytes:Buffer.alloc(64),mime:'video/mp4'});objects.set('lah-cms/'+prod,{bytes:png,mime:'image/png'});
  await db('cms_video_uploads').insert({name:teaser,size_bytes:64,mime_type:'video/mp4',duration_seconds:15,status:'Ready',created_by:'admin'});
  await db('cms_content').insert([{kind:'news',id:'n',status:'Published',data:{imageUrl:'/api/media/'+news}},{kind:'video',id:'v',status:'Published',data:{teaserUrl:'/api/video-media/'+teaser}},
   {kind:'music',id:'m',status:'Published',data:{imageUrl:'/api/media/'+kept}}]);
  await db('product').insert({product_id:'p',image_url:'/api/media/'+prod});
  await db('public_media_objects').insert([{name:stale,source_bucket:'lah-cms',size_bytes:5},{name:kept,source_bucket:'lah-cms',size_bytes:5}]);
  bucket.add(stale);bucket.add(kept);
  assert.deepEqual(await reconcilePublicMedia(),{added:3,removed:1,skipped:0,failed:0,pending:0,enabled:true});
  assert.deepEqual(uploads().map(r=>[r.url.split('/').pop(),r.headers['content-type']]).sort(),[[news,'image/webp'],[prod,'image/png'],[teaser,'video/mp4']].sort());
  assert.deepEqual(deletedOf(),[stale]);
  assert.deepEqual((await db('public_media_objects').orderBy('name')).map(r=>[r.name,r.source_bucket]),[[kept,'lah-cms'],[news,'lah-cms'],[prod,'lah-cms'],[teaser,'lah-cms-video']].sort((a,b)=>a[0]<b[0]?-1:1));
  assert.deepEqual([...bucket].sort(),[kept,news,prod,teaser].sort());
  requests.length=0;assert.deepEqual(await reconcilePublicMedia(),{added:0,removed:0,skipped:0,failed:0,pending:0,enabled:true});
  assert.equal(uploads().length+deletes().length,0);assert.equal(lists().length,1);
 });
});

test('reconcilePublicMedia deletes orphan bucket objects and restores missing rows across list pages',{skip:process.env.LAH_DB_TEST!=='1'},async()=>{
 await withMediaSchema(async()=>{
  const {reconcilePublicMedia}=svc();
  const orphan=uuid()+'.png',wanted=uuid()+'.png',draft=uuid()+'.png';
  objects.set('lah-cms/'+wanted,{bytes:png,mime:'image/png'});
  await db('product').insert({product_id:'p',image_url:'/api/media/'+wanted});
  await db('cms_content').insert({kind:'news',id:'d',status:'Draft',data:{imageUrl:'/api/media/'+draft}});
  // 1001 listed objects force a second page (limit 1000); none has a table row.
  bucket.add(orphan);bucket.add(wanted);bucket.add(draft);for(let i=0;i<998;i++)bucket.add('legacy-'+String(i).padStart(4,'0')+'.png');
  assert.deepEqual(await reconcilePublicMedia(),{added:1,removed:1000,skipped:0,failed:0,pending:0,enabled:true});
  assert.equal(lists().length,2);assert.ok(!lists()[0].url.includes('continuation-token'));assert.match(lists()[1].url,/continuation-token=1000(&|$)/);
  assert.deepEqual([...bucket],[wanted]);
  assert.deepEqual((await db('public_media_objects')).map(r=>r.name),[wanted]);
  assert.equal(uploads().length,1);
 });
});

// Rows and bucket can drift apart (bucket emptied by hand without TRUNCATE, object deleted on the dashboard).
const sourceGets=()=>requests.filter(r=>r.method==='GET'&&r.url.startsWith('/storage/v1/object/authenticated/'));
test('reconcilePublicMedia re-uploads a wanted object whose row exists but whose object is missing',{skip:process.env.LAH_DB_TEST!=='1'},async()=>{
 await withMediaSchema(async()=>{
  const name=uuid()+'.png';
  objects.set('lah-cms/'+name,{bytes:png,mime:'image/png'});
  await db('product').insert({product_id:'p',image_url:'/api/media/'+name});
  await db('public_media_objects').insert({name,source_bucket:'lah-cms',size_bytes:png.length});
  assert.deepEqual(await svc().reconcilePublicMedia(),{added:1,removed:0,skipped:0,failed:0,pending:0,enabled:true});
  assert.deepEqual(sourceGets().map(r=>r.url),['/storage/v1/object/authenticated/lah-cms/'+name]);
  assert.deepEqual(uploads().map(r=>r.url),['/lah-public-media/'+name]);
  assert.deepEqual([...bucket],[name]);
  assert.deepEqual((await db('public_media_objects')).map(r=>r.name),[name]);
 });
});

test('reconcilePublicMedia leaves a wanted object with a row and a listed object alone',{skip:process.env.LAH_DB_TEST!=='1'},async()=>{
 await withMediaSchema(async()=>{
  const name=uuid()+'.png';
  objects.set('lah-cms/'+name,{bytes:png,mime:'image/png'});
  await db('product').insert({product_id:'p',image_url:'/api/media/'+name});
  await db('public_media_objects').insert({name,source_bucket:'lah-cms',size_bytes:png.length});bucket.add(name);
  assert.deepEqual(await svc().reconcilePublicMedia(),{added:0,removed:0,skipped:0,failed:0,pending:0,enabled:true});
  // Only the listing call: no info, no download, no upload, no delete.
  assert.deepEqual(requests.map(r=>r.method+' '+r.url.split('?')[0]),['GET /lah-public-media']);
 });
});

test('reconcilePublicMedia drops the row of an unwanted name whose object is already gone',{skip:process.env.LAH_DB_TEST!=='1'},async()=>{
 await withMediaSchema(async()=>{
  const name=uuid()+'.png';
  await db('cms_content').insert({kind:'news',id:'d',status:'Draft',data:{imageUrl:'/api/media/'+name}});
  await db('public_media_objects').insert({name,source_bucket:'lah-cms',size_bytes:png.length});
  const logged=await errors(async()=>assert.deepEqual(await svc().reconcilePublicMedia(),{added:0,removed:1,skipped:0,failed:0,pending:0,enabled:true}));
  assert.deepEqual(logged,[]);
  assert.deepEqual(deletedOf(),[name]);
  assert.equal((await db('public_media_objects')).length,0);
  assert.equal(sourceGets().length+uploads().length,0);
 });
});

test('a failed bucket listing fails reconcile without adding or removing anything',{skip:process.env.LAH_DB_TEST!=='1'},async()=>{
 await withMediaSchema(async()=>{
  const wanted=uuid()+'.png',stale=uuid()+'.png';
  objects.set('lah-cms/'+wanted,{bytes:png,mime:'image/png'});
  await db('product').insert({product_id:'p',image_url:'/api/media/'+wanted});
  await db('public_media_objects').insert({name:stale,source_bucket:'lah-cms',size_bytes:1});
  storageFail=true;
  await assert.rejects(svc().reconcilePublicMedia(),{name:'R2Error',code:503});
  assert.deepEqual(requests.map(r=>r.method+' '+r.url.split('?')[0]),['GET /lah-public-media']);
  assert.deepEqual((await db('public_media_objects')).map(r=>r.name),[stale]);
 });
});

test('reconcilePublicMedia reports items past its deadline as pending and touches nothing',{skip:process.env.LAH_DB_TEST!=='1'},async()=>{
 await withMediaSchema(async()=>{
  const wanted=uuid()+'.png',stale=uuid()+'.png';
  objects.set('lah-cms/'+wanted,{bytes:png,mime:'image/png'});
  await db('product').insert({product_id:'p',image_url:'/api/media/'+wanted});
  await db('public_media_objects').insert({name:stale,source_bucket:'lah-cms',size_bytes:1});bucket.add(stale);
  assert.deepEqual(await svc().reconcilePublicMedia({deadline:Date.now()-1}),{added:0,removed:0,skipped:0,failed:0,pending:2,enabled:true});
  assert.deepEqual(requests.map(r=>r.method+' '+r.url.split('?')[0]),['GET /lah-public-media']);
  // The next run without a deadline finishes the work.
  assert.deepEqual(await svc().reconcilePublicMedia(),{added:1,removed:1,skipped:0,failed:0,pending:0,enabled:true});
 });
});

test('public media is disabled without the service key or the table, and makes no requests',{skip:process.env.LAH_DB_TEST!=='1'},async()=>{
 await withSchema(async({migrate})=>{
  const {reconcilePublicMedia,syncPublicMedia,publicMediaEnabled}=svc();reset();
  assert.equal(await publicMediaEnabled(),false,'table missing');
  await db.raw(migrate());
  assert.equal(await publicMediaEnabled(),false,'cached for 60 s');
  svc().resetPublicMediaCacheForTests();assert.equal(await publicMediaEnabled(),true);
  // Each required variable (Supabase source key, R2 keys, public base URL) alone disables the service.
  for(const name of ['SUPABASE_SERVICE_ROLE_KEY','R2_ACCESS_KEY_ID','R2_SECRET_ACCESS_KEY','PUBLIC_MEDIA_BASE_URL']){
   const key=process.env[name];delete process.env[name];svc().resetPublicMediaCacheForTests();
   try{
    assert.equal(await publicMediaEnabled(),false,name);
    assert.deepEqual(await reconcilePublicMedia(),{added:0,removed:0,skipped:0,failed:0,pending:0,enabled:false});
    await syncPublicMedia(['/api/media/'+good+'.png']);
    assert.equal(requests.length,0,name);
   }finally{process.env[name]=key;}
  }
 });
});

test('mediaRef recognises media base URLs and rejects look-alikes',()=>{
 const {mediaRef,normalizeMediaPath}=svc();
 const img=good+'.png',vid=good+'.mp4';
 assert.equal(normalizeMediaPath('https://media.test/'+img),'/api/media/'+img);
 assert.equal(normalizeMediaPath('https://media.test/'+vid),'/api/video-media/'+vid);
 for(const value of ['https://media.test.evil.com/'+img,'https://media.test/'+img+'?x=1','https://media.test/'+img+'#a','https://media.test/a/'+img,
  'https://media.test/'+good+'.webm','http://media.test/'+img,'https://user@media.test/'+img,'https://media.test/']){
  assert.equal(mediaRef(value),null,value);
 }
});

test('PUBLIC_MEDIA_BASE_URL is normalised or disables the service',{skip:process.env.LAH_DB_TEST!=='1'},async()=>{
 await withSchema(async({migrate})=>{
  await db.raw(migrate());
  const {mediaBaseUrl,publicMediaUrl,publicMediaEnabled,resetPublicMediaCacheForTests}=svc();
  const saved=process.env.PUBLIC_MEDIA_BASE_URL;
  const check=async(value,expected)=>{
   process.env.PUBLIC_MEDIA_BASE_URL=value;resetPublicMediaCacheForTests();
   assert.equal(mediaBaseUrl(),expected,value);assert.equal(await publicMediaEnabled(),expected!==null,value);
  };
  try{
   await check('https://media.test/','https://media.test');assert.equal(publicMediaUrl(good+'.png'),'https://media.test/'+good+'.png');
   await check('http://127.0.0.1:9','http://127.0.0.1:9');
   for(const bad of ['https://media.test/sub','https://media.test?x=1','ftp://media.test','http://media.test','https://u:p@media.test',''])await check(bad,null);
  }finally{process.env.PUBLIC_MEDIA_BASE_URL=saved;resetPublicMediaCacheForTests();}
 });
});

test('an unpublish that syncs while an upload is in flight still ends with the object removed',{skip:process.env.LAH_DB_TEST!=='1'},async()=>{
 await withMediaSchema(async()=>{
  const {syncPublicMedia}=svc();
  const name=uuid()+'.png',path='/api/media/'+name;objects.set('lah-cms/'+name,{bytes:png,mime:'image/png'});
  await db('cms_content').insert({kind:'news',id:'a',status:'Published',data:{imageUrl:path}});
  // Between sync A's private GET and its public POST: the admin unpublishes and sync B runs (no row yet -> no DELETE).
  onGet=async()=>{await db('cms_content').where({id:'a'}).update({status:'Draft'});await syncPublicMedia([path]);assert.equal(deletes().length,0);};
  await syncPublicMedia([path]);
  assert.equal(uploads().length,1);assert.equal(deletes().length,1);assert.deepEqual(deletedOf(),[name]);
  assert.equal(bucket.has(name),false);assert.equal(await db('public_media_objects').where({name}).first(),undefined);
 });
});

// ---- Admin writes normalize our media URLs and sync the public bucket after commit ----
let appServer,apiBase;
before(async()=>{
 process.env.SUPABASE_PUBLISHABLE_KEY='public-media-test-key';
 appServer=http.createServer(require('../dist/index').default);await new Promise(r=>appServer.listen(0,'127.0.0.1',r));
 apiBase=`http://127.0.0.1:${appServer.address().port}/api`;
});
after(async()=>{await new Promise(r=>appServer.close(r));});
const api=async(method,endpoint,body)=>{
 const response=await fetch(apiBase+endpoint,{method,headers:{'Content-Type':'application/json',Authorization:'Bearer admin'},...(body===undefined?{}:{body:JSON.stringify(body)})});
 return {status:response.status,body:await response.json()};
};
const uploadedNames=()=>uploads().map(r=>r.url.split('/').pop()).sort();
const deletedNames=()=>deletedOf().sort();
const productBody=(id,image_url)=>({product_id:id,category_id:'music',title:'Songbook',type:'PDF',price:50000,delivery_type:'DIGITAL',ships_on:'Email',image_url,availability_note:'Now',description:['x'],href:'/store'});

test('CMS saves store public/absolute media URLs as /api paths and sync on publish, replace and delete',{skip:process.env.LAH_DB_TEST!=='1'},async()=>{
 await withMediaSchema(async()=>{
  const {publicMediaUrl}=svc();
  const a=uuid()+'.png',b=uuid()+'.webp',teaser=uuid()+'.mp4';
  objects.set('lah-cms/'+a,{bytes:png,mime:'image/png'});objects.set('lah-cms/'+b,{bytes:png,mime:'image/webp'});
  objects.set('lah-cms-video/'+teaser,{bytes:Buffer.alloc(64),mime:'video/mp4'});
  const stored=async id=>(await db('cms_content').where({id}).first()).data;
  // Draft: normalized, but nothing is uploaded.
  const created=await api('POST','/admin/news',{id:'n1',title:'News',summary:'Body',imageUrl:'https://api.leeanhhuy.com/api/media/'+a});
  assert.equal(created.status,201);assert.equal(created.body.imageUrl,'/api/media/'+a);
  assert.equal((await stored('n1')).imageUrl,'/api/media/'+a);assert.equal(uploads().length,0);
  // Review Focus 2: PATCH with the public bucket URL stores the /api path; publishing uploads it.
  const published=await api('PATCH','/admin/news/n1',{status:'Published',imageUrl:publicMediaUrl(a)});
  assert.equal(published.status,200);assert.equal((await stored('n1')).imageUrl,'/api/media/'+a);
  assert.deepEqual(uploadedNames(),[a]);assert.equal(deletes().length,0);
  // Replacing the image uploads the new one and removes the old one.
  requests.length=0;
  assert.equal((await api('PUT','/admin/news/n1',{title:'News',summary:'Body',status:'Published',imageUrl:publicMediaUrl(b)})).status,200);
  assert.equal((await stored('n1')).imageUrl,'/api/media/'+b);
  assert.deepEqual(uploadedNames(),[b]);assert.deepEqual(deletedNames(),[a]);
  // Deleting the content removes its image from the public bucket.
  requests.length=0;
  assert.equal((await api('DELETE','/admin/news/n1')).status,200);
  assert.deepEqual(deletedNames(),[b]);assert.equal(uploads().length,0);
  assert.deepEqual(await db('public_media_objects'),[]);
  // teaserUrl is normalized too and a Ready teaser is published on save.
  await db('cms_video_uploads').insert({name:teaser,size_bytes:64,mime_type:'video/mp4',duration_seconds:15,status:'Ready',created_by:'admin'});
  requests.length=0;
  const video=await api('POST','/admin/videos',{id:'v1',title:'Clip',status:'Published',videoUrl:'https://youtu.be/upC0R-u8XhQ',teaserUrl:'http://localhost:3001/api/video-media/'+teaser});
  assert.equal(video.status,201);assert.equal((await stored('v1')).teaserUrl,'/api/video-media/'+teaser);
  assert.deepEqual(uploadedNames(),[teaser]);
  // Foreign URLs are stored unchanged and never synced.
  requests.length=0;
  assert.equal((await api('POST','/admin/news',{id:'n2',title:'Ext',summary:'x',status:'Published',imageUrl:'https://cdn.example.com/x.png'})).status,201);
  assert.equal((await stored('n2')).imageUrl,'https://cdn.example.com/x.png');assert.equal(requests.length,0);
 });
});

test('product saves store /api image paths and sync old and new images',{skip:process.env.LAH_DB_TEST!=='1'},async()=>{
 await withMediaSchema(async()=>{
  const {publicMediaUrl}=svc();
  const a=uuid()+'.png',b=uuid()+'.png';
  objects.set('lah-cms/'+a,{bytes:png,mime:'image/png'});objects.set('lah-cms/'+b,{bytes:png,mime:'image/png'});
  const image=async()=>(await db('product').where({product_id:'p1'}).first()).image_url;
  const created=await api('POST','/products',productBody('p1','https://api.leeanhhuy.com/api/media/'+a));
  assert.equal(created.status,201);assert.equal(await image(),'/api/media/'+a);assert.deepEqual(uploadedNames(),[a]);
  // Review Focus 2: PUT with the public bucket URL; A -> B uploads B and removes A (no one else uses it).
  requests.length=0;
  assert.equal((await api('PUT','/products/p1',productBody('p1',publicMediaUrl(b)))).status,200);
  assert.equal(await image(),'/api/media/'+b);assert.deepEqual(uploadedNames(),[b]);assert.deepEqual(deletedNames(),[a]);
  // PATCH without an image change makes no Storage writes.
  requests.length=0;
  assert.equal((await api('PATCH','/products/p1',{status:'SOLD_OUT'})).status,200);
  assert.equal(uploads().length+deletes().length,0);
  // PATCH image_url is normalized as well.
  assert.equal((await api('PATCH','/products/p1',{image_url:'http://127.0.0.1:3001/api/media/'+a})).status,200);
  assert.equal(await image(),'/api/media/'+a);assert.deepEqual(uploadedNames(),[a]);assert.deepEqual(deletedNames(),[b]);
  // Delete removes the image from the public bucket.
  requests.length=0;
  assert.equal((await api('DELETE','/products/p1')).status,200);
  assert.deepEqual(deletedNames(),[a]);assert.deepEqual(await db('public_media_objects'),[]);
 },{fullProduct:true});
});

test('a Storage outage never fails CMS or product saves',{skip:process.env.LAH_DB_TEST!=='1'},async()=>{
 await withMediaSchema(async()=>{
  const a=uuid()+'.png',b=uuid()+'.png';
  objects.set('lah-cms/'+a,{bytes:png,mime:'image/png'});objects.set('lah-cms/'+b,{bytes:png,mime:'image/png'});
  storageFail=true;
  const logged=await errors(async()=>{
   assert.equal((await api('POST','/admin/news',{id:'n1',title:'News',summary:'Body',status:'Published',imageUrl:'/api/media/'+a})).status,201);
   assert.equal((await api('PUT','/admin/news/n1',{title:'News 2',summary:'Body',status:'Published',imageUrl:'/api/media/'+b})).status,200);
   assert.equal((await api('POST','/products',productBody('p1','/api/media/'+a))).status,201);
   assert.equal((await api('PUT','/products/p1',{...productBody('p1','/api/media/'+b),title:'Songbook 2'})).status,200);
  });
  const news=await db('cms_content').where({id:'n1'}).first();
  assert.equal(news.data.title,'News 2');assert.equal(news.status,'Published');assert.equal(news.data.imageUrl,'/api/media/'+b);
  const product=await db('product').where({product_id:'p1'}).first();
  assert.equal(product.title,'Songbook 2');assert.equal(product.image_url,'/api/media/'+b);
  assert.ok(logged.length>0);
  for(const entry of logged)assert.deepEqual(entry,['public-media sync failed',{code:503}]);
  assert.deepEqual(await db('public_media_objects'),[]);
 },{fullProduct:true});
});

// ---- Public GETs serve synced media from the CDN; admin GETs and unsynced names keep /api paths ----
const getJson=async(endpoint,headers={})=>{const response=await fetch(apiBase+endpoint,{headers});return {status:response.status,body:await response.json(),headers:response.headers};};

test('public GETs return CDN URLs for synced media only; admin GETs keep /api paths',{skip:process.env.LAH_DB_TEST!=='1'},async()=>{
 await withMediaSchema(async()=>{
  const {publicMediaUrl}=svc();
  const img=uuid()+'.png',unsynced=uuid()+'.png',teaser=uuid()+'.mp4',prod=uuid()+'.png';
  for(const name of [img,prod])objects.set('lah-cms/'+name,{bytes:png,mime:'image/png'});
  objects.set('lah-cms-video/'+teaser,{bytes:Buffer.alloc(64),mime:'video/mp4'});
  await db('cms_video_uploads').insert({name:teaser,size_bytes:64,mime_type:'video/mp4',duration_seconds:15,status:'Ready',created_by:'admin'});
  assert.equal((await api('POST','/admin/news',{id:'n1',title:'N',summary:'x',status:'Published',imageUrl:'/api/media/'+img})).status,201);
  assert.equal((await api('POST','/admin/news',{id:'n2',title:'N2',summary:'x',status:'Published',imageUrl:'/api/media/'+unsynced})).status,201);
  assert.equal((await api('POST','/admin/videos',{id:'v1',title:'V',status:'Published',videoUrl:'https://youtu.be/upC0R-u8XhQ',teaserUrl:'/api/video-media/'+teaser})).status,201);
  assert.equal((await api('POST','/products',productBody('p1','/api/media/'+prod))).status,201);
  const synced=new Set((await db('public_media_objects')).map(r=>r.name));
  await db('public_media_objects').where({name:unsynced}).del();assert.ok(!synced.has(unsynced));
  const news=await getJson('/news');
  assert.equal(news.status,200);assert.equal(news.headers.get('cache-control'),'private, no-cache, must-revalidate');
  assert.equal(news.body.find(i=>i.id==='n1').imageUrl,publicMediaUrl(img));
  assert.equal(news.body.find(i=>i.id==='n2').imageUrl,'/api/media/'+unsynced);
  assert.equal((await getJson('/news/n1')).body.imageUrl,publicMediaUrl(img));
  assert.equal((await getJson('/videos')).body[0].teaserUrl,publicMediaUrl(teaser));
  assert.equal((await getJson('/videos/v1')).body.teaserUrl,publicMediaUrl(teaser));
  assert.equal((await getJson('/products')).body[0].image_url,publicMediaUrl(prod));
  assert.equal((await getJson('/products/p1')).body.image_url,publicMediaUrl(prod));
  await db('product_digital_asset').insert({product_id:'p1',file_path:uuid()+'.pdf'});
  const quote=await fetch(apiBase+'/checkout/quote',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({items:[{productId:'p1',quantity:1}]})});
  assert.equal(quote.status,200);assert.equal((await quote.json()).items[0].imageUrl,publicMediaUrl(prod));
  // Admin CMS reads never rewrite; the stored value is untouched.
  assert.equal((await api('GET','/admin/news')).body.find(i=>i.id==='n1').imageUrl,'/api/media/'+img);
  assert.equal((await api('GET','/admin/news/n1')).body.imageUrl,'/api/media/'+img);
  assert.equal((await db('cms_content').where({id:'n1'}).first()).data.imageUrl,'/api/media/'+img);
 },{fullProduct:true});
});

test('public GETs keep /api URLs and answer 200 when public_media_objects is missing or the service is off',{skip:process.env.LAH_DB_TEST!=='1'},async()=>{
 await withMediaSchema(async()=>{
  const name=uuid()+'.png';
  await db('cms_content').insert({kind:'news',id:'n1',status:'Published',data:{title:'N',imageUrl:'/api/media/'+name}});
  await db('public_media_objects').insert({name,source_bucket:'lah-cms',size_bytes:1});
  // Service off (no key): rows exist but nothing is rewritten.
  const key=process.env.SUPABASE_SERVICE_ROLE_KEY;delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  try{assert.equal((await getJson('/news')).body[0].imageUrl,'/api/media/'+name);}finally{process.env.SUPABASE_SERVICE_ROLE_KEY=key;}
  // Review Focus 5: enabled check cached true, then the table disappears.
  svc().resetPublicMediaCacheForTests();assert.equal(await svc().publicMediaEnabled(),true);
  await db.raw('DROP TABLE public_media_objects');
  let res;const logged=await errors(async()=>{res=await getJson('/news');});
  assert.equal(res.status,200);assert.equal(res.body[0].imageUrl,'/api/media/'+name);
  // The fallback is logged with the Postgres code only (undefined_table), never a URL or token.
  assert.deepEqual(logged,[['public-media url rewrite failed',{code:'42P01'}]]);
 });
});

test('withPublicMediaUrls never mutates its input and ignores foreign values',{skip:process.env.LAH_DB_TEST!=='1'},async()=>{
 await withMediaSchema(async()=>{
  const {withPublicMediaUrls,publicMediaUrl}=svc();
  const name=uuid()+'.png';await db('public_media_objects').insert({name,source_bucket:'lah-cms',size_bytes:1});
  const items=[{id:1,imageUrl:'/api/media/'+name},{id:2,imageUrl:'https://cdn.example.com/x.png'},{id:3}];
  const frozen=JSON.stringify(items);
  const out=await withPublicMediaUrls(items,['imageUrl']);
  assert.equal(JSON.stringify(items),frozen);assert.equal(out[0].imageUrl,publicMediaUrl(name));
  assert.equal(out[1],items[1]);assert.equal(out[2],items[2]);
 });
});
