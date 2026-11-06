import { Router, RequestHandler } from 'express';
import Ajv from 'ajv';
import db from '../utils/db.util';
import { publicRateLimit } from '../middlewares/publicRateLimit.mdw';

const valid = new Ajv().compile({ type: 'object', additionalProperties: false, required: ['items'], properties: {
  items: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'object', additionalProperties: false, required: ['productId','quantity'], properties: {
    productId: { type: 'string', pattern: '^[a-z0-9-]{1,100}$' }, quantity: { type: 'integer', minimum: 1, maximum: 99 },
  } } },
} });
export const checkoutUnavailable: RequestHandler = (_req, res) => {
  // Enabling keys alone must never enable the old client-priced payment scaffold.
  res.setHeader('Cache-Control', 'no-store');
  res.status(503).json({ code: 'CHECKOUT_NOT_READY', message: 'Checkout is not open yet. No payment or order has been created.' });
};
export const checkoutRouter = Router();
checkoutRouter.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
checkoutRouter.post('/quote', publicRateLimit(60), async (req, res) => {
  if (!valid(req.body)) { res.status(400).json({ code: 'INVALID_CART', message: 'Invalid cart items' }); return; }
  const input = req.body.items as Array<{ productId: string; quantity: number }>;
  if (new Set(input.map(item => item.productId)).size !== input.length) { res.status(400).json({ code: 'INVALID_CART', message: 'Duplicate cart items' }); return; }
  try {
    const products = await db('product').select('product_id','title','type','delivery_type','price','status','image_url').whereIn('product_id', input.map(item => item.productId));
    const unavailable = input.filter(item => !products.some(p => p.product_id === item.productId && p.status !== 'SOLD_OUT'));
    if (unavailable.length) { res.status(409).json({ code: 'CART_CHANGED', unavailableIds: unavailable.map(item => item.productId), message: 'Some items are no longer available. Update your cart.' }); return; }
    const items = input.map(item => {
      const p = products.find(p => p.product_id === item.productId)!;
      const price = Number(p.price);
      if (!Number.isSafeInteger(price) || price < 0 || !['DIGITAL','PHYSICAL'].includes(p.delivery_type)) throw new Error('Invalid product setup');
      return { id: p.product_id, title: p.title, type: p.type, deliveryType: p.delivery_type, price, quantity: item.quantity, imageUrl: p.image_url, lineTotal: price * item.quantity };
    });
    const requiresShipping = items.some(item => item.deliveryType === 'PHYSICAL');
    const requiresDigitalDelivery = items.some(item => item.deliveryType === 'DIGITAL');
    const subtotal = items.reduce((sum, item) => sum + item.lineTotal, 0);
    res.json({ currency: 'VND', items, subtotal, shippingFee: requiresShipping ? null : 0, total: requiresShipping ? null : subtotal,
      requiresShipping, shippingCountry: requiresShipping ? 'VN' : null, requiresDigitalDelivery, paymentMethod: 'momo', checkoutAvailable: false,
      blockers: ['PAYMENT_NOT_READY', ...(requiresDigitalDelivery ? ['DIGITAL_DELIVERY_NOT_READY'] : []), ...(requiresShipping ? ['SHIPPING_FEE_NOT_SET'] : [])],
    });
  } catch { res.status(503).json({ code: 'QUOTE_UNAVAILABLE', message: 'Unable to check your cart. Please retry.' }); }
});
checkoutRouter.post('/', checkoutUnavailable);
