import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { downloadTenderDocument } from "./documentService";
import { checkOllama, enrichTender, PreemptedError, searchedWithin } from "./ollamaService";
import { embedPendingTenders, loadSemanticIndex } from "./semanticIndex";
import { getEnabledPortals, getPortalEntry } from "../portals/portalRegistry";
import { classifyRelevance } from "../utils/relevance";
import { parseGemDocument } from "../utils/gemDocument";
import { env } from "../config/env";
import { logger } from "../utils/logger";

/**
 * Background work that must never slow a scrape. All of it is driven by
 * columns on the tender row ("detailFetchedAt", "embedding", "aiEnrichedAt"),
 * so a restart resumes where it stopped and nothing is dropped.
 */
const MAX_ATTEMPTS = 3;
// Small, because a search waits for the batch in progress.
const EMBED_BATCH = 48;
const YIELD_TO_SEARCH_MS = 5_000;
const IDLE_MS = 30_000;
const SUMMARY_QUIET_MS = 20_000;
const INDEX_RELOAD_MS = 24 * 60 * 60 * 1000;

let stopping = false;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref());
const openTender = (): Prisma.TenderWhereInput => ({ OR: [{ closingDate: null }, { closingDate: { gte: new Date() } }] });

/** Fetches the portal's structured detail record: value, EMD, location, documents. */
export async function hydrateTenderDetail(id: string): Promise<boolean> {
  const tender = await prisma.tender.findUnique({ where: { id } });
  const fetchDetail = tender && getPortalEntry(tender.portal)?.adapter.fetchDetail;
  if (!tender || !tender.sourceRef || !fetchDetail) return false;
  const detail = await fetchDetail(tender.sourceRef);
  await prisma.tender.update({
    where: { id },
    data: {
      description: detail.description ? [tender.description, detail.description].filter(Boolean).join(" | ").slice(0, 8_000) : undefined,
      category: detail.category,
      location: detail.location,
      estimatedValue: detail.estimatedValue,
      emdAmount: detail.emdAmount,
      tenderFee: detail.tenderFee,
      eligibilityCriteria: detail.eligibilityCriteria,
      requiredDocuments: detail.requiredDocuments.length ? detail.requiredDocuments : undefined,
      documents: detail.documents.length ? (detail.documents as unknown as Prisma.InputJsonValue) : undefined,
      relevance: classifyRelevance({ ...tender, category: detail.category ?? tender.category }),
      detailFetchedAt: new Date(),
    },
  });
  return true;
}

export interface EnrichmentResult {
  summarised: boolean;
  documentSaved: boolean;
  documentError?: string;
}

/** Downloads the public document (where the portal allows it) and summarises the tender locally. */
export async function enrichStoredTender(id: string, options: { background?: boolean } = {}): Promise<EnrichmentResult | null> {
  let tender = await prisma.tender.findUnique({ where: { id } });
  if (!tender) return null;
  if (tender.sourceRef && !tender.detailFetchedAt) {
    await hydrateTenderDetail(id).catch((err) => logger.warn({ id, err: String(err) }, "tender detail unavailable"));
    tender = (await prisma.tender.findUnique({ where: { id } })) ?? tender;
  }

  let documentText: string | null = null;
  let documentError: string | undefined;
  let documentSaved = false;
  const facts: Prisma.TenderUpdateInput = {};
  if (env.documentDownloadEnabled && tender.documentURL) {
    try {
      const file = await downloadTenderDocument(tender.portal, tender.tenderId, tender.documentURL);
      documentSaved = true;
      documentText = file.text;
      facts.documentPaths = [...new Set([...tender.documentPaths, file.path])];
      if (file.text && tender.portal === "gem") {
        const parsed = parseGemDocument(file.text);
        facts.estimatedValue = parsed.estimatedValue;
        facts.emdAmount = parsed.emdAmount;
        facts.eligibilityCriteria = parsed.eligibilityCriteria;
        if (parsed.requiredDocuments.length) facts.requiredDocuments = parsed.requiredDocuments;
      }
    } catch (err) {
      documentError = String(err);
      logger.warn({ portal: tender.portal, tenderId: tender.tenderId, err: documentError }, "tender document could not be downloaded");
    }
  }

  let ai: Awaited<ReturnType<typeof enrichTender>>;
  try {
    ai = await enrichTender({ ...tender, documentText }, options);
  } catch (err) {
    // Keep the downloaded document even when the summary was cut short.
    if (err instanceof PreemptedError && Object.keys(facts).length > 0) await prisma.tender.update({ where: { id }, data: facts });
    throw err;
  }
  if (ai) {
    facts.aiSummary = ai.summary || null;
    facts.aiKeywords = ai.keywords;
    facts.aiCategory = ai.category;
    facts.technicalSpecifications = tender.technicalSpecifications ?? ai.technicalSpecifications;
    // Portal and document facts are authoritative; the model only fills gaps.
    facts.eligibilityCriteria ??= tender.eligibilityCriteria ?? ai.eligibilityCriteria;
    if (!facts.requiredDocuments && tender.requiredDocuments.length === 0) facts.requiredDocuments = ai.requiredDocuments;
    facts.aiEnrichedAt = new Date();
  }
  await prisma.tender.update({ where: { id }, data: facts });
  return { summarised: Boolean(ai), documentSaved, documentError };
}

