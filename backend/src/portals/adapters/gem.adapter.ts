import axios from "axios";
import pLimit from "p-limit";
import { PortalAdapter, PortalAvailability, PortalTender, ScrapeOptions } from "../portal.types";
import { mapGemBidPage } from "./gemApiParser";
import { withRetry } from "../../utils/retry";
import { logger } from "../../utils/logger";
import { env } from "../../config/env";

/**
 * GeM (Government e-Marketplace) adapter.
 *
 * gem.gov.in itself is an Angular SPA shell, but its bid listing at
 * bidplus.gem.gov.in/all-bids is backed by a plain JSON endpoint,
 * /all-bids-data, the page's own client-side script POSTs to on load and on
 * every pagination click -- gated by a short-lived CSRF token embedded in
 * the listing page's HTML, not a login. Calling that endpoint directly
 * (confirmed live: it returns real Solr-style bid documents, numFound in
 * the tens of thousands) avoids driving a full headless browser entirely --
 * no Playwright, no per-page render cost, and pages can be fetched with
 * real concurrency instead of one browser click at a time.
 */

const GEM_HOME = "https://gem.gov.in/";
const LISTING_URL = "https://bidplus.gem.gov.in/all-bids";
const DATA_URL = "https://bidplus.gem.gov.in/all-bids-data";
const PAGE_SIZE = 10;
const INCREMENTAL_LOOKBACK_MS = 24 * 60 * 60 * 1000;
// GeM publishes thousands of bids a day; the daily full sweep covers the rest.
const INCREMENTAL_MAX_PAGES = 300;
// Empty: send the HTTP library's default, which GeM serves (see env.ts).
const userAgent = (): Record<string, string> => (env.gemUserAgent ? { "User-Agent": env.gemUserAgent } : {});

async function isJsShellOnly(): Promise<boolean> {
  try {
    const res = await axios.get(GEM_HOME, { timeout: env.portalTimeoutMs, validateStatus: () => true });
    const body: string = res.data ?? "";
    const textLength = body.replace(/<[^>]+>/g, "").trim().length;
    return textLength < 200;
  } catch {
    return true;
  }
}

function cookiesFromSetCookie(setCookie: string[] | undefined): string {
  if (!setCookie) return "";
  return setCookie.map((c) => c.split(";")[0].trim()).join("; ");
}

interface GemSession {
  csrf: string;
  cookie: string;
}

async function fetchSession(): Promise<GemSession> {
  // GeM's front end intermittently drops connections or serves a page without
  // the token; a later attempt normally succeeds.
  return withRetry(readSession, {
    retries: env.portalMaxRetries,
    baseDelayMs: 1500,
    onRetry: (attempt, err) => logger.warn({ portal: "gem", attempt, err: String(err) }, "gem session retry"),
  });
}

async function readSession(): Promise<GemSession> {
  const res = await axios.get(LISTING_URL, {
    timeout: env.portalTimeoutMs,
    validateStatus: (s) => s < 500,
    headers: { ...userAgent(), Accept: "text/html,application/xhtml+xml" },
  });
  if (res.status >= 400) {
    throw Object.assign(new Error(`HTTP ${res.status} on GeM all-bids page`), { status: res.status });
  }
  const html: string = res.data ?? "";
  const match = html.match(/csrf_bd_gem_nk['"]?\s*[:=]\s*['"]([^'"]+)/);
  if (!match) throw new Error("Unable to read GeM CSRF token from all-bids page");
  return { csrf: match[1], cookie: cookiesFromSetCookie(res.headers["set-cookie"] as string[] | undefined) };
}

type GemSort = "Bid-End-Date-Oldest" | "Bid-Start-Date-Latest";

function buildPayload(page: number, sort: GemSort, search = "") {
  const data: Record<string, unknown> = {
    param: { searchBid: search, searchType: "fullText" },
    filter: {
      bidStatusType: "ongoing_bids",
      byType: "all",
      highBidValue: "",
      byEndDate: { from: "", to: "" },
      sort,
    },
  };
  if (page > 1) data.page = page;
  return data;
}

interface GemPageResult {
  numFound: number;
  docs: unknown[];
}

