import { Router } from 'express';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import db from '../utils/db.util';
import { requireAdmin } from '../middlewares/authGuard.mdw';
import { publicRateLimit } from '../middlewares/publicRateLimit.mdw';
import { requestNewsletterSignup, applyNewsletterAction } from '../services/newsletter.service';

const ajv = new Ajv(); addFormats(ajv);
const name = { type: 'string', minLength: 1, maxLength: 100, pattern: '\\S' };
const valid = ajv.compile({ type: 'object', additionalProperties: false,
  required: ['email','firstName','lastName','country'], properties: {
    email: { type: 'string', format: 'email', maxLength: 254 }, firstName: name, lastName: name, country: name,
  },
});
export const newsletterRouter = Router();
newsletterRouter.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
newsletterRouter.post('/', publicRateLimit(), async (req, res) => {
  const input = req.body;
  if (!input || typeof input !== 'object' || Array.isArray(input)) { res.status(400).json({ message: 'Invalid subscription fields' }); return; }
  const body = Object.fromEntries(Object.entries(input).map(([key, value]) => [key, typeof value === 'string' ? value.trim() : value]));
  if (!valid(body)) { res.status(400).json({ message: 'Invalid subscription fields' }); return; }
  try {
    await requestNewsletterSignup(body as { email: string; firstName: string; lastName: string; country: string });
    // Identical acknowledgement for all statuses; queue acceptance does not prove inbox delivery.
    res.status(202).json({ accepted: true, message: 'Request received. If your address needs confirmation, a link will arrive shortly. Please check your inbox and spam folder.' });
  } catch { res.status(503).json({ message: 'Signup is temporarily unavailable. Please try again.' }); }
});

for (const action of ['confirm', 'unsubscribe'] as const) {
  newsletterRouter.post('/' + action, publicRateLimit(30), async (req, res) => {
    if (!req.body || Object.keys(req.body).length !== 1 || typeof req.body.token !== 'string' || req.body.token.length > 512) {
      res.status(400).json({ message: 'Invalid newsletter link' }); return;
    }
    try {
      if (!await applyNewsletterAction(action, req.body.token)) {
        res.status(400).json({ message: 'This link is invalid or has expired.' }); return;
      }
      res.json({ success: true, status: action === 'confirm' ? 'Active' : 'Unsubscribed' });
    } catch { res.status(503).json({ message: 'Please try again shortly.' }); }
  });
}

export const adminNewsletterRouter = Router();
adminNewsletterRouter.use(requireAdmin);
adminNewsletterRouter.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
adminNewsletterRouter.get('/', async (_req, res) => {
  try {
    const rows = await db('newsletter_subscriber').select('id','email','first_name as firstName','last_name as lastName','country','status','created_at as createdAt').orderBy('created_at','desc');
    res.json(rows);
  } catch { res.status(503).json({ message: 'Subscribers are temporarily unavailable' }); }
});
