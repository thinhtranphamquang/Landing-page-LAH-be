import { createVietqrClient, readVietqrConfig } from '../vietqr.client';
import { createSepayProvider, readSepayConfig } from './sepay.provider';
import { createVietqrProvider } from './vietqr.provider';
import { PAYMENT_METHODS, PaymentMethod, PaymentProvider } from './types';

// One instance per configuration (keeps VietQR's token cache warm). Order of PAYMENT_METHODS is the display order.
const cache = new Map<string, PaymentProvider>();
function cached(key: string, build: () => PaymentProvider): PaymentProvider {
  let provider = cache.get(key);
  if (!provider) { provider = build(); cache.set(key, provider); }
  return provider;
}

export function getProvider(method: string, env: NodeJS.ProcessEnv = process.env): PaymentProvider | null {
  if (method === 'VIETQR') {
    const config = readVietqrConfig(env);
    return config ? cached('VIETQR:' + JSON.stringify(config), () => createVietqrProvider(createVietqrClient(config))) : null;
  }
  if (method === 'SEPAY') {
    const config = readSepayConfig(env);
    return config ? cached('SEPAY:' + JSON.stringify(config), () => createSepayProvider(config)) : null;
  }
  return null;
}

export function enabledProviders(env: NodeJS.ProcessEnv = process.env): PaymentProvider[] {
  return PAYMENT_METHODS.map(method => getProvider(method, env)).filter((p): p is PaymentProvider => p !== null);
}
export type { PaymentMethod };
