import { Router, RequestHandler } from 'express';
import Ajv from 'ajv';
import { publicRateLimit } from '../middlewares/publicRateLimit.mdw';
import { withPublicMediaUrls } from '../services/publicMedia.service';
import { CartError, priceCart } from '../services/checkoutPricing.service';
import db from '../utils/db.util';
import { republishStaleFulfillment } from '../services/orderFulfillmentQueue.service';
import { checkoutEnabled, createOrder, expireIfDue, findOrderForToken, normalisePhone, OrderError, providerForOrder, publicStatus, reconcileOrder } from '../services/order.service';
import { enabledProviders, getProvider } from '../services/payments/registry';
import { PAYMENT_METHODS } from '../services/payments/types';

const itemsSchema = { type: 'array', minItems: 1, maxItems: 20, items: { type: 'object', additionalProperties: false, required: ['productId', 'quantity'], properties: {
  productId: { type: 'string', pattern: '^[a-z0-9-]{1,100}$' }, quantity: { type: 'integer', minimum: 1, maximum: 99 },
} } };
const ajv = new Ajv();
const validQuote = ajv.compile({ type: 'object', additionalProperties: false, required: ['items'], properties: { items: itemsSchema } });
const validCheckout = ajv.compile({ type: 'object', additionalProperties: false, required: ['items', 'customer', 'acceptTerms'], properties: {
  items: itemsSchema, acceptTerms: { const: true }, paymentMethod: { enum: PAYMENT_METHODS },
  customer: { type: 'object', additionalProperties: false, required: ['email', 'fullName'], properties: {
    email: { type: 'string', maxLength: 254, pattern: '^[^\\s@<>]+@[^\\s@<>]+\\.[^\\s@<>]+$' },
    fullName: { type: 'string', minLength: 1, maxLength: 120, pattern: '^[^\\u0000-\\u001f\\u007f<>]*\\S[^\\u0000-\\u001f\\u007f<>]*$' },
    // Optional (blank allowed). Digits with common separators; normalisePhone() enforces 9-15 digits.
    phone: { type: 'string', maxLength: 24, pattern: '^\\s*(\\+?[0-9][0-9 .()-]*[0-9])?\\s*$' },
  } },
} });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const hasDuplicates = (items: Array<{ productId: string }>) => new Set(items.map(item => item.productId)).size !== items.length;
const CART_CHANGED_MESSAGE = 'Some items are no longer available. Update your cart.';

export const checkoutUnavailable: RequestHandler = (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.status(503).json({ code: 'CHECKOUT_NOT_READY', message: 'Checkout is not open yet. No payment or order has been created.' });
};
export const checkoutRouter = Router();
checkoutRouter.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

checkoutRouter.post('/quote', publicRateLimit(60), async (req, res) => {
  if (!validQuote(req.body) || hasDuplicates(req.body.items)) { res.status(400).json({ code: 'INVALID_CART', message: 'Invalid cart items' }); return; }
  try {
    const cart = await priceCart(req.body.items);
    const blockers = checkoutEnabled() ? (cart.requiresShipping ? ['PHYSICAL_NOT_SUPPORTED'] : cart.subtotal <= 0 ? ['FREE_ORDER_NOT_SUPPORTED'] : cart.subtotal > 99_999_999 ? ['AMOUNT_TOO_LARGE'] : []) : ['PAYMENT_NOT_READY'];
    res.json({ currency: 'VND', items: await withPublicMediaUrls(cart.items, ['imageUrl']), subtotal: cart.subtotal, shippingFee: cart.requiresShipping ? null : 0, total: cart.requiresShipping ? null : cart.subtotal,
      requiresShipping: cart.requiresShipping, shippingCountry: cart.requiresShipping ? 'VN' : null, requiresDigitalDelivery: cart.requiresDigitalDelivery,
      paymentMethods: checkoutEnabled() ? enabledProviders().map(p => ({ id: p.method, label: p.label })) : [], checkoutAvailable: blockers.length === 0, blockers });
  } catch (error) {
    if (error instanceof CartError) { res.status(409).json({ code: error.code, unavailableIds: error.unavailableIds, message: CART_CHANGED_MESSAGE }); return; }
    res.status(503).json({ code: 'QUOTE_UNAVAILABLE', message: 'Unable to check your cart. Please retry.' });
  }
});

checkoutRouter.post('/', publicRateLimit(30), async (req, res) => {
  if (!checkoutEnabled()) { checkoutUnavailable(req, res, () => {}); return; }
  const key = req.get('Idempotency-Key') || '';
  if (!UUID.test(key) || !validCheckout(req.body) || hasDuplicates(req.body.items) || normalisePhone(req.body.customer.phone) === false) {
    res.status(400).json({ code: 'INVALID_CHECKOUT', message: 'Check your details and try again.' }); return;
  }
  const method = (req.body as { paymentMethod?: string }).paymentMethod;
  const provider = method ? getProvider(method) : enabledProviders()[0];
  if (!provider) { res.status(409).json({ code: 'PAYMENT_METHOD_UNAVAILABLE', message: 'This payment method is not available right now. Choose another one.' }); return; }
  try {
    const { created, order } = await createOrder(req.body, key, provider);
    res.status(created ? 201 : 200).json(order);
  } catch (error) {
    if (error instanceof CartError) {
      if (error.code === 'CART_CHANGED') res.status(409).json({ code: error.code, unavailableIds: error.unavailableIds, message: CART_CHANGED_MESSAGE });
      else res.status(409).json({ code: error.code, message: error.code === 'PHYSICAL_NOT_SUPPORTED' ? 'Only digital products can be bought online right now.' : error.code === 'AMOUNT_TOO_LARGE' ? 'This order is above the payment limit. Please split it into smaller orders.' : 'This order has no amount to pay.' });
      return;
    }
    if (error instanceof OrderError) {
      if (error.code === 'QR_UNAVAILABLE') res.status(502).json({ code: error.code, message: 'Could not create the QR payment. No money was taken. Please try again.' });
      else res.status(409).json({ code: error.code, message: 'Your order is being created. Please wait a moment.' });
      return;
    }
    res.status(503).json({ code: 'CHECKOUT_UNAVAILABLE', message: 'Checkout is temporarily unavailable. No money was taken.' });
  }
});

checkoutRouter.get('/orders/:orderId', publicRateLimit(120), async (req, res) => {
  try {
    const row = await findOrderForToken(req.params.orderId, typeof req.query.token === 'string' ? req.query.token : '');
    if (!row) { res.status(404).json({ code: 'ORDER_NOT_FOUND' }); return; }
    let current = row;
    // Webhook may have been missed: after 60s, ask VietQR directly (throttled per order inside reconcileOrder).
    const client = providerForOrder(row);
    const expiring = row.status === 'PENDING_PAYMENT' && new Date(row.expires_at).getTime() <= Date.now();
    if (client && (expiring || (['PENDING_PAYMENT', 'EXPIRED'].includes(row.status) && Date.now() - new Date(row.created_at).getTime() > 60_000))) {
      // Always ask VietQR once before declaring an order expired: the webhook may be late or lost.
      await reconcileOrder(row.id, client, { force: expiring });
      current = await db('store_order').where({ id: row.id }).first();
    }
    // While the customer waits on a paid order, repair a lost queue message (no sweeper runs on Vercel between crons).
    if (current.status === 'PAID') await republishStaleFulfillment(current.id).catch(() => {});
    res.json(publicStatus(await expireIfDue(current)));
  } catch { res.status(503).json({ code: 'STATUS_UNAVAILABLE' }); }
});
