const {spawnSync}=require('node:child_process');
const result=spawnSync(process.execPath,['--test','tests/baseline.test.cjs','tests/store-access.test.cjs'],{stdio:'inherit',env:{...process.env,LAH_DB_TEST:'1'}});
process.exit(result.status ?? 1);