async function fetchPage(session: GemSession, page: number, sort: GemSort = "Bid-End-Date-Oldest", search = ""): Promise<GemPageResult> {
  const body = new URLSearchParams({
    payload: JSON.stringify(buildPayload(page, sort, search)),
    csrf_bd_gem_nk: session.csrf,
  });

  return withRetry(
    async () => {
      const res = await axios.post(DATA_URL, body.toString(), {
        timeout: env.portalTimeoutMs,
        validateStatus: (s) => s < 500,
        headers: {
          ...userAgent(),
          Accept: "application/json, text/javascript, */*; q=0.01",
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          Origin: "https://bidplus.gem.gov.in",
          Referer: LISTING_URL,
          "X-Requested-With": "XMLHttpRequest",
          Cookie: session.cookie,
        },
      });

      // A page/filter combination with no matches answers 404 with a "No
      // data found" body -- that is an empty result, not a failure.
      if (res.status === 404 && /no data found/i.test(String(res.data))) {
        return { numFound: 0, docs: [] };
      }
      if (res.status >= 400) {
        throw Object.assign(new Error(`HTTP ${res.status} from GeM data page ${page}`), { status: res.status });
      }
      const json = typeof res.data === "string" ? JSON.parse(res.data) : res.data;
      if (json.code === 404) return { numFound: 0, docs: [] };
      if (json.code !== 200) throw new Error(`GeM rejected page ${page}: ${json.message ?? "unknown error"}`);
      return { numFound: Number(json.response.response.numFound || 0), docs: json.response.response.docs ?? [] };
    },
    {
      retries: env.portalMaxRetries,
      baseDelayMs: 1000,
      onRetry: (attempt, err) => logger.warn({ portal: "gem", page, attempt, err: String(err) }, "gem API retry"),
    }
  );
}

/**
 * Runs GeM's own search for each product term, so bids for what this team
 * sells arrive within a minute instead of somewhere in a 5,000-page sweep.
 * Each term usually matches tens to a few hundred live bids.
 */
async function sweepKeywords(session: GemSession, options: ScrapeOptions, seen: Set<string>): Promise<PortalTender[]> {
  const keywords = options.priorityKeywords ?? [];
  if (keywords.length === 0) return [];
  const limit = pLimit(Math.max(1, env.gemApiConcurrency));
  const found: PortalTender[] = [];
  let pagesScanned = 0;

  const keep = async (docs: unknown[]) => {
    const fresh = mapGemBidPage(docs).filter((t) => (seen.has(t.tenderId) ? false : (seen.add(t.tenderId), true)));
    found.push(...fresh);
    pagesScanned += 1;
    if (fresh.length) await options.onBatch?.(fresh);
    options.onProgress?.({ pagesScanned, tendersFound: found.length });
  };

  await Promise.all(
    keywords.map((keyword) =>
      limit(async () => {
        if (options.signal?.aborted) return;
        try {
          const first = await fetchPage(session, 1, "Bid-Start-Date-Latest", keyword);
          await keep(first.docs);
          const pages = Math.min(Math.ceil(first.numFound / PAGE_SIZE), env.gemKeywordMaxPages);
          for (let page = 2; page <= pages && !options.signal?.aborted; page += 1) {
            if (env.gemApiRequestDelayMs > 0) await new Promise((r) => setTimeout(r, env.gemApiRequestDelayMs));
            await keep((await fetchPage(session, page, "Bid-Start-Date-Latest", keyword)).docs);
          }
        } catch (err) {
          logger.warn({ portal: "gem", keyword, err: String(err) }, "gem keyword search failed, continuing");
        }
      })
    )
  );
  logger.info({ portal: "gem", keywords: keywords.length, bids: found.length }, "gem priority keyword sweep complete");
  return found;
}

