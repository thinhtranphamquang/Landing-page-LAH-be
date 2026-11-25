// Manual full reconcile of the public lah-public-media bucket against the DB (same as the cron step).
// Uses .env (DATABASE_URL, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY); run `npm run build` first. Prints counts only, never env.
require('dotenv/config');
const db=require('../dist/utils/db.util').default;
const {reconcilePublicMedia}=require('../dist/services/publicMedia.service');
(async()=>{
  try {
    console.log(JSON.stringify(await reconcilePublicMedia(),null,2));
  } catch (error) {
    console.error('Public media reconcile failed.',{code:error?.code??error?.response?.status??'UNKNOWN'});
    process.exitCode=1;
  } finally { await db.destroy(); }
})();
