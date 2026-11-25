// A payment method the customer can choose. Each one turns an order into transfer instructions
// and can be asked which transfers for an order it has seen (reconcile when a webhook is missed).
export type PaymentMethod = 'VIETQR' | 'SEPAY';
export const PAYMENT_METHODS: PaymentMethod[] = ['VIETQR', 'SEPAY'];

export type PaymentInstruction = {
  qrCode: string; qrLink: string | null; bankCode: string; bankName: string; bankAccount: string; accountName: string; providerRef: string | null;
};
export type PaidTransaction = { referenceNumber: string; providerTransactionId: string | null; amount: number; paidAt: Date | null; content: string };

export interface PaymentProvider {
  method: PaymentMethod;
  label: string;
  createPayment(order: { orderCode: string; amount: number; content: string }): Promise<PaymentInstruction>;
  findPaidTransactions(order: { orderCode: string; createdAt: Date }): Promise<PaidTransaction[]>;
}
