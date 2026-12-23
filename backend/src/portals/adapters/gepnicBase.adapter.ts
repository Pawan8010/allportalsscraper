import axios, { AxiosInstance } from "axios";
import pLimit from "p-limit";
import { PortalAdapter, PortalAvailability, PortalTender, ScrapeOptions } from "../portal.types";
import { withRetry } from "../../utils/retry";
import { logger } from "../../utils/logger";
import { env } from "../../config/env";
import { GepnicListRow, mapGepnicDetail, mapGepnicRow, TenderDetail } from "./gepnicApiParser";
import { PRIORITY_BUYER_PATTERN } from "../../config/businessProfile";

/**
 * Shared adapter for every portal built on NIC's GePNIC engine.
 *
 * GePNIC 2.x replaced the server-rendered pages with a Vue app backed by a
 * public JSON service. Two of its endpoints need no login and no CAPTCHA:
 *   - activesearch/get-org-list-active: every organisation on the portal
 *   - home/front-end-latest-active-tenders-orgwise: one organisation's open
 *     tenders, newest first, paged, with a true total. It is keyed by the
 *     organisation's *name* (an id returns an empty 200).
 * The portal's search pages and document downloads do require a CAPTCHA.
 * This adapter never calls those.
 */

export interface GepnicAdapterConfig {
  key: string;
  name: string;
  baseUrl: string; // e.g. "https://eprocure.gov.in/eprocure/app"
  stateOrScope?: string;
}

const SERVICE = "/nggepnic_home_service";
const ORG_LIST = "/activesearch/get-org-list-active";
const ORG_TENDERS = "/home/front-end-latest-active-tenders-orgwise";
const TENDER_DETAILS = "/home/tender-details";
// The service rejects anything except 10, 20, 30 or 50.
const PAGE_SIZE = 50;
// An incremental run re-reads this much history so a missed hour is recovered.
const INCREMENTAL_LOOKBACK_MS = 48 * 60 * 60 * 1000;

interface OrgPage {
  rows: GepnicListRow[];
  total: number;
}

/**
 * Defence, police and home-affairs buyers first, so their tenders are stored
 * in the first minute of a sweep. The order is otherwise unchanged.
 */
export function prioritiseOrganisations(orgs: string[]): string[] {
  return [...orgs.filter((org) => PRIORITY_BUYER_PATTERN.test(org)), ...orgs.filter((org) => !PRIORITY_BUYER_PATTERN.test(org))];
}

/**
 * A limited run reads organisations from across the alphabet. The first few
 * alphabetically ("15th Finance Commission", ...) rarely have open tenders,
 * which made a short check of a busy portal report nothing.
 */
export function sampleEvenly<T>(items: T[], count: number): T[] {
  if (count >= items.length) return items;
  return Array.from({ length: count }, (_, i) => items[Math.floor((i * items.length) / count)]);
}