async function detailWorker(portal: string): Promise<void> {
  while (!stopping) {
    const pending = (extra: Prisma.TenderWhereInput) =>
      prisma.tender.findMany({
        where: { portal, sourceRef: { not: null }, detailFetchedAt: null, detailAttempts: { lt: MAX_ATTEMPTS }, ...openTender(), ...extra },
        select: { id: true },
        orderBy: [{ detailAttempts: "asc" }, { publishedDate: "desc" }],
        take: 50,
      });
    let batch = await pending({ relevance: "relevant" });
    if (batch.length === 0) batch = await pending({});
    if (batch.length === 0) await sleep(IDLE_MS);
    for (const { id } of batch) {
      if (stopping) return;
      try {
        await hydrateTenderDetail(id);
      } catch (err) {
        await prisma.tender.updateMany({ where: { id }, data: { detailAttempts: { increment: 1 } } });
        logger.debug({ portal, id, err: String(err) }, "tender detail failed");
      }
      await sleep(env.detailRequestDelayMs);
    }
  }
}

async function embeddingWorker(): Promise<void> {
  let reloadAt = Date.now() + INDEX_RELOAD_MS;
  while (!stopping) {
    if (searchedWithin(YIELD_TO_SEARCH_MS)) {
      await sleep(1_000);
      continue;
    }
    const done = await embedPendingTenders(EMBED_BATCH);
    if (!done) await sleep(IDLE_MS);
    if (Date.now() > reloadAt) {
      await loadSemanticIndex();
      reloadAt = Date.now() + INDEX_RELOAD_MS;
    }
  }
}

async function summaryWorker(): Promise<void> {
  while (!stopping) {
    // Someone is searching: leave the model free for their query expansion.
    if (searchedWithin(SUMMARY_QUIET_MS)) {
      await sleep(2_000);
      continue;
    }
    const next = (await checkOllama()).available
      ? await prisma.tender.findFirst({
          where: {
            aiEnrichedAt: null,
            aiAttempts: { lt: MAX_ATTEMPTS },
            ...(env.aiAutoEnrich === "all" ? {} : { relevance: "relevant" }),
            ...openTender(),
          },
          select: { id: true },
          orderBy: [{ aiAttempts: "asc" }, { publishedDate: { sort: "desc", nulls: "last" } }],
        })
      : null;
    if (!next) {
      await sleep(IDLE_MS);
      continue;
    }
    // Counted before the attempt, so a tender that crashes the process cannot loop.
    await prisma.tender.updateMany({ where: { id: next.id }, data: { aiAttempts: { increment: 1 } } });
    try {
      await enrichStoredTender(next.id, { background: true });
    } catch (err) {
      if (!(err instanceof PreemptedError)) throw err;
      // Stopped for a person's request, not failed: the attempt does not count.
      await prisma.tender.updateMany({ where: { id: next.id, aiAttempts: { gt: 0 } }, data: { aiAttempts: { decrement: 1 } } });
    }
    await sleep(1_000);
  }
}

/** A worker that throws (database restart, for example) resumes after a pause. */
function keepRunning(name: string, worker: () => Promise<void>): void {
  void (async () => {
    while (!stopping) {
      try {
        await worker();
      } catch (err) {
        logger.error({ worker: name, err: String(err) }, "enrichment worker failed, restarting");
        await sleep(IDLE_MS);
      }
    }
  })();
}

export function startEnrichmentWorkers(): void {
  if (!env.enrichmentWorkersEnabled) return;
  for (const entry of getEnabledPortals()) {
    if (entry.adapter.fetchDetail) keepRunning(`details:${entry.key}`, () => detailWorker(entry.key));
  }
  if (!env.ollamaEnabled) return;
  keepRunning("embeddings", async () => {
    await loadSemanticIndex();
    await embeddingWorker();
  });
  if (env.aiAutoEnrich !== "off") keepRunning("summaries", summaryWorker);
}

export function stopEnrichmentWorkers(): void {
  stopping = true;
}

export async function getEnrichmentProgress() {
  const [details, embeddings, summaries] = await Promise.all([
    prisma.tender.count({ where: { sourceRef: { not: null }, detailFetchedAt: null } }),
    prisma.tender.count({ where: { embedding: null } }),
    prisma.tender.count({ where: { aiEnrichedAt: { not: null } } }),
  ]);
  return { detailsPending: details, embeddingsPending: embeddings, summariesDone: summaries };
}
