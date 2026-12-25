import pLimit from "p-limit";
import { prisma, withDbRetry } from "./prisma";
import { PORTAL_REGISTRY, getPortalEntry, getEnabledPortals } from "../portals/portalRegistry";
import { PortalTender, ScrapeOptions } from "../portals/portal.types";
import { computeContentHash } from "../utils/hash";
import { classifyRelevance } from "../utils/relevance";
import { logger } from "../utils/logger";
import { env } from "../config/env";
import { runAlertCycle } from "./alertService";
import { PRIORITY_SEARCH_TERMS, mergeSearchTerms } from "../config/businessProfile";

/** The built-in product terms plus every keyword someone has an alert for. */
export async function loadPriorityKeywords(): Promise<string[]> {
  // Never a reason to fail a scrape: without saved keywords the built-in list still applies.
  let saved: string[][] = [];
  try {
    const subscriptions = await prisma.alertSubscription.findMany({ where: { active: true }, select: { keywords: true } });
    saved = subscriptions.map((s) => s.keywords);
  } catch (err) {
    logger.warn({ err: String(err) }, "alert keywords unavailable, using the built-in priority list");
  }
  return mergeSearchTerms(PRIORITY_SEARCH_TERMS, ...saved);
}

type Mode = "full" | "incremental";

// Per-portal lock so two callers can never scrape the same portal at once.
const runningPortals = new Set<string>();

// In-memory progress for runs that are still in flight (persisted counters
// live on the ScrapeRun row; this just gives live polling something to read
// without hammering the DB on every progress tick).
const liveProgress = new Map<string, { pagesScanned: number; tendersFound: number }>();

export interface ScrapePortalResult {
  runId: string;
  portal: string;
  status: "success" | "partial" | "failed" | "skipped";
  reason?: string;
}

/**
 * Any ScrapeRun still marked "running" when this process starts belongs to
 * a previous process that died or got restarted mid-scrape -- the
 * in-memory `runningPortals` lock that would normally block/track it is
 * gone along with that process, so the row is orphaned and would otherwise
 * sit at "running" forever, inflating "currently active" counts in the UI.
 * Call once at startup, before the scheduler (or anything else) can start
 * a new run.
 */
export async function reconcileOrphanedRuns(): Promise<number> {
  const result = await prisma.scrapeRun.updateMany({
    where: { status: "running" },
    data: {
      status: "failed",
      errorMessage: "Interrupted: the backend process restarted while this run was in progress.",
      finishedAt: new Date(),
    },
  });
  if (result.count > 0) {
    logger.warn({ count: result.count }, "reconciled orphaned scrape runs left 'running' by a previous process");
  }
  return result.count;
}

/**
 * Re-tags stored tenders whose relevance differs under the current rules.
 * Run at startup, so a rule change applies to old rows without a manual step.
 * Only changed rows are written, so a routine restart costs one read pass.
 */
export async function reclassifyStoredTenders(): Promise<{ checked: number; changed: number }> {
  const PAGE = 5_000;
  let cursor: string | undefined;
  let checked = 0;
  let changed = 0;
  for (;;) {
    const rows = await prisma.tender.findMany({
      select: { id: true, title: true, category: true, organisation: true, department: true, relevance: true },
      orderBy: { id: "asc" },
      take: PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const moves = new Map<string, string[]>();
    for (const row of rows) {
      const relevance = classifyRelevance(row);
      if (relevance !== row.relevance) moves.set(relevance, [...(moves.get(relevance) ?? []), row.id]);
    }
    for (const [relevance, ids] of moves) {
      await prisma.tender.updateMany({ where: { id: { in: ids } }, data: { relevance } });
      changed += ids.length;
    }
    checked += rows.length;
    if (rows.length < PAGE) break;
    cursor = rows[rows.length - 1].id;
  }
  if (changed > 0) logger.info({ checked, changed }, "re-tagged tender relevance under current rules");
  return { checked, changed };
}

function tenderToFields(t: PortalTender, portalName: string) {
  const organisation = t.organisation ?? null;
  const department = t.department ?? null;
  const category = t.category ?? null;
  return {
    portal: t.portal,
    portalName,
    tenderId: t.tenderId,
    title: t.title,
    organisation,
    department,
    location: t.location ?? null,
    state: t.state ?? null,
    category,
    description: t.description ?? null,
    eligibilityCriteria: t.eligibilityCriteria ?? null,
    technicalSpecifications: t.technicalSpecifications ?? null,
    requiredDocuments: t.requiredDocuments ?? [],
    // Computed once at scrape time so it's included in what
    // computeContentHash() hashes and what gets upserted -- every future
    // scrape classifies automatically, no separate batch step needed.
    relevance: classifyRelevance({ title: t.title, category, organisation, department }),
    estimatedValue: t.estimatedValue ?? null,
    emdAmount: t.emdAmount ?? null,
    tenderFee: t.tenderFee ?? null,
    publishedDate: t.publishedDate ? new Date(t.publishedDate) : null,
    closingDate: t.closingDate ? new Date(t.closingDate) : null,
    openingDate: t.openingDate ? new Date(t.openingDate) : null,
    status: t.status ?? null,
    tenderURL: t.tenderURL,
    documentURL: t.documentURL ?? null,
    sourceRef: t.sourceRef ?? null,
    sourceUrl: t.tenderURL,
    sourceUpdatedAt: t.sourceUpdatedAt ? new Date(t.sourceUpdatedAt) : null,
  };
}

export interface UpsertCounts {
  inserted: number;
  updated: number;
  skipped: number;
  failed: number;
}

const UPSERT_CHUNK = 200;
const PROGRESS_INTERVAL_MS = 2_000;

/** Drops empty values so a list re-scrape never erases details fetched later. */
function presentFields(fields: ReturnType<typeof tenderToFields>) {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== null && !(Array.isArray(value) && value.length === 0))
  );
}

