import type { ChainConfig } from "./config.js";

// A thin client for a Blockfrost-compatible API, used by the indexer, and the
// rules of the browser-facing chain proxy.

export class ChainError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export type Fetch = typeof fetch;

export class Chain {
  constructor(
    readonly config: ChainConfig,
    private readonly fetchImpl: Fetch = fetch,
  ) {}

  async get<T = unknown>(path: string): Promise<T> {
    const res = await this.fetchImpl(`${this.config.baseUrl}/${path.replace(/^\//, "")}`, {
      headers: this.config.headers,
    });
    if (!res.ok) throw new ChainError(`GET ${path.split("?")[0]}: HTTP ${res.status}`, res.status);
    return (await res.json()) as T;
  }

  /** GET, with 404 as null. */
  async find<T = unknown>(path: string): Promise<T | null> {
    try {
      return await this.get<T>(path);
    } catch (err) {
      if (err instanceof ChainError && err.status === 404) return null;
      throw err;
    }
  }

  /** Every page of a paginated list (Blockfrost `count` / `page`). */
  async all<T>(path: string, maxPages = 50): Promise<T[]> {
    const out: T[] = [];
    const sep = path.includes("?") ? "&" : "?";
    for (let page = 1; page <= maxPages; page++) {
      const items = (await this.find<T[]>(`${path}${sep}count=100&page=${page}`)) ?? [];
      out.push(...items);
      if (items.length < 100) break;
    }
    return out;
  }
}

/**
 * The paths the browser may reach through the chain proxy: the reads and the
 * submit/evaluate calls MeshJS's Blockfrost provider makes. Everything else
 * (account and pool management, metadata, network-wide lists) is refused, so
 * the key behind the proxy cannot be used as a general Blockfrost key.
 */
const ALLOWED = [
  /^addresses\/[a-z0-9_]+(\/utxos(\/[a-z0-9]+)?|\/transactions)?$/,
  /^txs\/[0-9a-f]{64}(\/utxos|\/redeemers|\/metadata)?$/,
  /^assets\/[0-9a-f]+(\/addresses|\/transactions)?$/,
  /^scripts\/[0-9a-f]{56}(\/cbor|\/json)?$/,
  /^scripts\/datum\/[0-9a-f]{64}(\/cbor)?$/,
  /^blocks\/latest$/,
  /^blocks\/[0-9a-f]{64}$/,
  /^epochs\/latest(\/parameters)?$/,
  /^genesis$/,
  /^accounts\/[a-z0-9_]+(\/addresses)?$/,
  /^tx\/submit$/,
  /^utils\/txs\/evaluate(\/utxos)?$/,
];

export function proxyAllowed(path: string): boolean {
  return ALLOWED.some((re) => re.test(path));
}
