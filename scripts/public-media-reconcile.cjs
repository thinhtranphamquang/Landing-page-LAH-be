// Manual full reconcile of the public lah-public-media bucket against the DB (same as the cron step).
// Uses .env (DATABASE_URL, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY); `npm run media:reconcile` builds first. Prints counts only, never env.
// Exits non-zero when the sync is disabled or any name failed, so a silent no-op is never mistaken for success.
require('dotenv/config');
const db=require('../dist/utils/db.util').default;
const {reconcilePublicMedia}=require('../dist/services/publicMedia.service');
(async()=>{
  try {
    const result=await reconcilePublicMedia();
    console.log(JSON.stringify(result,null,2));
    if(!result.enabled){
      console.error('Public media reconcile is disabled: SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is not set, table public_media_objects is missing, or the database is unreachable.');
      process.exitCode=1;
    } else if(result.failed>0){
      console.error(`Public media reconcile: ${result.failed} item(s) failed (codes logged above); rerun after fixing.`);
      process.exitCode=1;
    }
  } catch (error) {
    console.error('Public media reconcile failed.',{code:error?.code??error?.response?.status??'UNKNOWN'});
    process.exitCode=1;
  } finally { await db.destroy(); }
})();
