const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
process.env.DATABASE_URL = 'postgresql://lah_test:lah_test_local@127.0.0.1:55432/lah_test';
process.env.DB_SSL = 'false';
process.env.NEWSLETTER_EMAIL_ENABLED = 'true';
process.env.RESEND_API_KEY = 're_newsletter_test_only';
process.env.RESEND_FROM = 'LAH <newsletter@example.com>';
process.env.NEWSLETTER_PUBLIC_URL = 'http://localhost:5173';
process.env.NEWSLETTER_TOKEN_SECRET = 'b'.repeat(43);
const email = require('../dist/services/newsletterEmail.service');
const service = require('../dist/services/newsletter.service');
const { dispatchNewsletterEmail } = require('../dist/services/newsletterWorker.service');
const { consumeNewsletterEmail, NewsletterRetry } = require('../dist/services/newsletterQueue.service');
const db = require('../dist/utils/db.util').default;
after(() => db.destroy());
const fields = { email:'fan@example.com',firstName:'Fan',lastName:'LAH',country:'Vietnam' };
function tokens(payload) {
  return {
    confirm: new URL(payload.text.match(/http[^\s]+\/newsletter\/confirm[^\s]+/)[0]).hash.slice(7),
    unsubscribe: new URL(payload.text.match(/http[^\s]+\/newsletter\/unsubscribe[^\s]+/)[0]).hash.slice(7),
  };
}

test('signed links are purpose-bound, expiring and tamper-resistant; unsafe origins fail closed', () => {
  const id=randomUUID();
  const signed=email.signNewsletterToken({id,purpose:'confirm',nonce:randomUUID(),expires:Date.now()+60_000});
  assert.equal(email.readNewsletterToken(signed,'confirm').id,id);
  assert.equal(email.readNewsletterToken(signed,'unsubscribe'),null);
  assert.equal(email.readNewsletterToken(signed.slice(0,-5)+'xxxxx','confirm'),null);
  assert.equal(email.readNewsletterToken(email.signNewsletterToken({id,purpose:'confirm',nonce:randomUUID(),expires:Date.now()-1}),'confirm'),null);
  for(const input of [null,{},'bad','x'.repeat(1000)]) assert.equal(email.readNewsletterToken(input,'confirm'),null);
  const original=process.env.NEWSLETTER_PUBLIC_URL;
  try {
    for(const url of ['http://example.com','https://user:pass@example.com','https://example.com/?redirect=evil','javascript:alert(1)']) {
      process.env.NEWSLETTER_PUBLIC_URL=url;assert.throws(()=>email.newsletterConfig());
    }
    process.env.NEWSLETTER_PUBLIC_URL=original;process.env.NODE_ENV='production';assert.throws(()=>email.newsletterConfig());
  } finally {process.env.NEWSLETTER_PUBLIC_URL=original;delete process.env.NODE_ENV;}
});

test('Resend adapter uses an immutable idempotency key, handles errors without leaking provider details', async () => {
  const payload=email.confirmationEmail(randomUUID(),fields.email,randomUUID(),Date.now()+86_400_000);
  const id=randomUUID();let seen;
  const providerId=await email.sendResendEmail(payload,id,async(url,options)=>{
    seen={url,options};return new Response(JSON.stringify({id:'provider-fixture'}),{status:200});
  });
  assert.equal(providerId,'provider-fixture');assert.equal(seen.url,'https://api.resend.com/emails');
  assert.equal(seen.options.headers['Idempotency-Key'],'newsletter-confirm/'+id);
  assert.deepEqual(JSON.parse(seen.options.body),payload);assert.equal(seen.options.redirect,'error');
  for(const [status,retryable] of [[401,false],[422,false],[429,true],[500,true],[409,true]]) {
    await assert.rejects(()=>email.sendResendEmail(payload,id,async()=>new Response('private provider detail',{status,headers:{'retry-after':'120'}})),error=>{
      assert.equal(error.retryable,retryable);assert.equal(error.message,'RESEND_HTTP_'+status);assert.equal(error.retryAfterMs,120000);return true;
    });
  }
  await assert.rejects(()=>email.sendResendEmail(payload,id,async()=>{throw new Error('secret');}),{message:'NETWORK_OR_TIMEOUT'});
  await assert.rejects(()=>email.sendResendEmail(payload,id,async()=>new Response('{}')),{message:'INVALID_RESEND_RESPONSE'});
});

