// Deliberately fixed to the disposable local DB; never reads DATABASE_URL.
const knex=require('knex');
const fs=require('node:fs');
const db=knex({client:'pg',connection:require('./local-test-db.cjs')});
(async()=>{
 try {
  await db.transaction(async trx=>{
   await trx.raw('SELECT pg_advisory_xact_lock(5543201)');
   if(!await trx.schema.hasTable('lah_baseline_migrations')) await trx.schema.createTable('lah_baseline_migrations',t=>{t.string('name').primary();});
   if(!await trx('lah_baseline_migrations').where({name:'001-store'}).first()) {
    await trx.raw(fs.readFileSync('src/database/migrations/create_tables.sql','utf8'));
    await trx('lah_baseline_migrations').insert({name:'001-store'});
   }
   await trx.raw(fs.readFileSync('src/database/migrations/007_store_vnd_delivery.sql','utf8'));
   await trx('category').insert([{category_id:'music',label:'MUSIC'},{category_id:'merch',label:'MERCH'}]).onConflict('category_id').ignore();
   await trx.raw(fs.readFileSync('src/database/migrations/004_cms_content.sql','utf8'));
   await trx.raw(fs.readFileSync('src/database/migrations/20261107101642_cms_video_uploads.sql','utf8'));
   await trx.raw(fs.readFileSync('src/database/migrations/006_newsletter.sql','utf8'));
   await trx.raw(fs.readFileSync('src/database/migrations/20261106101724_newsletter_email.sql','utf8'));
   await trx.raw(fs.readFileSync('src/database/migrations/20261123150000_store_orders.sql','utf8'));
   await trx.raw(fs.readFileSync('src/database/migrations/20261125090000_payment_providers.sql','utf8'));
   await trx.raw(fs.readFileSync('src/database/migrations/20261125170000_store_order_phone.sql','utf8'));
  });
  console.log('Local test DB ready (no sample products).');
 }finally{await db.destroy();}
})().catch(()=>{console.error('Local test DB setup failed. Check db:test:up.');process.exitCode=1;});
