import { Router } from 'express';
import { createHash, timingSafeEqual } from 'crypto';
import { publicRateLimit } from '../middlewares/publicRateLimit.mdw';
import { PARTNER_JWT_MIN_SECRET_LENGTH, signPartnerJwt } from '../utils/partnerJwt.util';
import { requirePartnerToken, transactionSyncHandler } from '../services/vietqrWebhook.service';
import { enqueueFulfillment } from '../services/orderFulfillmentQueue.service';

// Endpoints VietQR calls on LAH. Mounted at /api/vietqr, declared to VietQR as URL Path "/api/vietqr".
// token_generate issues LAH's Bearer token; transaction-sync records incoming payments.
type PartnerConfig = { username: string; password: string; secret: string };

function readPartnerConfig(env = process.env): PartnerConfig | null {
  const username = env.VIETQR_PARTNER_USERNAME || '';
  const password = env.VIETQR_PARTNER_PASSWORD || '';
  const secret = env.VIETQR_PARTNER_JWT_SECRET || '';
  if (!username || !password || secret.length < PARTNER_JWT_MIN_SECRET_LENGTH) return null;
  return { username, password, secret };
}

// Hash both sides so comparison time does not depend on length or content.
const sameSecret = (a: string, b: string) =>
  timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

function parseBasic(header: string | undefined): { username: string; password: string } | null {
  const match = /^Basic ([A-Za-z0-9+/=]+)$/.exec(header || '');
  if (!match) return null;
  const decoded = Buffer.from(match[1], 'base64').toString('utf8');
  const separator = decoded.indexOf(':');
  if (separator < 1) return null;
  return { username: decoded.slice(0, separator), password: decoded.slice(separator + 1) };
}

export const vietqrRouter = Router();
vietqrRouter.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

vietqrRouter.post('/api/token_generate', publicRateLimit(30), (req, res) => {
  const config = readPartnerConfig();
  if (!config) { res.status(503).json({ status: 'FAILED', message: 'SERVICE_NOT_CONFIGURED' }); return; }
  const credentials = parseBasic(req.get('Authorization'));
  // Evaluate both comparisons so a wrong username and a wrong password take the same time.
  const userOk = sameSecret(credentials?.username ?? '', config.username);
  const passOk = sameSecret(credentials?.password ?? '', config.password);
  if (!credentials || !userOk || !passOk) { res.status(401).json({ status: 'FAILED', message: 'INVALID_CREDENTIALS' }); return; }
  const { token, expiresIn } = signPartnerJwt(config.secret, Math.floor(Date.now() / 1000));
  res.json({ access_token: token, token_type: 'Bearer', expires_in: expiresIn });
});

// VietQR retries up to 10 times; keep the limit well above that per source IP.
vietqrRouter.post('/bank/api/transaction-sync', publicRateLimit(300), requirePartnerToken, transactionSyncHandler({
  afterCommit: async recorded => { if (recorded.emailId) await enqueueFulfillment(recorded.emailId); },
}));
