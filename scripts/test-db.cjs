const {spawnSync}=require('node:child_process');
const result=spawnSync(process.execPath,['--test','--test-concurrency=1','tests/baseline.test.cjs','tests/store-access.test.cjs','tests/cms.test.cjs','tests/video-media.test.cjs','tests/newsletter.test.cjs','tests/newsletter-email.test.cjs','tests/checkout.test.cjs','tests/store-orders-schema.test.cjs','tests/order-checkout.test.cjs','tests/vietqr-webhook.test.cjs','tests/order-reconcile.test.cjs','tests/deployment.test.cjs'],{stdio:'inherit',env:{...process.env,LAH_DB_TEST:'1'}});
process.exit(result.status ?? 1);
