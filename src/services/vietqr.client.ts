import { createHash } from 'crypto';

// Outbound calls LAH makes to VietQR. Never logs credentials, tokens or response bodies.
export type VietqrConfig = { apiBase: string; username: string; password: string; bankCode: string; bankAccount: string; accountName: string };
export type VietqrQr = { qrCode: string; qrLink: string | null; bankCode: string; bankName: string; bankAccount: string; userBankName: string; transactionRefId: string | null };
export type VietqrOrderStatus = { orderId: string; referenceNumber: string; amount: number; status: number; timePaid: number | null };
type Deps = { fetch?: typeof fetch; now?: () => number };

export class VietqrError extends Error {
  constructor(public code: string, public retryable: boolean) { super(`VietQR ${code}`); }
}

const TIMEOUT_MS = 8000;
const TOKEN_ERRORS = new Set(['E74', 'E199', 'E201', 'E203']);
const PLAIN = /^[A-Za-z0-9 ]+$/;

export function readVietqrConfig(env: NodeJS.ProcessEnv = process.env): VietqrConfig | null {
  const config = {
    apiBase: (env.VIETQR_API_BASE || '').replace(/\/$/, ''), username: env.VIETQR_USERNAME || '', password: env.VIETQR_PASSWORD || '',
    bankCode: env.VIETQR_BANK_CODE || '', bankAccount: env.VIETQR_BANK_ACCOUNT || '', accountName: env.VIETQR_ACCOUNT_NAME || '',
  };
  if (Object.values(config).some(value => !value)) return null;
  // Plain http only for a local stand-in outside production (tests); VietQR itself is always https.
  const localHttp = env.NODE_ENV !== 'production' && /^http:\/\/(127\.0\.0\.1|localhost):[0-9]+\//.test(config.apiBase + '/');
  if (!(localHttp || /^https:\/\/[^/]+\/[A-Za-z0-9/_-]*$/.test(config.apiBase)) ||!PLAIN.test(config.accountName) || !/^[0-9]{4,30}$/.test(config.bankAccount)) return null;
  return config;
}

export function createVietqrClient(config: VietqrConfig, deps: Deps = {}) {
  const fetcher = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  let cached: { token: string; until: number } | null = null;

  async function call(path: string, headers: Record<string, string>, body?: unknown): Promise<unknown> {
    let response: Response;
    try {
      response = await fetcher(config.apiBase + path, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (error) {
      const name = (error as { name?: string } | null)?.name;
      throw new VietqrError(name === 'TimeoutError' || name === 'AbortError' ? 'TIMEOUT' : 'NETWORK', true);
    }
    const data = await response.json().catch(() => null) as { status?: unknown; message?: unknown } | null;
    if (!response.ok || data?.status === 'FAILED') {
      if (data?.status === 'FAILED' && typeof data.message === 'string' && /^E[0-9]{1,4}$/.test(data.message)) throw new VietqrError(data.message, false);
      throw new VietqrError(`HTTP_${response.status}`, response.status >= 500 || response.status === 429);
    }
    return data;
  }

  async function getToken(): Promise<string> {
    if (cached && now() < cached.until) return cached.token;
    const basic = Buffer.from(`${config.username}:${config.password}`).toString('base64');
    const data = await call('/api/token_generate', { Authorization: `Basic ${basic}` }) as { access_token?: unknown; expires_in?: unknown } | null;
    if (typeof data?.access_token !== 'string' || !data.access_token) throw new VietqrError('INVALID_RESPONSE', true);
    const ttl = Number.isFinite(Number(data.expires_in)) ? Number(data.expires_in) : 300;
    cached = { token: data.access_token, until: now() + Math.max(0, ttl - 30) * 1000 };
    return cached.token;
  }

  // An invalid/expired token gets exactly one refresh.
  async function authed(path: string, body: unknown): Promise<unknown> {
    try { return await call(path, { Authorization: `Bearer ${await getToken()}` }, body); }
    catch (error) {
      if (!(error instanceof VietqrError) || !TOKEN_ERRORS.has(error.code)) throw error;
      cached = null;
      return call(path, { Authorization: `Bearer ${await getToken()}` }, body);
    }
  }

  async function generateQr(input: { orderCode: string; amount: number; content: string }): Promise<VietqrQr> {
    if (!/^[A-Z0-9]{1,13}$/.test(input.orderCode) || input.content.length > 23 || !PLAIN.test(input.content) ||
        !Number.isSafeInteger(input.amount) || input.amount <= 0) throw new VietqrError('INVALID_INPUT', false);
    const data = await authed('/api/qr/generate-customer', {
      bankCode: config.bankCode, bankAccount: config.bankAccount, userBankName: config.accountName, content: input.content,
      qrType: 0, amount: input.amount, orderId: input.orderCode, transType: 'C',
    }) as Record<string, unknown> | null;
    const text = (key: string) => (typeof data?.[key] === 'string' && data[key] ? data[key] as string : null);
    const qrCode = text('qrCode');
    if (!qrCode) throw new VietqrError('INVALID_RESPONSE', true);
    return {
      qrCode, qrLink: text('qrLink'), bankCode: text('bankCode') ?? config.bankCode, bankName: text('bankName') ?? config.bankCode,
      bankAccount: text('bankAccount') ?? config.bankAccount, userBankName: text('userBankName') ?? config.accountName,
      transactionRefId: text('transactionRefId'),
    };
  }

  async function checkOrder(orderCode: string): Promise<VietqrOrderStatus[]> {
    const checkSum = createHash('md5').update(config.bankAccount + config.username).digest('hex');
    const data = await authed('/api/transactions/check-order', { bankAccount: config.bankAccount, type: '0', value: orderCode, checkSum });
    if (!Array.isArray(data)) throw new VietqrError('INVALID_RESPONSE', true);
    return data.filter(row => row && typeof row === 'object').map((row: Record<string, unknown>) => ({
      orderId: String(row.orderId ?? ''), referenceNumber: String(row.referenceNumber ?? ''), amount: Number(row.amount),
      status: Number(row.status), timePaid: Number.isFinite(Number(row.timePaid)) && row.timePaid !== null ? Number(row.timePaid) : null,
    }));
  }

  return { getToken, generateQr, checkOrder };
}
export type VietqrClient = ReturnType<typeof createVietqrClient>;