/**
 * Writes tenders in chunks: one lookup for existing rows, one for tombstones,
 * then a bulk insert and a bulk "still listed" touch. Only rows whose content
 * changed cost an individual update.
 */
export async function upsertTenders(tenders: PortalTender[], portalName: string, runId: string): Promise<UpsertCounts> {
  const totals: UpsertCounts = { inserted: 0, updated: 0, skipped: 0, failed: 0 };
  const unique = [...new Map(tenders.map((t) => [`${t.portal}:${t.tenderId}`, t])).values()];
  const limit = pLimit(Math.max(1, env.databaseWriteConcurrency));

  for (let start = 0; start < unique.length; start += UPSERT_CHUNK) {
    const chunk = unique.slice(start, start + UPSERT_CHUNK);
    const now = new Date();
    try {
      const keys = { portal: { in: [...new Set(chunk.map((t) => t.portal))] }, tenderId: { in: chunk.map((t) => t.tenderId) } };
      const [existingRows, tombstones] = await withDbRetry(() =>
        Promise.all([
          prisma.tender.findMany({ where: keys, select: { id: true, portal: true, tenderId: true, contentHash: true, closingDate: true } }),
          prisma.expiredTender.findMany({ where: keys, select: { portal: true, tenderId: true } }),
        ])
      );
      const existing = new Map(existingRows.map((row) => [`${row.portal}:${row.tenderId}`, row]));
      const suppressed = new Set(tombstones.map((row) => `${row.portal}:${row.tenderId}`));

      const toCreate: (ReturnType<typeof tenderToFields> & { contentHash: string; lastSeenAt: Date; lastSeenRunId: string })[] = [];
      const toUpdate: { id: string; data: Record<string, unknown> }[] = [];
      const unchangedIds: string[] = [];

      for (const tender of chunk) {
        const key = `${tender.portal}:${tender.tenderId}`;
        const fields = tenderToFields(tender, portalName);
        // sourceRef is an opaque handle and relevance is derived by this
        // platform, so neither is content: a portal reissuing the handle, or a
        // change to the relevance rules, must not make every tender look edited.
        const { sourceRef: _sourceRef, relevance: _relevance, ...content } = fields;
        const contentHash = computeContentHash(content);
        const current = existing.get(key);
        // Portals keep listing a tender for a while after it closes; storing
        // it as new would undo the cleanup job.
        if (suppressed.has(key) || (!current && fields.closingDate && fields.closingDate < now)) {
          totals.skipped += 1;
        } else if (!current) {
          toCreate.push({ ...fields, contentHash, lastSeenAt: now, lastSeenRunId: runId });
        } else if (current.contentHash === contentHash) {
          unchangedIds.push(current.id);
        } else {
          // A new closing date means a corrigendum, so the detail record
          // (value, EMD, documents) is fetched again. Other edits keep it.
          const deadlineMoved = (current.closingDate?.getTime() ?? null) !== (fields.closingDate?.getTime() ?? null);
          toUpdate.push({
            id: current.id,
            data: {
              ...presentFields(fields),
              contentHash,
              lastSeenAt: now,
              lastSeenRunId: runId,
              ...(deadlineMoved ? { detailFetchedAt: null, detailAttempts: 0 } : {}),
            },
          });
        }
      }

      if (toCreate.length > 0) {
        const { count } = await withDbRetry(() => prisma.tender.createMany({ data: toCreate, skipDuplicates: true }));
        totals.inserted += count;
        totals.skipped += toCreate.length - count;
      }
      if (unchangedIds.length > 0) {
        await withDbRetry(() => prisma.tender.updateMany({ where: { id: { in: unchangedIds } }, data: { lastSeenAt: now, lastSeenRunId: runId } }));
        totals.skipped += unchangedIds.length;
      }
      await Promise.all(
        toUpdate.map(({ id, data }) =>
          limit(async () => {
            try {
              await withDbRetry(() => prisma.tender.update({ where: { id }, data }));
              totals.updated += 1;
            } catch (err) {
              totals.failed += 1;
              logger.error({ err: String(err), id }, "tender update failed");
            }
          })
        )
      );
    } catch (err) {
      totals.failed += chunk.length;
      logger.error({ err: String(err), portal: chunk[0]?.portal, size: chunk.length }, "tender chunk failed to persist");
    }
  }
  return totals;
}

