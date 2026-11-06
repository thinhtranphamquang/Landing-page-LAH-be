import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import db from '../utils/db.util';
import { requireAdmin } from '../middlewares/authGuard.mdw';
import { publicRateLimit } from '../middlewares/publicRateLimit.mdw';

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
    // Duplicate requests cannot overwrite contact data, consent or unsubscribe state.
    await db('newsletter_subscriber').insert({ id: randomUUID(), email: String(body.email).toLowerCase(), first_name: body.firstName,
      last_name: body.lastName, country: body.country, status: 'Pending', consent_version: 'signup-v1',
    }).onConflict('email').ignore();
    // Same response for new/existing contacts; no email has been sent yet.
    res.status(202).json({ accepted: true, message: 'Your signup request has been received. Email updates are not yet enabled.' });
  } catch { res.status(503).json({ message: 'Signup is temporarily unavailable. Please try again.' }); }
});

export const adminNewsletterRouter = Router();
adminNewsletterRouter.use(requireAdmin);
adminNewsletterRouter.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
adminNewsletterRouter.get('/', async (_req, res) => {
  try {
    const rows = await db('newsletter_subscriber').select('id','email','first_name as firstName','last_name as lastName','country','status','created_at as createdAt').orderBy('created_at','desc');
    res.json(rows);
  } catch { res.status(503).json({ message: 'Subscribers are temporarily unavailable' }); }
});