export const gemAdapter: PortalAdapter = {
  key: "gem",
  name: "Government e-Marketplace",
  baseUrl: "https://gem.gov.in",
  supportsFullScrape: true,
  supportsIncrementalScrape: true,

  async checkAvailability(): Promise<PortalAvailability> {
    const jsOnly = await isJsShellOnly();
    if (!jsOnly) return { available: true };
    try {
      await fetchSession();
      return { available: true };
    } catch (err) {
      return {
        available: false,
        reason: "unreachable",
        detail: `gem.gov.in is a JS-rendered shell and the bidplus.gem.gov.in API session could not be established: ${String(err)}`,
      };
    }
  },

  async scrapeAll(options: ScrapeOptions): Promise<PortalTender[]> {
    const availability = await this.checkAvailability();
    if (!availability.available) {
      // Thrown, not returned as an empty list: "0 tenders, success" would hide it.
      throw new Error(availability.detail ?? "GeM is unavailable");
    }

    const session = await fetchSession();
    const seen = new Set<string>();
    // Relevant bids first; the complete listing below fills in the rest.
    const prioritised = await sweepKeywords(session, options, seen);
    const first = await fetchPage(session, 1);
    const maxAvailablePages = Math.max(1, Math.ceil(first.numFound / PAGE_SIZE));
    // "Full" means full: GeM alone reports 48,000+ live bids (4,800+ pages),
    // but a default cap here silently meant "Scrape All" never actually
    // reached more than the newest ~500 -- confirmed live 29 Jul 2026 (a
    // "successful" full sweep repeatedly re-fetched the same 50 pages,
    // 0 new inserts every time). Matches how every GePNIC-family adapter
    // already behaves (unbounded by default, options.maxPages only used to
    // deliberately narrow a run). The existing gemApiRequestDelayMs/
    // gemApiConcurrency throttling is what keeps this respectful of GeM's
    // public API, not an artificial page ceiling that defeats the point of
    // a full sweep. scrapeNew() below handles the hourly incremental check.
    const maxPages = Math.min(options.maxPages ?? maxAvailablePages, maxAvailablePages);

    const unseen = (tenders: PortalTender[]) => tenders.filter((t) => (seen.has(t.tenderId) ? false : (seen.add(t.tenderId), true)));
    const all: PortalTender[] = [...prioritised, ...unseen(mapGemBidPage(first.docs))];
    await options.onBatch?.(all.slice(prioritised.length));
    options.onProgress?.({ pagesScanned: 1, tendersFound: all.length, statedTotal: first.numFound });

    if (maxPages > 1) {
      const limit = pLimit(Math.max(1, env.gemApiConcurrency));
      let pagesScanned = 1;
      // Pages complete out of order under concurrency, so progress tracks a
      // running total via this counter rather than all.length -- all itself
      // is only appended to after every page settles, so reading its length
      // mid-sweep would under-report for the whole run.
      let tendersFound = all.length;
      const remaining = Array.from({ length: maxPages - 1 }, (_, i) => i + 2);

      const pageResults = await Promise.all(
        remaining.map((page) =>
          limit(async () => {
            if (options.signal?.aborted) return [];
            if (env.gemApiRequestDelayMs > 0) {
              await new Promise((r) => setTimeout(r, env.gemApiRequestDelayMs));
            }
            try {
              const result = await fetchPage(session, page);
              pagesScanned += 1;
              const mapped = unseen(mapGemBidPage(result.docs));
              await options.onBatch?.(mapped);
              tendersFound += mapped.length;
              options.onProgress?.({ pagesScanned, tendersFound });
              return mapped;
            } catch (err) {
              logger.error({ portal: "gem", page, err: String(err) }, "gem page failed, skipping");
              return [];
            }
          })
        )
      );

      for (const pageTenders of pageResults) all.push(...pageTenders);
    }

    logger.info({ portal: "gem", count: all.length, statedTotal: first.numFound }, "gem scrape complete");
    return all;
  },

  async scrapeNew(options: ScrapeOptions): Promise<PortalTender[]> {
    const session = await fetchSession();
    const seen = new Set<string>();
    // Every live bid for a product term, however old, then the newest bids.
    const all: PortalTender[] = await sweepKeywords(session, options, seen);
    const publishedAfter = Date.now() - INCREMENTAL_LOOKBACK_MS;
    const maxPages = options.maxPages ?? INCREMENTAL_MAX_PAGES;
    for (let page = 1; page <= maxPages && !options.signal?.aborted; page += 1) {
      const { docs } = await fetchPage(session, page, "Bid-Start-Date-Latest");
      const mapped = mapGemBidPage(docs);
      if (mapped.length === 0) break;
      const recent = mapped.filter((t) => !t.publishedDate || Date.parse(t.publishedDate) >= publishedAfter);
      const fresh = recent.filter((t) => (seen.has(t.tenderId) ? false : (seen.add(t.tenderId), true)));
      all.push(...fresh);
      if (fresh.length) await options.onBatch?.(fresh);
      options.onProgress?.({ pagesScanned: page, tendersFound: all.length });
      if (recent.length === 0) break;
      if (env.gemApiRequestDelayMs > 0) await new Promise((r) => setTimeout(r, env.gemApiRequestDelayMs));
    }
    return all;
  },
};
