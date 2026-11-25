import { buildVietQrPayload } from './vietqrPayload';
import type { PaymentProvider } from './types';

// SePay watches the MB account and calls our webhook; the QR itself is a standard NAPAS transfer QR built locally.
export type SepayConfig = {
  webhookSecret: string; bankBin: string; bankAccount: string; accountName: string; bankName: string; apiToken: string | null; apiBase: string;
};
type Deps = { fetch?: typeof fetch };
const VN_OFFSET_MS = 7 * 3_600_000;

export function readSepayConfig(env: NodeJS.ProcessEnv = process.env): SepayConfig | null {
  const config = {
    webhookSecret: env.SEPAY_WEBHOOK_SECRET || '', bankBin: env.SEPAY_BANK_BIN || '', bankAccount: env.SEPAY_BANK_ACCOUNT || '',
    accountName: env.SEPAY_ACCOUNT_NAME || '', bankName: env.SEPAY_BANK_NAME || 'MB Bank', apiToken: env.SEPAY_API_TOKEN || null,
    apiBase: (env.SEPAY_API_BASE || 'https://userapi.sepay.vn/v2').replace(/\/$/, ''),
  };
  if (config.webhookSecret.length < 16 || !/^[0-9]{6}$/.test(config.bankBin) || !/^[0-9]{6,19}$/.test(config.bankAccount) ||
      !/^[A-Za-z0-9 ]{1,70}$/.test(config.accountName) || !/^https:\/\//.test(config.apiBase)) return null;
  return config;
}

// SePay timestamps are Vietnam local time without offset ("YYYY-MM-DD HH:mm:ss").
export function parseVietnamTime(value: unknown): Date | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) return null;
  const date = new Date(value.replace(' ', 'T') + '+07:00');
  return Number.isNaN(date.getTime()) ? null : date;
}
const toVietnamTime = (date: Date) => new Date(date.getTime() + VN_OFFSET_MS).toISOString().slice(0, 19).replace('T', ' ');

export function createSepayProvider(config: SepayConfig, deps: Deps = {}): PaymentProvider {
  const fetcher = deps.fetch ?? fetch;
  return {
    method: 'SEPAY',
    label: 'SePay',
    async createPayment(order) {
      return {
        qrCode: buildVietQrPayload({ bin: config.bankBin, account: config.bankAccount, amount: order.amount, content: order.content }),
        qrLink: null, bankCode: config.bankBin, bankName: config.bankName, bankAccount: config.bankAccount, accountName: config.accountName, providerRef: null,
      };
    },
    async findPaidTransactions(order) {
      if (!config.apiToken) return []; // reconcile needs an API token; webhooks still work without it
      const url = new URL(config.apiBase + '/transactions');
      url.searchParams.set('transaction_content', order.orderCode);
      url.searchParams.set('transfer_type', 'in');
      url.searchParams.set('transaction_date_from', toVietnamTime(new Date(order.createdAt.getTime() - 5 * 60_000)));
      url.searchParams.set('per_page', '50');
      const response = await fetcher(url, { headers: { Authorization: `Bearer ${config.apiToken}`, Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw Object.assign(new Error('SePay API error'), { code: `SEPAY_HTTP_${response.status}` });
      const data = await response.json().catch(() => null) as { data?: unknown } | null;
      if (!Array.isArray(data?.data)) throw Object.assign(new Error('SePay API error'), { code: 'SEPAY_INVALID_RESPONSE' });
      const code = order.orderCode.toUpperCase();
      return (data.data as Array<Record<string, unknown>>)
        .filter(r => r.transfer_type === 'in' && Number.isSafeInteger(r.amount_in) && (r.amount_in as number) > 0 &&
          (r.code === code || String(r.transaction_content ?? '').toUpperCase().includes(code)))
        .map(r => ({
          // Same key as the webhook when the bank gives a reference; otherwise a provider-scoped fallback.
          referenceNumber: typeof r.reference_number === 'string' && r.reference_number ? r.reference_number : `SEPAY-API-${String(r.id)}`,
          providerTransactionId: r.id == null ? null : String(r.id), amount: r.amount_in as number,
          paidAt: parseVietnamTime(r.transaction_date), content: String(r.transaction_content ?? ''),
        }));
    },
  };
}
