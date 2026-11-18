// Private, process-local cache: callers MUST check current publication/Ready
// state before every read. This is never an authorization cache.
export class MediaCache<T> {
  private entries = new Map<string, { value: T; bytes: number; expires: number }>();
  private pending = new Map<string, Promise<T>>();
  private bytes = 0;
  constructor(
    private readonly maxEntries: number,
    private readonly maxBytes: number,
    private readonly ttlMs: number,
    private readonly now = Date.now,
  ) {}

  async read(key: string, load: () => Promise<T>, sizeOf: (value: T) => number): Promise<T> {
    const cached = this.entries.get(key);
    if (cached && cached.expires > this.now()) {
      this.entries.delete(key);
      this.entries.set(key, cached);
      return cached.value;
    }
    if (cached) this.remove(key);
    const pending = this.pending.get(key);
    if (pending) return pending;
    // Also bound pending keys. Overflow requests still work without retention.
    if (this.pending.size >= this.maxEntries) return load();
    const expires = this.now() + this.ttlMs;
    const request = Promise.resolve().then(load).then(value => {
      const bytes = sizeOf(value);
      if (expires > this.now() && bytes > 0 && bytes <= this.maxBytes) {
        for (const [name, entry] of this.entries) if (entry.expires <= this.now()) this.remove(name);
        while (this.entries.size >= this.maxEntries || this.bytes + bytes > this.maxBytes) {
          this.remove(this.entries.keys().next().value!);
        }
        this.entries.set(key, { value, bytes, expires });
        this.bytes += bytes;
      }
      return value;
    }).finally(() => this.pending.delete(key));
    this.pending.set(key, request);
    return request;
  }

  private remove(key: string) {
    const entry = this.entries.get(key);
    if (entry) { this.bytes -= entry.bytes; this.entries.delete(key); }
  }
}
