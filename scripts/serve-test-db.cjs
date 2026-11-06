// Browser QA only: real Supabase Auth, disposable local PostgreSQL, port 3002.
require('dotenv').config();
process.env.DATABASE_URL = 'postgresql://lah_test:lah_test_local@127.0.0.1:55432/lah_test';
process.env.DB_SSL = 'false';
process.env.CORS_ORIGIN = 'http://127.0.0.1:5174,http://127.0.0.1:5175';
require('../dist/index').default.listen(3002, '127.0.0.1', () => {
  console.log('Browser QA API uses LOCAL TEST DB on 127.0.0.1:3002');
});