export async function scrapePortal(portalKey: string, mode: Mode, maxPages?: number): Promise<ScrapePortalResult> {
  const entry = getPortalEntry(portalKey);
  if (!entry) {
    throw new Error(`Unknown portal key: ${portalKey}`);
  }

  if (!entry.enabled) {
    const run = await prisma.scrapeRun.create({
      data: { portal: portalKey, mode, status: "skipped", errorMessage: "Portal is disabled in the registry." },
    });
    return { runId: run.id, portal: portalKey, status: "skipped", reason: "disabled" };
  }

  // Already-running is a normal, expected condition -- the hourly cron and
  // the startup sweep are frequently mid-scrape when someone clicks "Scrape
  // All" -- so report it as a skip rather than throwing. Throwing here used
  // to surface as a hard "failed" row for perfectly healthy portals.
  if (runningPortals.has(portalKey)) {
    return { runId: "", portal: portalKey, status: "skipped", reason: "already-running" };
  }

  runningPortals.add(portalKey);
  let run: { id: string };
  try {
    run = await prisma.scrapeRun.create({ data: { portal: portalKey, mode, status: "running" } });
  } catch (err) {
    // Without this the portal would stay locked until the next restart.
    runningPortals.delete(portalKey);
    logger.error({ err: String(err), portal: portalKey }, "scrape run could not be recorded");
    return { runId: "", portal: portalKey, status: "failed", reason: String(err) };
  }
  liveProgress.set(run.id, { pagesScanned: 0, tendersFound: 0 });

  try {
    const availability = await entry.adapter.checkAvailability();
    if (!availability.available) {
      await prisma.scrapeRun.update({
        where: { id: run.id },
        data: {
          status: "failed",
          errorMessage: `[${availability.reason}] ${availability.detail}`,
          finishedAt: new Date(),
        },
      });
      return { runId: run.id, portal: portalKey, status: "failed", reason: availability.reason };
    }

    const controller = new AbortController();
    let statedTotal: number | undefined;
    const counts: UpsertCounts = { inserted: 0, updated: 0, skipped: 0, failed: 0 };
    const persisted = new Set<string>();
    // Portals return 10-50 rows a page. Writing them in larger groups costs
    // the same handful of queries once instead of once per page.
    let pending: PortalTender[] = [];
    const flush = async () => {
      const batch = pending;
      pending = [];
      if (batch.length === 0) return;
      const result = await upsertTenders(batch, entry.name, run.id);
      for (const key of Object.keys(counts) as (keyof UpsertCounts)[]) counts[key] += result[key];
    };
    const persist = async (batch: PortalTender[]) => {
      for (const tender of batch) persisted.add(tender.tenderId);
      pending.push(...batch);
      if (pending.length >= UPSERT_CHUNK) await flush();
    };
    let progressSavedAt = 0;
    const options: ScrapeOptions = {
      runId: run.id,
      mode,
      maxPages,
      priorityKeywords: await loadPriorityKeywords(),
      signal: controller.signal,
      onBatch: persist,
      onProgress: (p) => {
        liveProgress.set(run.id, p);
        if (p.statedTotal !== undefined) statedTotal = p.statedTotal;
        // The final counts are written when the run ends.
        if (Date.now() - progressSavedAt < PROGRESS_INTERVAL_MS) return;
        progressSavedAt = Date.now();
        prisma.scrapeRun
          .update({
            where: { id: run.id },
            data: { pagesScanned: p.pagesScanned, tendersFound: p.tendersFound, statedTotal },
          })
          .catch((err) => logger.error({ err: String(err) }, "failed to persist progress"));
      },
    };

    let tenders: PortalTender[];
    try {
      tenders = mode === "full" ? await entry.adapter.scrapeAll(options) : await entry.adapter.scrapeNew(options);
      await persist(tenders.filter((tender) => !persisted.has(tender.tenderId)));
    } finally {
      // Keep what was collected even when the portal fails part-way.
      await flush();
    }

    const finalStatus = counts.failed === 0 ? "success" : counts.failed >= tenders.length ? "failed" : "partial";

    await prisma.scrapeRun.update({
      where: { id: run.id },
      data: {
        status: finalStatus,
        pagesScanned: liveProgress.get(run.id)?.pagesScanned,
        tendersFound: tenders.length,
        inserted: counts.inserted,
        updated: counts.updated,
        skipped: counts.skipped,
        failed: counts.failed,
        statedTotal,
        finishedAt: new Date(),
      },
    });

    return { runId: run.id, portal: portalKey, status: finalStatus as any };
  } catch (err) {
    logger.error({ err: String(err), portal: portalKey }, "scrape failed");
    await prisma.scrapeRun.update({
      where: { id: run.id },
      data: { status: "failed", errorMessage: String(err), finishedAt: new Date() },
    });
    return { runId: run.id, portal: portalKey, status: "failed", reason: String(err) };
  } finally {
    runningPortals.delete(portalKey);
    liveProgress.delete(run.id);
  }
}

