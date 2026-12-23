import { expandSearchQuery } from "./ollamaService";
import { env } from "../config/env";
import { logger } from "../utils/logger";

/**
 * AI query expansion, run off the request path. The local model needs
 * seconds per query on a CPU, so the first search answers at once with
 * status "pending" and starts the expansion; the page asks again and gets
 * results that include the model's terms. Expansions are cached by query.
 */
export interface QueryExpansion {
  status: "pending" | "ready" | "failed";
  terms: string[];
}

const CACHE_LIMIT = 500;
const READY_TTL_MS = 24 * 60 * 60 * 1000;
const FAILED_TTL_MS = 5 * 60 * 1000;

const cache = new Map<string, QueryExpansion & { at: number }>();
// One at a time: the model runs on the CPU, and parallel requests only queue.
let queue: Promise<void> = Promise.resolve();

function fresh(entry: (QueryExpansion & { at: number }) | undefined): entry is QueryExpansion & { at: number } {
  if (!entry) return false;
  if (entry.status === "pending") return true;
  return Date.now() - entry.at < (entry.status === "ready" ? READY_TTL_MS : FAILED_TTL_MS);
}

/** The cached expansion of a query, without starting one. */
export function peekQueryExpansion(query: string): QueryExpansion | undefined {
  const entry = cache.get(query);
  return fresh(entry) ? { status: entry.status, terms: entry.terms } : undefined;
}

/** The cached expansion of a query, starting one if there is none. */
export function requestQueryExpansion(query: string): QueryExpansion | undefined {
  if (!env.ollamaEnabled) return undefined;
  const cached = peekQueryExpansion(query);
  if (cached) return cached;
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
  const entry: QueryExpansion & { at: number } = { status: "pending", terms: [], at: Date.now() };
  cache.set(query, entry);
  queue = queue.then(async () => {
    const started = Date.now();
    const terms = await expandSearchQuery(query).catch(() => null);
    entry.status = terms ? "ready" : "failed";
    entry.terms = terms ?? [];
    entry.at = Date.now();
    logger.info({ query, terms: entry.terms, ms: entry.at - started }, terms ? "search query expanded by local AI" : "search query expansion failed");
  });
  return { status: "pending", terms: [] };
}

/** Test hook. */
export function clearQueryExpansions(): void {
  cache.clear();
}
