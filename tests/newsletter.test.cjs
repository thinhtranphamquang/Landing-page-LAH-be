const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
process.env.DATABASE_URL = 'postgresql://lah_test:lah_test_local@127.0.0.1:55432/lah_test';
process.env.DB_SSL = 'false';
process.env.SUPABASE_PUBLISHABLE_KEY = 'newsletter-test-key';
process.env.NEWSLETTER_EMAIL_ENABLED = 'true';
process.env.RESEND_API_KEY = 're_test_only';
process.env.RESEND_FROM = 'LAH <newsletter@example.com>';
process.env.NEWSLETTER_PUBLIC_URL = 'http://localhost:5173';
process.env.NEWSLETTER_TOKEN_SECRET = 'a'.repeat(43);
const app = require('../dist/index').default;
const db = require('../dist/utils/db.util').default;
let server, upstream, base;
before(async () => {
  upstream = http.createServer((req, res) => { res.setHeader('Content-Type','application/json'); res.end(JSON.stringify({ id:'user',app_metadata:{role:req.headers.authorization === 'Bearer admin' ? 'admin':'member'} })); });
  await new Promise(r=>upstream.listen(0,'127.0.0.1',r));
  process.env.SUPABASE_URL = `http://127.0.0.1:${upstream.address().port}`;
  server = http.createServer(app); await new Promise(r=>server.listen(0,'127.0.0.1',r));
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(async()=>{await new Promise(r=>server.close(r));await new Promise(r=>upstream.close(r));await db.destroy();});
async function request(method, endpoint, body, token) {
  return fetch(base+endpoint,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})});
}
test('newsletter privacy, validation and disabled administrative mutations',async()=>{
  assert.equal((await request('GET','/newsletter')).status,404);
  assert.equal((await request('GET','/admin/newsletter')).status,401);
  assert.equal((await request('GET','/admin/newsletter',undefined,'member')).status,403);
  for(const method of ['POST','PUT','PATCH','DELETE']) assert.equal((await request(method,'/admin/newsletter',{},'admin')).status,404);
  for(const payload of [{},{email:'wrong',firstName:'A',lastName:'B',country:'VN'},{email:'fan@example.com',firstName:' ',lastName:'B',country:'VN'},{email:'fan@example.com',firstName:'A',lastName:'B',country:'VN',status:'Active'}]) {
    assert.equal((await request('POST','/newsletter',payload)).status,400);
  }
});
test('real subscriber persistence, deduplication, frontend/Admin contract and private RLS',{skip:process.env.LAH_DB_TEST!=='1'},async()=>{
  const schema='lah_newsletter_'+crypto.randomBytes(6).toString('hex');
  await db.raw('CREATE SCHEMA ??',[schema]);
  await db.client.destroy();db.client.config.pool={min:0,max:1};db.client.initializePool(db.client.config);
  try {
    await db.raw('SET search_path TO ??',[schema]);
    const sql=fs.readFileSync('src/database/migrations/006_newsletter.sql','utf8').replaceAll('public.',schema+'.').replaceAll("schemaname='public'",`schemaname='${schema}'`);
    await db.raw(sql);await db.raw(sql);
    const emailSql=fs.readFileSync('src/database/migrations/20261106101724_newsletter_email.sql','utf8').replaceAll('public.',schema+'.').replaceAll("schemaname='public'",`schemaname='${schema}'`).replaceAll("table_schema='public'",`table_schema='${schema}'`);
    await db.raw(emailSql);await db.raw(emailSql);
    const adapter=token=>({get:async endpoint=>{const r=await request('GET',endpoint,undefined,token);return {data:await r.json()};},post:async(endpoint,body)=>{const r=await request('POST',endpoint,body);const data=await r.json();if(!r.ok)throw {response:{status:r.status,data}};return {data};}});
    const {createNewsletterApi}=await import(pathToFileURL(path.resolve('../Landing-page-LAH-fe/src/services/newsletterApiCore.js')).href);
    const {createAdminApi}=await import(pathToFileURL(path.resolve('../Landing-page-LAH-admin/src/services/adminApiCore.js')).href);
    const fields={email:' FAN@example.com ',firstName:' First ',lastName:'Last',country:'Vietnam'};
    const result=await createNewsletterApi(adapter())(fields);assert.equal(result.ok,true);assert.match(result.message,/If your address needs confirmation/);
    const before=await db('newsletter_subscriber').first();assert.equal(before.email,'fan@example.com');assert.equal(before.first_name,'First');assert.equal(before.status,'Pending');
    const repeat=await request('POST','/newsletter',{...fields,firstName:'Overwrite'});assert.equal(repeat.status,202);
    assert.equal(Number((await db('newsletter_subscriber').count('* as count').first()).count),1);
    assert.equal((await db('newsletter_subscriber').first()).first_name,'First');
    const emailPayload=(await db('newsletter_email').first()).payload;
    const confirmToken=new URL(emailPayload.text.match(/http[^\s]+\/newsletter\/confirm[^\s]+/)[0]).hash.slice(7);
    const unsubscribeToken=new URL(emailPayload.text.match(/http[^\s]+\/newsletter\/unsubscribe[^\s]+/)[0]).hash.slice(7);
    assert.equal((await request('GET','/newsletter/confirm')).status,404);
    assert.equal((await db('newsletter_subscriber').first()).status,'Pending');
    assert.equal((await request('POST','/newsletter/confirm',{token:'bad'})).status,400);
    assert.equal((await request('POST','/newsletter/confirm',{token:confirmToken,extra:true})).status,400);
    assert.equal((await request('POST','/newsletter/confirm',{token:confirmToken})).status,200);
    assert.equal((await db('newsletter_subscriber').first()).status,'Active');
    assert.equal((await request('POST','/newsletter/unsubscribe',{token:unsubscribeToken})).status,200);
    assert.equal((await request('POST','/newsletter/unsubscribe',{token:unsubscribeToken})).status,200);
    assert.equal((await request('POST','/newsletter/confirm',{token:confirmToken})).status,400);
    assert.equal((await request('POST','/newsletter',fields)).status,202);
    assert.equal((await db('newsletter_subscriber').first()).status,'Unsubscribed');
    const list=await createAdminApi(adapter('admin')).fetchAdminItems('newsletter',[{id:'fake'}]);assert.equal(list.source,'api');assert.equal(list.items[0].firstName,'First');assert.equal(list.items[0].status,'Unsubscribed');
    await db.transaction(async trx=>{
      for(const role of ['anon','authenticated']) {
        if(!(await trx.raw('SELECT 1 FROM pg_roles WHERE rolname=?',[role])).rows.length)await trx.raw(`CREATE ROLE ${role} NOLOGIN`);
        await trx.raw(`GRANT USAGE ON SCHEMA ${schema} TO ${role}`);
      }
      await trx.raw(sql);
      await trx.raw(emailSql);
      for(const role of ['anon','authenticated']) {
        const grants=(await trx.raw("SELECT has_table_privilege(?,?,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') allowed,has_any_column_privilege(?,?,'SELECT,INSERT,UPDATE') columns",[role,schema+'.newsletter_subscriber',role,schema+'.newsletter_subscriber'])).rows[0];
        assert.equal(grants.allowed,false);assert.equal(grants.columns,false);
        const queueGrants=(await trx.raw("SELECT has_table_privilege(?,?,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') allowed,has_any_column_privilege(?,?,'SELECT,INSERT,UPDATE') columns",[role,schema+'.newsletter_email',role,schema+'.newsletter_email'])).rows[0];
        assert.equal(queueGrants.allowed,false);assert.equal(queueGrants.columns,false);
        await trx.raw(`SET LOCAL ROLE ${role}`);await trx.raw('SAVEPOINT denied');
        await assert.rejects(trx('newsletter_subscriber').select('*'),{code:'42501'});
        await trx.raw('ROLLBACK TO SAVEPOINT denied');await trx.raw('RESET ROLE');
        await trx.raw(`SET LOCAL ROLE ${role}`);await trx.raw('SAVEPOINT denied_queue');
        await assert.rejects(trx('newsletter_email').select('*'),{code:'42501'});
        await trx.raw('ROLLBACK TO SAVEPOINT denied_queue');await trx.raw('RESET ROLE');
      }
    });
  } finally {await db.raw('SET search_path TO public');await db.raw('DROP SCHEMA ?? CASCADE',[schema]);}
});
test('signup rate limit rejects repeated traffic without trusting forwarded IP',async()=>{
  let limited=false;
  for(let i=0;i<16;i++) {const r=await fetch(base+'/newsletter',{method:'POST',headers:{'Content-Type':'application/json','X-Forwarded-For':`192.0.2.${i}`},body:'{}'});if(r.status===429){limited=true;assert.ok(Number(r.headers.get('retry-after'))>0);}}
  assert.equal(limited,true);
});
