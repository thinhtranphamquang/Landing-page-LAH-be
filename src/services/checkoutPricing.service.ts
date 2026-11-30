import type { Knex } from 'knex';
import db from '../utils/db.util';

export type CartInput = Array<{ productId: string; quantity: number }>;
export type PricedItem = { id: string; title: string; type: string; deliveryType: 'DIGITAL' | 'PHYSICAL'; price: number; quantity: number; imageUrl: string; lineTotal: number };
export type PricedCart = { items: PricedItem[]; subtotal: number; requiresShipping: boolean; requiresDigitalDelivery: boolean };

export class CartError extends Error {
  constructor(public code: 'CART_CHANGED' | 'PHYSICAL_NOT_SUPPORTED' | 'FREE_ORDER_NOT_SUPPORTED' | 'AMOUNT_TOO_LARGE', public unavailableIds: string[] = []) { super(code); }
}

// Server-authoritative prices; the client never supplies amounts.
export async function priceCart(input: CartInput, conn: Knex | Knex.Transaction = db): Promise<PricedCart> {
  // One line per product: a repeated id is merged instead of being priced twice.
  const lines = [...input.reduce((map, item) => map.set(item.productId, Math.min(99, (map.get(item.productId) ?? 0) + item.quantity)), new Map<string, number>())]
    .map(([productId, quantity]) => ({ productId, quantity }));
  const products = await conn('product').select('product_id', 'title', 'type', 'delivery_type', 'price', 'status', 'image_url')
    .whereIn('product_id', lines.map(item => item.productId));
  const unavailable = lines.filter(item => !products.some(p => p.product_id === item.productId && p.status !== 'SOLD_OUT'));
  if (unavailable.length) throw new CartError('CART_CHANGED', unavailable.map(item => item.productId));
  const items = lines.map(item => {
    const p = products.find(row => row.product_id === item.productId)!;
    const price = Number(p.price);
    if (!Number.isSafeInteger(price) || price < 0 || !['DIGITAL', 'PHYSICAL'].includes(p.delivery_type)) throw new Error('Invalid product setup');
    // A download is delivered once per order (one link), so it is never charged more than once.
    const quantity = p.delivery_type === 'DIGITAL' ? 1 : item.quantity;
    return { id: p.product_id, title: p.title, type: p.type, deliveryType: p.delivery_type, price, quantity, imageUrl: p.image_url, lineTotal: price * quantity };
  });
  return {
    items, subtotal: items.reduce((sum, item) => sum + item.lineTotal, 0),
    requiresShipping: items.some(item => item.deliveryType === 'PHYSICAL'),
    requiresDigitalDelivery: items.some(item => item.deliveryType === 'DIGITAL'),
  };
}