/**
 * Runs every enabled portal through a bounded concurrency pool. One portal
 * throwing/failing never stops or cancels the others — each call is
 * independently wrapped and independently recorded.
 */
async function scrapeManyPortals(mode: Mode): Promise<ScrapePortalResult[]> {
  const limit = pLimit(Math.max(1, env.portalConcurrency));
  const enabled = getEnabledPortals();

  const results = await Promise.allSettled(
    enabled.map((entry) => limit(() => scrapePortal(entry.key, mode)))
  );

  return results.map((r, i) => {
    if (r.status === "fulfilled") return r.value;
    return {
      runId: "unknown",
      portal: enabled[i].key,
      status: "failed" as const,
      reason: String(r.reason),
    };
  });
}

export async function scrapeAllEnabledPortals(): Promise<ScrapePortalResult[]> {
  return scrapeManyPortals("full");
}

export async function scrapeNewEnabledPortals(): Promise<ScrapePortalResult[]> {
  return scrapeManyPortals("incremental");
}

// Guards the whole batch, separately from the per-portal `runningPortals`
// lock: without it, double-clicking "Scrape All" would queue a second full
// sweep behind the first. Same boolean-flag pattern the cron scheduler uses.
let batchRunning = false;

export interface StartBatchResult {
  accepted: boolean;
  mode: Mode;
  /** Portals this batch will attempt (enabled, and not already mid-scrape). */
  started: string[];
  /** Portals left out, with why -- so the UI can say so instead of implying failure. */
  skipped: { portal: string; reason: string }[];
}

/**
 * Kicks off a full sweep across every enabled portal WITHOUT awaiting it.
 *
 * A complete sweep takes tens of minutes (21 portals, most crawling every
 * organisation), so awaiting it inside a request handler meant the HTTP
 * connection was held open far past any browser's patience -- the caller
 * always timed out even though the scrape itself was fine. Callers now get
 * an immediate answer describing what was started; live progress is read
 * from the ScrapeRun rows (GET /api/scrape/runs), which the dashboard
 * already polls.
 */
export function startScrapeAllInBackground(mode: Mode): StartBatchResult {
  const enabled = getEnabledPortals();
  const skipped: { portal: string; reason: string }[] = [];

  for (const entry of PORTAL_REGISTRY) {
    if (!entry.enabled) skipped.push({ portal: entry.key, reason: "disabled" });
    else if (runningPortals.has(entry.key)) skipped.push({ portal: entry.key, reason: "already-running" });
  }
  const started = enabled.filter((e) => !runningPortals.has(e.key)).map((e) => e.key);

  if (batchRunning) {
    return { accepted: false, mode, started: [], skipped: [{ portal: "*", reason: "batch-already-running" }] };
  }

  batchRunning = true;
  scrapeManyPortals(mode)
    .then((results) => {
      const failed = results.filter((r) => r.status === "failed").length;
      logger.info({ mode, total: results.length, failed }, "background scrape batch finished");
      return runAlertCycle();
    })
    .then((alerts) => logger.info({ mode, ...alerts }, "background alert cycle finished"))
    .catch((err) => logger.error({ err: String(err), mode }, "background scrape batch threw"))
    .finally(() => {
      batchRunning = false;
    });

  return { accepted: true, mode, started, skipped };
}

export function isBatchRunning(): boolean {
  return batchRunning;
}

export async function getPortalScrapeStatus(runId: string) {
  const run = await prisma.scrapeRun.findUnique({ where: { id: runId } });
  if (!run) return null;
  const live = liveProgress.get(runId);
  return { ...run, live: live ?? null };
}

export function isPortalRunning(portalKey: string): boolean {
  return runningPortals.has(portalKey);
}

export { PORTAL_REGISTRY };
