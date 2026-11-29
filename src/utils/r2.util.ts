import { AwsClient } from "aws4fetch";

// Minimal client for Cloudflare R2's S3 API (public media bucket). Credentials are a bucket-scoped
// R2 token (BE env only). Errors carry only the HTTP status, never URLs, headers or signatures.
export type R2Config = { endpoint: string; bucket: string; accessKeyId: string; secretAccessKey: string };

export class R2Error extends Error {
  code: number;
  constructor(code: number) {
    super("R2 request failed");
    this.name = "R2Error";
    this.code = code;
  }
}

// R2_ENDPOINT overrides the account endpoint (tests point it at a local mock).
export function r2Config(): R2Config | null {
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  const account = process.env.R2_ACCOUNT_ID;
  const endpoint = (process.env.R2_ENDPOINT || (account ? `https://${account}.r2.cloudflarestorage.com` : "")).replace(/\/+$/, "");
  if (!accessKeyId || !secretAccessKey || !endpoint) return null;
  return { endpoint, bucket: process.env.R2_PUBLIC_BUCKET || "lah-public-media", accessKeyId, secretAccessKey };
}

async function send(config: R2Config, url: string, init: RequestInit, timeoutMs: number, ok: (status: number) => boolean) {
  // No built-in retries: aws4fetch would back off on 5xx past our timeout. Failed names are retried by
  // the next save or the daily reconcile.
  const client = new AwsClient({ accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey, service: "s3", region: "auto", retries: 0 });
  let response: Response;
  try {
    response = await client.fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new R2Error(0);
  }
  if (!ok(response.status)) {
    await response.body?.cancel().catch(() => {});
    throw new R2Error(response.status);
  }
  return response;
}

const objectUrl = (config: R2Config, name: string) => `${config.endpoint}/${config.bucket}/${encodeURIComponent(name)}`;

export async function putObject(config: R2Config, name: string, data: Buffer, contentType: string, cacheControl: string): Promise<void> {
  const response = await send(config, objectUrl(config, name), {
    method: "PUT", body: new Uint8Array(data), headers: { "content-type": contentType, "cache-control": cacheControl },
  }, 30000, status => status >= 200 && status < 300);
  await response.body?.cancel().catch(() => {});
}

// A missing object already satisfies "deleted".
export async function deleteObject(config: R2Config, name: string): Promise<void> {
  const response = await send(config, objectUrl(config, name), { method: "DELETE" }, 15000,
    status => (status >= 200 && status < 300) || status === 404);
  await response.body?.cancel().catch(() => {});
}

// ListObjectsV2, following continuation tokens. Keys are UUID.ext, so a <Key> regex is sufficient.
export async function listObjects(config: R2Config): Promise<string[]> {
  const names: string[] = [];
  let token: string | null = null;
  do {
    const query = `list-type=2&max-keys=1000${token ? `&continuation-token=${encodeURIComponent(token)}` : ""}`;
    const response = await send(config, `${config.endpoint}/${config.bucket}?${query}`, { method: "GET" }, 15000, status => status === 200);
    const xml = await response.text().catch(() => { throw new R2Error(0); });
    // A body that is not a ListBucketResult, or a truncated page without a token, must not read as
    // "bucket listed": reconcile would re-download every tracked object from Supabase.
    if (!xml.includes("<ListBucketResult")) throw new R2Error(0);
    for (const match of xml.matchAll(/<Key>([^<]+)<\/Key>/g)) names.push(match[1]);
    const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml);
    const next = xml.match(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/)?.[1] ?? null;
    if (truncated && (!next || next === token)) throw new R2Error(0);
    token = truncated ? next : null;
  } while (token);
  return names;
}
