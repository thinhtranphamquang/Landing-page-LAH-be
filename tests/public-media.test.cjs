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
   const body=Buffer.concat(chunks);requests.push({method:req.method,url:req.url,headers:req.headers,body});
   if(storageFail){res.writeHead(503);res.end('{}');return;}
   if(req.method==='GET'&&req.url.startsWith('/storage/v1/object/authenticated/')){
    if(onGet){const hook=onGet;onGet=null;await hook(req);}
    const object=objects.get(req.url.slice('/storage/v1/object/authenticated/'.length));
    if(!object){res.writeHead(404);res.end('{}');return;}
    res.writeHead(200,{'Content-Type':object.mime,'Content-Length':object.bytes.length});res.end(object.bytes);return;
   }
   if(req.method==='POST'&&req.url==='/storage/v1/object/list/lah-public-media'){
    const {prefix,limit,offset}=JSON.parse(body);assert.equal(prefix,'');
    res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify([...bucket].sort().slice(offset,offset+limit).map(name=>({name,id:name}))));return;
   }
   if(req.method==='POST')bucket.add(req.url.split('/').pop());
   if(req.method==='DELETE')for(const name of JSON.parse(body).prefixes)bucket.delete(name);
   res.writeHead(200,{'Content-Type':'application/json'});res.end(req.method==='DELETE'?'[]':'{"Key":"x"}');
  });
 });
 await new Promise(r=>upstream.listen(0,'127.0.0.1',r));
 process.env.SUPABASE_URL=`http://127.0.0.1:${upstream.address().port}`;process.env.SUPABASE_SERVICE_ROLE_KEY='service-test-key';
});
after(async()=>{await new Promise(r=>upstream.close(r));});
const uuid=()=>crypto.randomUUID();
const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),Buffer.alloc(24)]);
const uploads=()=>requests.filter(r=>r.method==='POST'&&!r.url.includes('/object/list/'));
const lists=()=>requests.filter(r=>r.url.includes('/object/list/'));
const deletes=()=>requests.filter(r=>r.method==='DELETE');
const reset=()=>{requests.length=0;objects.clear();bucket.clear();storageFail=false;onGet=null;svc().resetPublicMediaCacheForTests();};
async function withMediaSchema(fn){
 await withSchema(async({schema,migrate})=>{
  const file=name=>fs.readFileSync('src/database/migrations/'+name,'utf8').replaceAll('public.',schema+'.').replaceAll("schemaname='public'",`schemaname='${schema}'`);
  await db.raw(file('004_cms_content.sql'));await db.raw(file('20261107101642_cms_video_uploads.sql'));await db.raw(migrate());
  await db.raw(`CREATE TABLE ${schema}.product(product_id text PRIMARY KEY, image_url text NOT NULL)`);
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
 assert.equal(publicMediaUrl(img),`${process.env.SUPABASE_URL}/storage/v1/object/public/lah-public-media/${img}`);
 assert.equal(normalizeMediaPath(publicMediaUrl(img)),'/api/media/'+img);
 assert.equal(normalizeMediaPath(publicMediaUrl(vid)),'/api/video-media/'+vid);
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
  assert.equal(up.url,'/storage/v1/object/lah-public-media/'+name);
  assert.equal(up.headers['cache-control'],'max-age=604800');assert.equal(up.headers['x-upsert'],'true');assert.equal(up.headers['content-type'],'image/png');
  assert.equal(up.headers.authorization,'Bearer service-test-key');assert.deepEqual(up.body,png);
  const row=await db('public_media_objects').where({name}).first();assert.equal(row.source_bucket,'lah-cms');assert.equal(Number(row.size_bytes),png.length);
  requests.length=0;await syncPublicMedia([path]);assert.equal(requests.length,0,'already synced: no re-upload');
  await db('cms_content').where({id:'a'}).update({status:'Draft'});
  await syncPublicMedia([path]);
  assert.equal(uploads().length,0);assert.equal(deletes().length,1);
  assert.equal(deletes()[0].url,'/storage/v1/object/lah-public-media');assert.deepEqual(JSON.parse(deletes()[0].body),{prefixes:[name]});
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
  const draft=uuid()+'.png',pending=uuid()+'.mp4',big=uuid()+'.mp4',webm=uuid()+'.webm',wrongMime=uuid()+'.webp';
  objects.set('lah-cms/'+draft,{bytes:png,mime:'image/png'});objects.set('lah-cms/'+wrongMime,{bytes:png,mime:'text/html'});
  objects.set('lah-cms-video/'+pending,{bytes:Buffer.alloc(64),mime:'video/mp4'});
  objects.set('lah-cms-video/'+big,{bytes:Buffer.alloc(16*1024*1024),mime:'video/mp4'});
  objects.set('lah-cms-video/'+webm,{bytes:Buffer.alloc(64),mime:'video/webm'});
  const upload=(name,status)=>({name,size_bytes:64,mime_type:name.endsWith('.webm')?'video/webm':'video/mp4',duration_seconds:15,status,created_by:'admin'});
  await db('cms_video_uploads').insert([upload(pending,'Pending'),upload(big,'Ready'),upload(webm,'Ready')]);
  await db('cms_content').insert([{kind:'news',id:'d',status:'Draft',data:{imageUrl:'/api/media/'+draft}},{kind:'news',id:'w',status:'Published',data:{imageUrl:'/api/media/'+wrongMime}},
   ...[pending,big,webm].map((name,i)=>({kind:'video',id:'v'+i,status:'Published',data:{teaserUrl:'/api/video-media/'+name}}))]);
  const logged=await errors(async()=>{
   await syncPublicMedia(['/api/media/'+draft,'/api/video-media/'+pending,'/api/video-media/'+big,'/api/video-media/'+webm,'/api/media/'+wrongMime]);
   assert.deepEqual(await reconcilePublicMedia(),{added:0,removed:0,skipped:3,enabled:true});
  });
  assert.deepEqual(logged,[]);assert.equal(uploads().length,0);assert.equal(deletes().length,0);
  assert.equal((await db('public_media_objects')).length,0);
  assert.ok(!requests.some(r=>r.url.includes(draft)||r.url.includes(pending)||r.url.includes(webm)),'draft/unready/webm never read');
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
  assert.deepEqual(await reconcilePublicMedia(),{added:3,removed:1,skipped:0,enabled:true});
  assert.deepEqual(uploads().map(r=>[r.url.split('/').pop(),r.headers['content-type']]).sort(),[[news,'image/webp'],[prod,'image/png'],[teaser,'video/mp4']].sort());
  assert.deepEqual(deletes().map(r=>JSON.parse(r.body)),[{prefixes:[stale]}]);
  assert.deepEqual((await db('public_media_objects').orderBy('name')).map(r=>[r.name,r.source_bucket]),[[kept,'lah-cms'],[news,'lah-cms'],[prod,'lah-cms'],[teaser,'lah-cms-video']].sort((a,b)=>a[0]<b[0]?-1:1));
  assert.deepEqual([...bucket].sort(),[kept,news,prod,teaser].sort());
  requests.length=0;assert.deepEqual(await reconcilePublicMedia(),{added:0,removed:0,skipped:0,enabled:true});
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
  assert.deepEqual(await reconcilePublicMedia(),{added:1,removed:1000,skipped:0,enabled:true});
  assert.deepEqual(lists().map(r=>JSON.parse(r.body)),[{prefix:'',limit:1000,offset:0},{prefix:'',limit:1000,offset:1000}]);
  assert.deepEqual([...bucket],[wanted]);
  assert.deepEqual((await db('public_media_objects')).map(r=>r.name),[wanted]);
  assert.equal(uploads().length,1);
 });
});

test('public media is disabled without the service key or the table, and makes no requests',{skip:process.env.LAH_DB_TEST!=='1'},async()=>{
 await withSchema(async({migrate})=>{
  const {reconcilePublicMedia,syncPublicMedia,publicMediaEnabled}=svc();reset();
  assert.equal(await publicMediaEnabled(),false,'table missing');
  await db.raw(migrate());
  assert.equal(await publicMediaEnabled(),false,'cached for 60 s');
  svc().resetPublicMediaCacheForTests();assert.equal(await publicMediaEnabled(),true);
  const key=process.env.SUPABASE_SERVICE_ROLE_KEY;delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  try{
   assert.deepEqual(await reconcilePublicMedia(),{added:0,removed:0,skipped:0,enabled:false});
   await syncPublicMedia(['/api/media/'+good+'.png']);
   assert.equal(requests.length,0);
  }finally{process.env.SUPABASE_SERVICE_ROLE_KEY=key;}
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
  assert.equal(uploads().length,1);assert.equal(deletes().length,1);assert.deepEqual(JSON.parse(deletes()[0].body),{prefixes:[name]});
  assert.equal(bucket.has(name),false);assert.equal(await db('public_media_objects').where({name}).first(),undefined);
 });
});
