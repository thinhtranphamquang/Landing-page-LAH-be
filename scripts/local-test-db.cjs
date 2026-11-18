// The host, database and fixture credentials cannot be overridden by .env.
// A port override only accommodates OS-reserved ports on developer machines.
const port = process.env.LAH_TEST_DB_PORT || '55432';
if (!/^\d{1,5}$/.test(port) || Number(port) < 1024 || Number(port) > 65535) {
  throw new Error('LAH_TEST_DB_PORT must be a local port between 1024 and 65535');
}
module.exports = `postgresql://lah_test:lah_test_local@127.0.0.1:${Number(port)}/lah_test`;
