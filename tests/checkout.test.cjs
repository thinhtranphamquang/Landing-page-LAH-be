const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const fs=require('node:fs');
const crypto=require('node:crypto');
process.env.DATABASE_URL=require('../scripts/local-test-db.cjs');
process.env.DB_SSL='false';
const app=require('../dist/index').default;
const db=require('../dist/utils/db.util').default;
let server,base;
before(async()=>{server=http.createServer(app);await new Promise(r=>server.listen(0,'127.0.0.1',r));base=`http://127.0.0.1:${server.address().port}/api`;});
after(async()=>{await new Promise(r=>server.close(r));await db.destroy();});
const post=(path,body)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
test('checkout and legacy MoMo/IPN remain closed, even with client success or amount',async()=>{
  for(const endpoint of ['/checkout','/payments/momo','/payments/momo/ipn']) {
    const r=await post(endpoint,{resultCode:0,total:1,email:'fixture@example.com'});assert.equal(r.status,503);assert.equal((await r.json()).code,'CHECKOUT_NOT_READY');
  }
});
test('cart rejects empty, fractional, negative, duplicate, excessive and client-priced inputs',async()=>{
  for(const items of [[],[{productId:'p',quantity:0}],[{productId:'p',quantity:-1}],[{productId:'p',quantity:1.5}],[{productId:'p',quantity:100}],[{productId:'p',quantity:1,price:1}],[{productId:'p',quantity:1},{productId:'p',quantity:2}],Array.from({length:21},(_,i)=>({productId:'p'+i,quantity:1}))]) assert.equal((await post('/checkout/quote',{items})).status,400);
  assert.equal((await post('/checkout/quote',{items:[{productId:'p',quantity:1}],total:1})).status,400);
});
test('server reprices stale carts, separates digital/physical and never invents free shipping',{skip:process.env.LAH_DB_TEST!=='1'},async()=>{
  const schema='lah_checkout_'+crypto.randomBytes(6).toString('hex');await db.raw('CREATE SCHEMA ??',[schema]);
  await db.client.destroy();db.client.config.pool={min:0,max:1};db.client.initializePool(db.client.config);
  try {
    await db.raw('SET search_path TO ??',[schema]);
    await db.raw(fs.readFileSync('src/database/migrations/create_tables.sql','utf8').replace('CREATE EXTENSION IF NOT EXISTS "uuid-ossp";',''));
    const migration=fs.readFileSync('src/database/migrations/007_store_vnd_delivery.sql','utf8').replaceAll('public.',schema+'.');await db.raw(migration);await db.raw(migration);
    await db('category').insert({category_id:'music',label:'MUSIC'});
    const product={category_id:'music',title:'PDF',type:'PDF',delivery_type:'DIGITAL',price:99000,status:'AVAILABLE',ships_on:'Email',image_url:'/cover.png',availability_note:'Available',description:['PDF'],href:'/store'};
    await db('product').insert([{...product,product_id:'pdf'},{...product,product_id:'book',delivery_type:'PHYSICAL',price:150000},{...product,product_id:'sold-out',status:'SOLD_OUT'}]);
    const quote=async items=>{const r=await post('/checkout/quote',{items});assert.equal(r.status,200);return r.json();};
    const digital=await quote([{productId:'pdf',quantity:2}]);assert.equal(digital.subtotal,198000);assert.equal(digital.total,198000);assert.equal(digital.shippingFee,0);assert.equal(digital.checkoutAvailable,false);assert.equal(digital.currency,'VND');assert.equal(digital.requiresShipping,false);
    await db('product').where({product_id:'pdf'}).update({price:120000});assert.equal((await quote([{productId:'pdf',quantity:1}])).total,120000);
    const mixed=await quote([{productId:'pdf',quantity:1},{productId:'book',quantity:1}]);assert.equal(mixed.subtotal,270000);assert.equal(mixed.total,null);assert.equal(mixed.shippingFee,null);assert.equal(mixed.shippingCountry,'VN');assert.deepEqual(mixed.blockers,['PAYMENT_NOT_READY']);assert.equal(mixed.paymentMethod,'vietqr');
    for(const productId of ['missing','sold-out']) {const r=await post('/checkout/quote',{items:[{productId,quantity:1}]});assert.equal(r.status,409);assert.deepEqual((await r.json()).unavailableIds,[productId]);}
    await assert.rejects(db('product').where({product_id:'pdf'}).update({price:12.5}),{code:'23514'});
    await assert.rejects(db('product').where({product_id:'pdf'}).update({delivery_type:'UNKNOWN'}),{code:'23514'});
  }finally{await db.raw('SET search_path TO public');await db.raw('DROP SCHEMA ?? CASCADE',[schema]);}
});
