const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const crypto = require('node:crypto');
const integration = process.env.LAH_DB_TEST === '1';
// Tests NEVER consume DATABASE_URL from a developer's .env.
process.env.DATABASE_URL = require('../scripts/local-test-db.cjs');
process.env.DB_SSL = 'false';
process.env.CORS_ORIGIN = 'http://localhost:5174,http://127.0.0.1:5174';
process.env.SUPABASE_PUBLISHABLE_KEY = 'test-key';
const app = require('../dist/index').default;
const db = require('../dist/utils/db.util').default;
let server, authServer, base, authBase;
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const close = server => new Promise(resolve => server.close(resolve));
before(async () => {
  authServer = http.createServer((req,res) => {
    assert.equal(req.url, '/auth/v1/user');
    assert.equal(req.headers.apikey, 'test-key');
    const token = req.headers.authorization;
    res.setHeader('Content-Type','application/json');
    if (token === 'Bearer invalid' || token === 'Bearer expired') {res.statusCode=401;res.end('{}');return;}
    if (token === 'Bearer unavailable') {res.statusCode=500;res.end('{}');return;}
    res.end(JSON.stringify({id:'test-user',app_metadata:{role:token === 'Bearer admin' ? 'admin' : 'member'},user_metadata:{role:'admin'}}));
  });
  await listen(authServer);
  authBase = `http://127.0.0.1:${authServer.address().port}`;
  process.env.SUPABASE_URL = authBase;
  server = http.createServer(app); await listen(server);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { await close(server); await close(authServer); await db.destroy(); });
async function request(method,path,token,body={}) {
 return fetch(base+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:token}:{})},...(method==='GET'?{}:{body:JSON.stringify(body)})});
}
test('public health is available',async()=>assert.equal((await request('GET','/health')).status,200));
test('Admin preflight permits Authorization from the configured loopback origin',async()=>{
 const response=await fetch(base+'/api/auth/me',{method:'OPTIONS',headers:{
  Origin:'http://127.0.0.1:5174','Access-Control-Request-Method':'GET','Access-Control-Request-Headers':'authorization',
 }});
 assert.equal(response.status,204);
 assert.equal(response.headers.get('access-control-allow-origin'),'http://127.0.0.1:5174');
 assert.match(response.headers.get('access-control-allow-headers'),/Authorization/i);
});
test('auth/me exposes only server-verified admin identity',async()=>{
 for(const [token,status] of [[null,401],['Bearer member',403],['Bearer expired',401],['Bearer unavailable',503]]) {
  assert.equal((await request('GET','/api/auth/me',token)).status,status);
 }
 const response=await request('GET','/api/auth/me','Bearer admin');
 assert.equal(response.status,200);
 assert.deepEqual(await response.json(),{user:{id:'test-user',role:'admin'}});
});
for (const method of ['POST','PUT','PATCH','DELETE']) {
 const path='/api/products'+(method==='POST'?'':'/baseline-probe');
 for(const [token,status] of [[null,401],['Basic x',401],['Bearer local-demo-admin',403],['Bearer invalid',401],['Bearer expired',401],['Bearer member',403],['Bearer unavailable',503]]) {
  test(`${method}: ${token ?? 'anonymous'} -> ${status}`,async()=>assert.equal((await request(method,path,token)).status,status));
 }
}
test('missing auth config denies writes',async()=>{
 delete process.env.SUPABASE_URL;
 try {assert.equal((await request('POST','/api/products','Bearer admin')).status,503);}
 finally{process.env.SUPABASE_URL=authBase;}
});
test('admin reaches payload validation',async()=>assert.equal((await request('POST','/api/products','Bearer admin')).status,400));
test('category write aliases do not exist',async()=>{
 for(const method of ['POST','PUT','PATCH','DELETE']) assert.equal((await request(method,'/api/categories','Bearer admin')).status,404);
});
test('PostgreSQL schema and product CRUD', {skip:!integration}, async()=>{
 // Fixed local test endpoint above. Fresh schema is removed in finally, never public.
 const schema='lah_test_'+crypto.randomBytes(8).toString('hex');
 await db.raw('CREATE SCHEMA ??',[schema]);
 // Pin pool to one session so search_path stays isolated across API requests.
 await db.client.destroy();
 db.client.config.pool={min:0,max:1}; db.client.initializePool(db.client.config);
 try {
  await db.raw('SET search_path TO ??',[schema]);
  const sql=fs.readFileSync('src/database/migrations/create_tables.sql','utf8').replace('CREATE EXTENSION IF NOT EXISTS "uuid-ossp";','');
  await db.raw(sql);
  await db.raw('CREATE TABLE store_order (LIKE public.store_order)');
  await db.raw('CREATE TABLE store_order_item (LIKE public.store_order_item)');
  await db.raw(fs.readFileSync("src/database/migrations/007_store_vnd_delivery.sql","utf8").replaceAll("public.",schema+"."));
  for (const endpoint of ['/api/categories','/api/products']) {
    const empty=await request('GET',endpoint);assert.equal(empty.status,200);assert.deepEqual(await empty.json(),[]);
  }
  assert.equal((await request('GET','/api/products?status=invalid')).status,400);
  assert.equal((await request('GET','/api/products?category[]=music')).status,400);
  await db('category').insert({category_id:'music',label:'MUSIC'});
  assert.equal((await request('GET','/ready')).status,200);
  const categories=await request('GET','/api/categories');assert.equal(categories.status,200);assert.equal((await categories.json())[0].category_id,'music');
  const product={product_id:'baseline-probe',category_id:'music',title:'Baseline',type:'DIGITAL',delivery_type:'DIGITAL',price:10000,status:'AVAILABLE',ships_on:'Test only',image_url:'/test.png',availability_note:'Test only',description:['Original description'],href:'/store/product/baseline-probe'};
  assert.equal((await request('POST','/api/products','Bearer admin',product)).status,201);
  for(const method of ['PUT','PATCH','DELETE']) assert.equal((await request(method,'/api/products/baseline-probe',null,product)).status,401);
  assert.equal((await db('product').first()).title,'Baseline');
  assert.equal((await request('PUT','/api/products/baseline-probe','Bearer admin',{...product,title:'Replaced'})).status,200);
  assert.equal((await request('PATCH','/api/products/baseline-probe','Bearer admin',{title:'Patched'})).status,200);
  const result=await (await request('GET','/api/products/baseline-probe')).json();assert.equal(result.title,'Patched');assert.deepEqual(result.description,product.description);
  assert.equal((await request('DELETE','/api/products/baseline-probe','Bearer admin')).status,200);
  assert.equal((await request('GET','/api/products/baseline-probe')).status,404);
  // Use the exact Admin + Public service modules against real HTTP and PostgreSQL.
  const {pathToFileURL}=require('node:url');const path=require('node:path');
  const {createAdminApi}=await import(pathToFileURL(path.resolve('../Landing-page-LAH-admin/src/services/adminApiCore.js')).href);
  const {createStoreApi}=await import(pathToFileURL(path.resolve('../Landing-page-LAH-fe/src/services/storeApiCore.js')).href);
  const adapter=(token)=>Object.fromEntries(['get','post','put','delete'].map(method=>[method,async(endpoint,body)=>{
    if(method==='get' && body?.params){const params=new URLSearchParams(Object.entries(body.params).filter(([,v])=>v!==undefined));endpoint+='?'+params;}
    const response=await request(method.toUpperCase(),'/api'+endpoint,token,body);
    const data=await response.json();if(!response.ok)throw {response:{status:response.status,data}};return {data};
  }]));
  const admin=createAdminApi(adapter('Bearer admin'));
  const publicStore=createStoreApi(adapter(null));
  const draft={title:'Integrated release',category:'MUSIC',type:'DIGITAL',deliveryType:'DIGITAL',price:'12500',status:'Pre-order',shipsOn:'Tomorrow',imageUrl:'/images/test.png',availabilityNote:'Special release',description:'Paragraph one\nParagraph two',href:''};
  const created=await admin.createAdminItem('store',draft);assert.equal(created.source,'api');
  const id=created.item.id;
  assert.equal((await db('product').where('product_id',id).first()).title,draft.title);
  assert.equal((await publicStore.getProducts({category:'music'})).items[0].id,id);
  assert.equal((await publicStore.getProducts({category:'merch'})).items.length,0);
  const loaded=(await admin.fetchAdminItems('store',[{id:'sample'}])).items[0];
  const updated=await admin.updateAdminItem('store',id,{...loaded,title:'Edited release',price:'0',status:'Sold out'});
  assert.equal(updated.source,'api');
  const detail=await publicStore.getProductById(id);
  assert.equal(detail.product.deliveryType,'DIGITAL');assert.equal(detail.product.currency,'VND');assert.equal(detail.product.title,'Edited release');assert.equal(detail.product.price,0);assert.equal(detail.product.status,'SOLD OUT');
  assert.equal(detail.product.shipsOn,draft.shipsOn);assert.equal(detail.product.availabilityNote,draft.availabilityNote);
  assert.deepEqual(detail.product.description,['Paragraph one','Paragraph two']);assert.equal(detail.product.href,'/store/product/'+id);
  assert.equal((await admin.createAdminItem('store',{...draft,id})).source,'error');
  assert.equal((await request('PATCH','/api/products/'+id,'Bearer admin',{})).status,400);
  assert.equal((await request('PUT','/api/products/'+id,'Bearer admin',{...product,product_id:'different'})).status,400);
  for(const price of [-1,12.5,100000000]) assert.equal((await request('PATCH','/api/products/'+id,'Bearer admin',{price})).status,400);
  assert.equal((await admin.updateAdminItem('store',id,{...loaded,category:'MERCH'})).source,'error');
  assert.equal((await admin.deleteAdminItem('store',id)).source,'api');
  assert.deepEqual((await admin.fetchAdminItems('store',[{id:'sample'}])).items,[]);
  assert.deepEqual((await publicStore.getProducts()).items,[]);
  assert.equal((await publicStore.getProductById(id)).source,'not-found');
  assert.equal((await admin.deleteAdminItem('store',id)).source,'error');

 } finally {await db.raw('SET search_path TO public'); await db.raw('DROP SCHEMA ?? CASCADE',[schema]);}
});
