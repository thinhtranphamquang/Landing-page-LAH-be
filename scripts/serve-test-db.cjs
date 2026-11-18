// Browser QA only: real Supabase Auth, disposable local PostgreSQL, port 3002.
require('dotenv').config();
process.env.DATABASE_URL = require('./local-test-db.cjs');
process.env.DB_SSL = 'false';
process.env.CORS_ORIGIN = 'http://127.0.0.1:5174,http://127.0.0.1:5175';
require('../dist/index').default.listen(3002, '127.0.0.1', () => {
  console.log('Browser QA API uses LOCAL TEST DB on 127.0.0.1:3002');
});