test('newsletter queue, consent lifecycle, cooldown, concurrency and crash recovery', {skip:process.env.LAH_DB_TEST!=='1'}, async t => {
  const schema='lah_email_'+randomUUID().replaceAll('-','');
  await db.raw('CREATE SCHEMA ??',[schema]);
  await db.client.destroy();db.client.config.pool={min:0,max:1};db.client.initializePool(db.client.config);
  try {
    await db.raw('SET search_path TO ??',[schema]);
    for(const name of ['006_newsletter.sql','20261106101724_newsletter_email.sql']) {
      const sql=fs.readFileSync('src/database/migrations/'+name,'utf8').replaceAll('public.',schema+'.').replaceAll("schemaname='public'",`schemaname='${schema}'`).replaceAll("table_schema='public'",`table_schema='${schema}'`);
      await db.raw(sql);await db.raw(sql);
    }
    await t.test('concurrent repeat signups enqueue one private email and never activate a contact',async()=>{
      await Promise.all([service.requestNewsletterSignup(fields),service.requestNewsletterSignup({...fields,firstName:'Overwrite'})]);
      assert.equal(Number((await db('newsletter_email').count('* as n').first()).n),1);
      const subscriber=await db('newsletter_subscriber').first();assert.equal(subscriber.status,'Pending');assert.equal(subscriber.first_name,'Fan');assert.equal(subscriber.confirmed_at,null);
      const job=await db('newsletter_email').first();assert.equal(job.status,'Pending');assert.equal(job.payload.to[0],fields.email);
      assert.ok(tokens(job.payload).confirm);assert.ok(tokens(job.payload).unsubscribe);
      process.env.NEWSLETTER_EMAIL_ENABLED='false';
      try {await assert.rejects(service.requestNewsletterSignup({...fields,email:'disabled@example.com'}));}finally{process.env.NEWSLETTER_EMAIL_ENABLED='true';}
      assert.equal(await db('newsletter_subscriber').where({email:'disabled@example.com'}).first(),undefined);
    });
    let captured, sentJob;
    await t.test('retry keeps payload and idempotency id; concurrent workers send once and clear sensitive payload',async()=>{
      const job=await db('newsletter_email').first();captured=structuredClone(job.payload);
      assert.equal(await dispatchNewsletterEmail(async(payload,id)=>{assert.equal(id,job.id);assert.deepEqual(payload,captured);throw new email.EmailSendError('RESEND_HTTP_429',true,120_000);}), 'retry');
      const retry=await db('newsletter_email').first();assert.equal(retry.attempts,1);assert.equal(retry.status,'Pending');assert.ok(new Date(retry.next_attempt_at)>new Date());
      await db('newsletter_email').update({next_attempt_at:new Date(0)});
      let calls=0;
      const sender=async(payload,id)=>{calls++;assert.deepEqual(payload,captured);assert.equal(id,job.id);await new Promise(resolve=>setTimeout(resolve,25));return 'accepted-fixture';};
      const results=await Promise.all([dispatchNewsletterEmail(sender),dispatchNewsletterEmail(sender)]);
      assert.equal(calls,1);assert.deepEqual(results.sort(),['idle','sent']);
      sentJob=await db('newsletter_email').first();assert.equal(sentJob.status,'Sent');assert.equal(sentJob.provider_id,'accepted-fixture');assert.deepEqual(sentJob.payload,{});
      assert.equal((await db('newsletter_subscriber').first()).status,'Pending');
    });
    await t.test('confirmation requires a valid token; unsubscribe is repeatable and blocks old confirmations/re-signup',async()=>{
      const links=tokens(captured);
      assert.equal(await service.applyNewsletterAction('confirm',links.unsubscribe),false);
      assert.equal(await service.applyNewsletterAction('confirm',links.confirm),true);
      assert.equal(await service.applyNewsletterAction('confirm',links.confirm),true);
      assert.equal((await db('newsletter_subscriber').first()).status,'Active');
      assert.ok((await db('newsletter_subscriber').first()).confirmed_at);
      assert.equal(await service.applyNewsletterAction('unsubscribe',links.unsubscribe),true);
      assert.equal(await service.applyNewsletterAction('unsubscribe',links.unsubscribe),true);
      assert.equal(await service.applyNewsletterAction('confirm',links.confirm),false);
      await service.requestNewsletterSignup(fields);
      assert.equal((await db('newsletter_subscriber').first()).status,'Unsubscribed');
      assert.equal(Number((await db('newsletter_email').count('* as n').first()).n),1);
    });
    await t.test('crashed leases recover, expired jobs never send past the provider idempotency window',async()=>{
      await service.requestNewsletterSignup({...fields,email:'recovery@example.com'});
      const job=await db('newsletter_email').where({status:'Pending'}).first();
      await db('newsletter_email').where({id:job.id}).update({lease_id:randomUUID(),lease_until:new Date(Date.now()+120000),attempts:1});
      assert.equal(await dispatchNewsletterEmail(async()=>{throw new Error('must not send leased job');}),'idle');
      await db('newsletter_email').where({id:job.id}).update({lease_until:new Date(0)});
      assert.equal(await dispatchNewsletterEmail(async(_payload,id)=>{assert.equal(id,job.id);return 'recovered-fixture';}),'sent');
      await service.requestNewsletterSignup({...fields,email:'expired@example.com'});
      await db('newsletter_email').where({status:'Pending'}).update({expires_at:new Date(0)});
      let calls=0;assert.equal(await dispatchNewsletterEmail(async()=>{calls++;return 'bad';}),'idle');assert.equal(calls,0);
      assert.equal((await db('newsletter_email').where({error_code:'EXPIRED_OR_SUPERSEDED'}).first()).status,'Cancelled');
    });
    await t.test('permanent errors stop retries; a later signup can request a new confirmation after cooldown',async()=>{
      const input={...fields,email:'retry@example.com'};await service.requestNewsletterSignup(input);
      const old=await db('newsletter_email').where({status:'Pending'}).first();const links=tokens(old.payload);
      assert.equal(await dispatchNewsletterEmail(async()=>{throw new email.EmailSendError('RESEND_HTTP_401',false);}), 'failed');
      await service.requestNewsletterSignup(input);assert.equal((await db('newsletter_email').where({id:old.id}).first()).status,'Failed');
      await db('newsletter_subscriber').where({email:input.email}).update({confirmation_requested_at:new Date(Date.now()-3_600_001)});
      await service.requestNewsletterSignup(input);
      assert.equal(await service.applyNewsletterAction('confirm',links.confirm),false);
      // A cancellation link remains useful even when a confirmation is rotated.
      assert.equal(await service.applyNewsletterAction('unsubscribe',links.unsubscribe),true);
      assert.equal(await db('newsletter_email').where({status:'Pending'}).first(),undefined);
    });
    await t.test('queue publish failure rolls back signup and cooldown; accepted message contains only the job ID',async()=>{
      const input={...fields,email:'queue-rollback@example.com'};
      await assert.rejects(service.requestNewsletterSignup(input,async()=>{throw Error('Queue unavailable');}));
      assert.equal(await db('newsletter_subscriber').where({email:input.email}).first(),undefined);
      let enqueued;
      await service.requestNewsletterSignup(input,async id=>{enqueued=id;});
      assert.equal((await db('newsletter_subscriber').where({email:input.email}).first()).confirmation_id,enqueued);
      await db('newsletter_email').where({id:enqueued}).update({status:'Cancelled',payload:{}});
    });
    await t.test('queue consumer targets one ID, retries leased/delayed jobs, and acknowledges duplicates/orphans safely',async()=>{
      const missing=randomUUID();
      await assert.rejects(consumeNewsletterEmail({jobId:missing},new Date()),NewsletterRetry);
      await consumeNewsletterEmail({jobId:missing},new Date(Date.now()-180000));
      await consumeNewsletterEmail({jobId:'invalid'},new Date());
      await service.requestNewsletterSignup({...fields,email:'queue-one@example.com'});
      await service.requestNewsletterSignup({...fields,email:'queue-two@example.com'});
      const subscriber=await db('newsletter_subscriber').where({email:'queue-two@example.com'}).first();
      const id=subscriber.confirmation_id;
      await db('newsletter_email').where({id}).update({next_attempt_at:new Date(Date.now()+60000)});
      let calls=0;
      const dispatch=(_unused,jobId)=>dispatchNewsletterEmail(async(_payload,sentId)=>{calls++;assert.equal(sentId,id);return 'queue-fixture';},jobId);
      await assert.rejects(consumeNewsletterEmail({jobId:id},new Date(),dispatch),e=>e instanceof NewsletterRetry&&e.afterSeconds>0);
      assert.equal(calls,0);
      await db('newsletter_email').where({id}).update({next_attempt_at:new Date(0)});
      await consumeNewsletterEmail({jobId:id},new Date(),dispatch);
      await consumeNewsletterEmail({jobId:id},new Date(),dispatch);
      assert.equal(calls,1);
      const other=await db('newsletter_subscriber').where({email:'queue-one@example.com'}).first();
      assert.equal((await db('newsletter_email').where({id:other.confirmation_id}).first()).status,'Pending');
    });
  } finally {await db.raw('SET search_path TO public');await db.raw('DROP SCHEMA ?? CASCADE',[schema]);}
});
