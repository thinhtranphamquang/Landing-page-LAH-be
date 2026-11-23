import axios from 'axios';

// Paid PDFs live in a PRIVATE bucket with no anon policy. Only the backend can sign them, using the
// service-role key (backend env only, never Vite). Signed URLs are short-lived capabilities.
export const STORE_FILES_BUCKET = 'lah-store-files';
export const STORE_FILE_NAME = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.pdf$/;

export function storeStorageConfig() {
  const url = process.env.SUPABASE_URL?.replace(/\/$/, '');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Store file storage unavailable');
  return { base: `${url}/storage/v1`, headers: { apikey: key, Authorization: `Bearer ${key}` } };
}

export async function signStoreFile(name: string, seconds: number): Promise<string> {
  if (!STORE_FILE_NAME.test(name)) throw new Error('Invalid store file');
  const config = storeStorageConfig();
  const { data } = await axios.post(`${config.base}/object/sign/${STORE_FILES_BUCKET}/${name}`, { expiresIn: seconds },
    { headers: config.headers, timeout: 10000, maxRedirects: 0 });
  if (typeof data?.signedURL !== 'string' || !data.signedURL.startsWith('/object/')) throw new Error('Invalid storage response');
  return config.base + data.signedURL;
}
