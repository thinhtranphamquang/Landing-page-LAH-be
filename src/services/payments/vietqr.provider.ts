import { bankTimeToDate } from '../paymentRecord.service';
import type { VietqrClient } from '../vietqr.client';
import type { PaymentProvider } from './types';

export function createVietqrProvider(client: Pick<VietqrClient, 'generateQr' | 'checkOrder'>): PaymentProvider {
  return {
    method: 'VIETQR',
    label: 'VietQR',
    async createPayment(order) {
      const qr = await client.generateQr(order);
      return { qrCode: qr.qrCode, qrLink: qr.qrLink, bankCode: qr.bankCode, bankName: qr.bankName, bankAccount: qr.bankAccount, accountName: qr.userBankName, providerRef: qr.transactionRefId };
    },
    async findPaidTransactions(order) {
      const rows = await client.checkOrder(order.orderCode);
      return rows.filter(r => r.status === 1 && r.orderId === order.orderCode && r.referenceNumber && Number.isSafeInteger(r.amount) && r.amount > 0)
        .map(r => ({ referenceNumber: r.referenceNumber, providerTransactionId: null, amount: r.amount, paidAt: bankTimeToDate(r.timePaid), content: order.orderCode }));
    },
  };
}