export function makeGepnicAdapter(config: GepnicAdapterConfig): PortalAdapter {
  const origin = new URL(config.baseUrl).origin;
  const client: AxiosInstance = axios.create({
    baseURL: `${origin}${SERVICE}`,
    timeout: env.portalTimeoutMs,
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; RRPGroupsTenderBot/1.0; +https://example.invalid/bot)",
      Accept: "application/json, text/plain, */*",
      "Content-Type": "application/json",
    },
  });

  function post<T>(path: string, body: unknown): Promise<T> {
    return withRetry(async () => (await client.post<T>(path, body)).data, {
      retries: env.portalMaxRetries,
      baseDelayMs: 1000,
      onRetry: (attempt, err) => logger.warn({ portal: config.key, path, attempt, err: String(err) }, "gepnic retry"),
    });
  }

  async function fetchOrganisations(): Promise<string[]> {
    const data = await post<{ dropdownList?: { stringValue?: string }[] }>(ORG_LIST, {});
    const names = (data?.dropdownList ?? []).map((item) => item.stringValue?.trim() ?? "").filter(Boolean);
    return [...new Set(names)];
  }

  async function fetchOrgPage(org: string, offset: number): Promise<OrgPage> {
    // An organisation with no open tenders answers 200 with an empty body.
    const data = await post<{ frontEndLatestActiveTendersList?: GepnicListRow[]; tendersCount?: number } | "">(ORG_TENDERS, {
      limit: PAGE_SIZE,
      offset,
      isCountRequest: true,
      org,
    });
    if (!data) return { rows: [], total: 0 };
    return { rows: data.frontEndLatestActiveTendersList ?? [], total: Number(data.tendersCount ?? 0) };
  }

  async function crawl(options: ScrapeOptions, publishedAfter?: number): Promise<PortalTender[]> {
    const allOrgs = await fetchOrganisations();
    if (allOrgs.length === 0) throw new Error(`${config.name} returned no organisations`);
    const orgs = prioritiseOrganisations(options.maxPages ? sampleEvenly(allOrgs, options.maxPages) : allOrgs);

    const all: PortalTender[] = [];
    const seen = new Set<string>();
    let pagesScanned = 0;
    let statedTotal = 0;
    let failedOrgs = 0;
    const limit = pLimit(Math.max(1, env.gepnicOrgConcurrency));

    async function crawlOrg(org: string): Promise<void> {
      // The portal orders tenders with equal dates differently on every page,
      // so consecutive pages repeat some rows and silently omit others. Pages
      // that straddle the first pass's boundaries recover the omitted ones.
      const orgIds = new Set<string>();
      for (const start of [0, PAGE_SIZE / 2, PAGE_SIZE / 5]) {
        const total = await crawlPass(org, start, orgIds);
        // A third pass over a large organisation finds almost nothing new; the
        // next sweep picks up stragglers.
        const enough = start === 0 ? total : total * 0.98;
        if (publishedAfter || total <= PAGE_SIZE || orgIds.size >= enough) return;
      }
    }

    async function crawlPass(org: string, start: number, orgIds: Set<string>): Promise<number> {
      let orgTotal = 0;
      for (let offset = start; !options.signal?.aborted; offset += PAGE_SIZE) {
        if (env.portalRequestDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, env.portalRequestDelayMs));
        const { rows, total } = await fetchOrgPage(org, offset);
        orgTotal = total;
        if (offset === 0) statedTotal += total;

        const fresh: PortalTender[] = [];
        let reachedKnown = false;
        for (const row of rows) {
          const tender = mapGepnicRow(row, config.key, origin, config.stateOrScope);
          if (!tender) continue;
          orgIds.add(tender.tenderId);
          if (publishedAfter && tender.publishedDate && Date.parse(tender.publishedDate) < publishedAfter) {
            reachedKnown = true;
            continue;
          }
          if (seen.has(tender.tenderId)) continue;
          seen.add(tender.tenderId);
          fresh.push(tender);
        }
        all.push(...fresh);
        if (fresh.length) await options.onBatch?.(fresh);
        pagesScanned += 1;
        // An incremental run deliberately reads a subset, so reporting the
        // portal total there would make coverage look permanently incomplete.
        options.onProgress?.({ pagesScanned, tendersFound: all.length, statedTotal: publishedAfter ? undefined : statedTotal });
        if (reachedKnown || rows.length < PAGE_SIZE || offset + PAGE_SIZE >= total) break;
      }
      return orgTotal;
    }

    await Promise.all(
      orgs.map((org) =>
        limit(async () => {
          if (options.signal?.aborted) return;
          try {
            await crawlOrg(org);
          } catch (err) {
            failedOrgs += 1;
            logger.error({ portal: config.key, org, err: String(err) }, "gepnic organisation failed, skipping");
          }
        })
      )
    );

    // Never report an outage as a successful run that found nothing.
    if (failedOrgs === orgs.length) throw new Error(`All ${orgs.length} organisation requests failed on ${config.name}`);
    logger.info({ portal: config.key, orgs: orgs.length, failedOrgs, count: all.length, statedTotal }, "gepnic scrape complete");
    return all;
  }

  return {
    key: config.key,
    name: config.name,
    baseUrl: config.baseUrl,
    supportsFullScrape: true,
    supportsIncrementalScrape: true,

    async checkAvailability(): Promise<PortalAvailability> {
      try {
        await client.get("/home/getToken");
        return { available: true };
      } catch (err) {
        const status = axios.isAxiosError(err) ? err.response?.status : undefined;
        return { available: false, reason: status ? "blocked" : "unreachable", detail: String(err) };
      }
    },

    scrapeAll: (options) => crawl(options),
    scrapeNew: (options) => crawl(options, Date.now() - INCREMENTAL_LOOKBACK_MS),

    async fetchDetail(sourceRef: string): Promise<TenderDetail> {
      return mapGepnicDetail(await post(TENDER_DETAILS, { workItemId: sourceRef }));
    },
  };
}
