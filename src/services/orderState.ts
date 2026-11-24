export type OrderStatus = 'PENDING_PAYMENT' | 'PAYMENT_INIT_FAILED' | 'EXPIRED' | 'PAID' | 'FULFILLED' | 'NEEDS_REVIEW' | 'REFUNDED' | 'CANCELLED';

// The only allowed status changes. PAID/FULFILLED → NEEDS_REVIEW covers a second payment for the same order.
const ALLOWED: Record<OrderStatus, OrderStatus[]> = {
  PENDING_PAYMENT: ['PAID', 'EXPIRED', 'NEEDS_REVIEW', 'PAYMENT_INIT_FAILED'],
  PAYMENT_INIT_FAILED: [],
  EXPIRED: ['PAID', 'NEEDS_REVIEW'], // PAID only when the bank time shows payment before expiry
  PAID: ['FULFILLED', 'NEEDS_REVIEW'],
  FULFILLED: ['NEEDS_REVIEW'],
  NEEDS_REVIEW: ['PAID', 'FULFILLED', 'REFUNDED', 'CANCELLED'], // FULFILLED: accepted after delivery already happened
  REFUNDED: [],
  CANCELLED: [],
};

export class OrderStateError extends Error {
  constructor(public from: string, public to: string) { super(`Order cannot move from ${from} to ${to}`); }
}

export function canTransition(from: string, to: OrderStatus): boolean {
  return (ALLOWED as Record<string, OrderStatus[] | undefined>)[from]?.includes(to) ?? false;
}

export function transition(from: string, to: OrderStatus): void {
  if (!canTransition(from, to)) throw new OrderStateError(from, to);
}
