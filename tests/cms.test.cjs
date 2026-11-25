const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
process.env.DATABASE_URL = require('../scripts/local-test-db.cjs');
process.env.DB_SSL = 'false';
process.env.SUPABASE_PUBLISHABLE_KEY = 'cms-test-key';
const app = require('../dist/index').default;
const db = require('../dist/utils/db.util').default;
let server, upstream, base, imageReads = 0;
const objects = new Map();
const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==','base64');
before(async () => {
  upstream = http.createServer((req, res) => {
    if (req.url === '/auth/v1/user') {
      res.setHeader('Content-Type','application/json');
      if (req.headers.authorization === 'Bearer expired') { res.writeHead(401); res.end('{}'); return; }
      res.end(JSON.stringify({ id:'cms-user', app_metadata:{role:req.headers.authorization === 'Bearer admin' ? 'admin':'member'}, user_metadata:{role:'admin'} })); return;
    }
    const name = req.url.split('/').pop();
    if (req.method === 'POST') {
      const chunks=[]; req.on('data',c=>chunks.push(c)); req.on('end',()=>{objects.set(name,Buffer.concat(chunks));res.end('{}');}); return;
    }
    if (!objects.has(name)) { res.writeHead(404);res.end();return; }
    imageReads++; res.setHeader('Content-Type','image/png');res.end(objects.get(name));
  });
  await new Promise(r=>upstream.listen(0,'127.0.0.1',r));
  process.env.SUPABASE_URL = `http://127.0.0.1:${upstream.address().port}`;
  server = http.createServer(app); await new Promise(r=>server.listen(0,'127.0.0.1',r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async()=>{await new Promise(r=>server.close(r));await new Promise(r=>upstream.close(r));await db.destroy();});
async function request(method, endpoint, token, body) {
  return fetch(base+'/api'+endpoint,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})});
}
test('CMS admin reads and every write require verified admin; public routes cannot write',async()=>{
  for (const endpoint of ['news','music','videos']) {
    for (const [method,suffix] of [['GET',''],['GET','/missing'],['POST',''],['PUT','/missing'],['PATCH','/missing'],['DELETE','/missing']]) {
      for (const [token,status] of [[null,401],['member',403],['expired',401]]) assert.equal((await request(method,`/admin/${endpoint}${suffix}`,token)).status,status);
      if(method!=='GET') assert.equal((await request(method,`/${endpoint}${suffix}`,'admin')).status,404);
    }
    assert.equal((await request('GET',`/${endpoint}?status=Draft`)).status,400);
  }
});
test('image upload rejects anonymous, fake MIME, SVG and oversized bodies',async()=>{
  assert.equal((await request('POST','/admin/media')).status,401);
  assert.equal((await request('POST','/admin/media','member')).status,403);
  for(const [data,type,status] of [[Buffer.from('<svg/>'),'image/png',400],[image,'image/jpeg',400],[Buffer.alloc(5*1024*1024+1),'image/png',413]]) {
    assert.equal((await fetch(base+'/api/admin/media',{method:'POST',headers:{Authorization:'Bearer admin','Content-Type':type},body:data})).status,status);
  }
});
test('CMS Admin -> PostgreSQL -> Public, publication, media privacy and RLS', {skip:process.env.LAH_DB_TEST!=='1'},async()=>{
  const schema='lah_cms_test_'+crypto.randomBytes(6).toString('hex');
  await db.raw('CREATE SCHEMA ??',[schema]);
  await db.client.destroy();db.client.config.pool={min:0,max:1};db.client.initializePool(db.client.config);
  try {
    await db.raw('SET search_path TO ??',[schema]);
    const migration=fs.readFileSync('src/database/migrations/004_cms_content.sql','utf8').replaceAll('public.',schema+'.').replaceAll("schemaname='public'",`schemaname='${schema}'`);
    await db.raw(migration);await db.raw(migration);
    await db.raw(`CREATE TABLE ${schema}.product(product_id text PRIMARY KEY, image_url text NOT NULL)`);
    const {createAdminApi}=await import(pathToFileURL(path.resolve('../Landing-page-LAH-admin/src/services/adminApiCore.js')).href);
    const {createContentApi}=await import(pathToFileURL(path.resolve('../Landing-page-LAH-fe/src/services/contentApiCore.js')).href);
    const adapter=token=>({defaults:{baseURL:base+'/api'},...Object.fromEntries(['get','post','put','delete'].map(method=>[method,async(endpoint,body)=>{
      const response=await request(method.toUpperCase(),endpoint,token,method==='get'?undefined:body);
      const data=await response.json();if(!response.ok)throw {response:{status:response.status,data}};return {data};
    }]))});
    const admin=createAdminApi(adapter('admin')), pub=createContentApi(adapter());
    const fixtures={news:{source:'Official',url:'https://example.com/article',summary:'First paragraph\nSecond paragraph'},music:{releaseType:'ALBUM',platform:'Spotify',imageUrl:'https://example.com/cover.png',streamUrl:'https://open.spotify.com/track/123',youtubeUrl:'https://youtu.be/dQw4w9WgXcQ',shopUrl:'/store'},video:{label:'NEW VIDEO',videoUrl:'https://youtu.be/dQw4w9WgXcQ',imageUrl:'https://example.com/cover.png',teaserUrl:''}};
    for(const kind of ['news','music','video']) {
      const endpoint=kind==='video'?'videos':kind;
      const draft={title:'QA '+kind,date:'2026.11.06',status:'Draft',...fixtures[kind]};
      const created=await admin.createAdminItem(kind,draft);assert.equal(created.source,'api');
      const id=created.item.id;
      assert.equal((await db('cms_content').where({kind,id}).first()).status,'Draft');
      assert.deepEqual(await (await request('GET','/'+endpoint)).json(),[]);
      assert.equal((await request('GET',`/${endpoint}/${id}`)).status,404);
      const loaded=(await admin.fetchAdminItems(kind,[])).items[0];assert.equal(loaded.title,draft.title);
      const published=await admin.updateAdminItem(kind,id,{...loaded,title:'Published '+kind,status:'Published'});assert.equal(published.source,'api');
      const list=await (await request('GET','/'+endpoint)).json();assert.equal(list[0].title,'Published '+kind);
      for(const [key,value] of Object.entries(fixtures[kind]))assert.equal(list[0][key],value);
      assert.equal((await request('PATCH',`/admin/${endpoint}/${id}`,'admin',{id:'changed'})).status,400);
      assert.equal((await request('PATCH',`/admin/${endpoint}/${id}`,'admin',{})).status,400);
      assert.equal((await request('PATCH',`/admin/${endpoint}/${id}`,'admin',{status:'Scheduled'})).status,400);
      assert.equal((await request('PATCH',`/admin/${endpoint}/${id}`,'admin',{url:'javascript:alert(1)'})).status,400);
    }
    const feed=await pub.getNewsCarousel();assert.equal(feed.source,'api');assert.equal(feed.items.length,3);assert.deepEqual(new Set(feed.items.map(i=>i.type)),new Set(['NEWS','MUSIC','VIDEO']));
    const music=(await admin.fetchAdminItems('music',[])).items[0];
    const video=(await admin.fetchAdminItems('video',[])).items[0];
    assert.equal(feed.items.find(i=>i.type==='MUSIC').viewMoreUrl,fixtures.music.youtubeUrl);
    assert.equal(feed.items.find(i=>i.type==='MUSIC').streamUrl,fixtures.music.streamUrl);
    for(const youtubeUrl of ['https://example.com/watch?v=dQw4w9WgXcQ','https://youtube.com/','ftp://youtube.com/watch?v=dQw4w9WgXcQ']) assert.equal((await request('PATCH',`/admin/music/${music.id}`,'admin',{youtubeUrl})).status,400);
    assert.equal((await request('PATCH',`/admin/videos/${video.id}`,'admin',{teaserUrl:'https://youtu.be/dQw4w9WgXcQ'})).status,400);
    assert.equal((await request('PATCH',`/admin/videos/${video.id}`,'admin',{teaserUrl:'https://example.com/clip.webm?signature=fixture'})).status,200);
    assert.equal((await pub.getFeaturedVideo()).video.teaserUrl,'https://example.com/clip.webm?signature=fixture');
    assert.equal((await admin.updateAdminItem('music',music.id,{...music,title:'Edited music'})).source,'api');
    assert.equal((await pub.getMusic()).items[0].youtubeUrl,fixtures.music.youtubeUrl);
    assert.equal((await admin.updateAdminItem('music',music.id,{...music,youtubeUrl:''})).source,'api');
    assert.equal((await pub.getNewsCarousel()).items.find(i=>i.type==='MUSIC').viewMoreUrl,'');
    const upload=await fetch(base+'/api/admin/media',{method:'POST',headers:{Authorization:'Bearer admin','Content-Type':'image/png'},body:image});assert.equal(upload.status,201);
    const {imageUrl}=await upload.json();
    assert.equal((await fetch(base+imageUrl)).status,404);
    assert.equal((await fetch(base+imageUrl.replace('/api/media/','/api/admin/media/'),{headers:{Authorization:'Bearer admin'}})).status,200);
    const news=(await admin.fetchAdminItems('news',[])).items[0];
    assert.equal((await admin.updateAdminItem('news',news.id,{...news,imageUrl})).source,'api');
    const publicImage=await fetch(base+imageUrl);assert.equal(publicImage.status,200);assert.equal(publicImage.headers.get('cache-control'),'private, no-cache, must-revalidate');
    const reads = imageReads;
    const again = await fetch(base+imageUrl); assert.equal(again.status,200); assert.equal(imageReads,reads);
    const etag = again.headers.get('etag'); assert.ok(etag);
    assert.equal((await fetch(base+imageUrl,{headers:{'If-None-Match':etag,'Cache-Control':'max-age=0'}})).status,304);
    // Neither cached bytes nor conditional headers may bypass a failed DB check.
    await db.schema.renameTable('cms_content','cms_content_offline');
    try {
      const unavailable = await fetch(base+imageUrl,{headers:{'If-None-Match':etag,'Cache-Control':'max-age=0'}});
      assert.equal(unavailable.status,503);
      assert.equal(unavailable.headers.get('cache-control'),'no-store');
    } finally { await db.schema.renameTable('cms_content_offline','cms_content'); }
    assert.equal((await pub.getNews()).items[0].imageUrl,base+imageUrl);
    assert.equal((await admin.updateAdminItem('news',news.id,{...news,imageUrl,status:'Draft'})).source,'api');
    assert.equal((await fetch(base+imageUrl)).status,404);
    assert.equal((await fetch(base+imageUrl,{headers:{'If-None-Match':etag,'Cache-Control':'max-age=0'}})).status,404);
    // Store products have no draft state: an image referenced by any product is public.
    await db('product').insert({product_id:'qa-product-image',image_url:imageUrl});
    assert.equal((await fetch(base+imageUrl)).status,200);
    await db('product').where({product_id:'qa-product-image'}).delete();
    assert.equal((await fetch(base+imageUrl)).status,404);
    // Malformed upstream bytes are a bad gateway, never a retained image.
    objects.set(imageUrl.split('/').pop(),Buffer.from('<html>not an image</html>'));
    assert.equal((await fetch(base+imageUrl.replace('/api/media/','/api/admin/media/'),{headers:{Authorization:'Bearer admin'}})).status,502);
    // Effective Data API role checks, with transactions/savepoints around denied writes.
    await db.transaction(async trx=>{
      for(const role of ['anon','authenticated']) {
        if(!(await trx.raw('SELECT 1 FROM pg_roles WHERE rolname=?',[role])).rows.length)await trx.raw(`CREATE ROLE ${role} NOLOGIN`);
        await trx.raw(`GRANT USAGE ON SCHEMA ${schema} TO ${role}`);
      }
      await trx.raw(migration);
      for(const role of ['anon','authenticated']) {
        await trx.raw(`SET LOCAL ROLE ${role}`);
        const rows=await trx('cms_content');assert.equal(rows.length,2);assert.ok(rows.every(r=>r.status==='Published'));
        for(const sql of [`UPDATE ${schema}.cms_content SET status='Published'`,`DELETE FROM ${schema}.cms_content`,`INSERT INTO ${schema}.cms_content(kind,id,status,data) VALUES ('news','bad','Draft','{}')`]) {
          await trx.raw('SAVEPOINT denied');await assert.rejects(trx.raw(sql),{code:'42501'});await trx.raw('ROLLBACK TO SAVEPOINT denied');
        }
        await trx.raw('RESET ROLE');
      }
    });
    // Exercise Storage policies on local fixture tables, never Supabase metadata.
    await db.transaction(async trx=>{
      await trx.raw(`CREATE TABLE ${schema}.buckets(id text, public boolean); CREATE TABLE ${schema}.objects(bucket_id text, name text); ALTER TABLE ${schema}.objects ENABLE ROW LEVEL SECURITY`);
      await trx.raw(`INSERT INTO ${schema}.buckets VALUES ('lah-cms',false)`);
      await trx.raw(`CREATE FUNCTION ${schema}.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$`);
      await trx.raw(`GRANT SELECT,INSERT,UPDATE,DELETE ON ${schema}.objects TO anon,authenticated; GRANT USAGE ON SCHEMA ${schema} TO anon,authenticated`);
      const storageSql=fs.readFileSync('src/database/migrations/005_cms_storage_policies.sql','utf8').replaceAll('storage.',schema+'.').replaceAll('public.cms_content',schema+'.cms_content').replaceAll('auth.jwt()',schema+'.jwt()');
      await trx.raw(storageSql);await trx.raw(storageSql);
      await trx.raw(`GRANT SELECT ON ${schema}.product TO anon,authenticated`);
      const productSql=fs.readFileSync('src/database/migrations/20261125150000_store_product_images.sql','utf8').replaceAll('storage.',schema+'.').replaceAll('public.cms_content',schema+'.cms_content').replaceAll('public.product',schema+'.product').replaceAll('auth.jwt()',schema+'.jwt()');
      await trx.raw(productSql);await trx.raw(productSql);
      const names=['11111111-1111-4111-8111-111111111111.png','22222222-2222-4222-8222-222222222222.png','44444444-4444-4444-8444-444444444444.png'];
      await trx.raw(`INSERT INTO ${schema}.objects VALUES ('lah-cms',?),('lah-cms',?),('lah-cms',?)`,names);
      await trx('product').insert({product_id:'qa-policy-product',image_url:'/api/media/'+names[2]});
      await trx('cms_content').where({kind:'news',id:news.id}).update({status:'Draft',data:JSON.stringify({title:'Draft image',imageUrl:'/api/media/'+names[0]})});
      await trx('cms_content').where({kind:'music'}).update({data:JSON.stringify({title:'Public image',imageUrl:'/api/media/'+names[1]})});
      for(const role of ['anon','authenticated']) {
        await trx.raw(`SET LOCAL ROLE ${role}`);
        await trx.raw("SELECT set_config('request.jwt.claims',?,true)",[JSON.stringify({user_metadata:{role:'admin'}})]);
        assert.deepEqual((await trx('objects')).map(row=>row.name).sort(),[names[1],names[2]]);
        await trx.raw('SAVEPOINT blocked_upload');
        await assert.rejects(trx('objects').insert({bucket_id:'lah-cms',name:'33333333-3333-4333-8333-333333333333.png'}),{code:'42501'});
        await trx.raw('ROLLBACK TO SAVEPOINT blocked_upload');await trx.raw('RESET ROLE');
      }
      await trx.raw('SET LOCAL ROLE authenticated');
      await trx.raw("SELECT set_config('request.jwt.claims',?,true)",[JSON.stringify({app_metadata:{role:'admin'}})]);
      assert.equal((await trx('objects')).length,3);
      await trx('objects').insert({bucket_id:'lah-cms',name:'33333333-3333-4333-8333-333333333333.png'});
      assert.equal(await trx('objects').delete(),0);
      await trx.raw('RESET ROLE');
    });
    for(const kind of ['news','music','video'])for(const item of (await admin.fetchAdminItems(kind,[])).items)assert.equal((await admin.deleteAdminItem(kind,item.id)).source,'api');
    assert.deepEqual((await pub.getNewsCarousel()).items,[]);
  } finally {await db.raw('SET search_path TO public');await db.raw('DROP SCHEMA ?? CASCADE',[schema]);}
});
