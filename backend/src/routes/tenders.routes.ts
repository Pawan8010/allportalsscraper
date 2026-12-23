import path from "path";
import { istDate } from "../utils/dateParser";
import { Router } from "express";
import { searchTenders, getPortalCounts, SearchSort } from "../services/searchService";
import { PORTAL_REGISTRY } from "../portals/portalRegistry";
import { prisma } from "../services/prisma";
import { requireAdmin } from "../middleware/requireAdmin";
import { ApiError } from "../middleware/errorHandler";
import { Prisma } from "@prisma/client";
import { env } from "../config/env";
import { enrichStoredTender, getEnrichmentProgress } from "../services/tenderEnrichmentService";
import { checkOllama } from "../services/ollamaService";
import { semanticIndexSize } from "../services/semanticIndex";
import { resolveStoredDocument } from "../services/documentService";

export const tendersRouter = Router();

const enriching = new Set<string>();

// Any signed-in user can ask for a summary of a tender they are reading. One
// at a time: a local model on a CPU has no capacity for more.
tendersRouter.post("/tenders/:id/enrich", async (req, res, next) => {
  if (enriching.size > 0) return next(new ApiError(429, "Another tender is being summarised. Try again in a minute."));
  enriching.add(req.params.id);
  try {
    const result = await enrichStoredTender(req.params.id);
    if (!result) throw new ApiError(404, "Tender not found.");
    if (!result.summarised && !result.documentSaved) {
      throw new ApiError(503, result.documentError ? `The portal did not provide the document (${result.documentError}) and the local AI is unavailable.` : "The local AI (Ollama) is unavailable.");
    }
    const tender = await prisma.tender.findUnique({ where: { id: req.params.id } });
    if (!tender) throw new ApiError(404, "Tender not found.");
    const { embedding: _embedding, ...fields } = tender;
    res.json({ ...result, tender: fields });
  } catch (err) {
    next(err);
  } finally {
    enriching.delete(req.params.id);
  }
});

tendersRouter.get("/tenders/:id/documents/:index", async (req, res, next) => {
  try {
    const tender = await prisma.tender.findUnique({ where: { id: req.params.id }, select: { documentPaths: true, tenderId: true } });
    const stored = tender?.documentPaths[Number(req.params.index)];
    const file = stored ? resolveStoredDocument(stored) : null;
    if (!tender || !file) throw new ApiError(404, "Document not found.");
    const name = `${tender.tenderId.replace(/[^\w.-]+/g, "_")}${path.extname(file)}`;
    res.download(file, name, (err) => {
      if (err && !res.headersSent) next(new ApiError(404, "Document file is missing from storage."));
    });
  } catch (err) {
    next(err);
  }
});

let statsCache: { expiresAt: number; payload: Record<string, unknown> } | null = null;

tendersRouter.delete("/tenders/:id", requireAdmin, async (req, res, next) => {
  try {
    const tender = await prisma.tender.findUnique({
      where: { id: req.params.id },
      select: { id: true, portal: true, tenderId: true, closingDate: true },
    });
    if (!tender) return next(new ApiError(404, "Tender not found."));

    await prisma.$transaction(async (transaction) => {
      await transaction.expiredTender.upsert({
        where: { portal_tenderId: { portal: tender.portal, tenderId: tender.tenderId } },
        create: {
          portal: tender.portal,
          tenderId: tender.tenderId,
          closedAt: tender.closingDate ?? new Date(),
        },
        update: {},
      });
      await transaction.tender.delete({ where: { id: tender.id } });
    });

    res.json({ deleted: true, portal: tender.portal, tenderId: tender.tenderId, permanentlySuppressed: true });
  } catch (err) {
    next(err);
  }
});

const SORTS: SearchSort[] = ["relevance", "closing", "newest", "value"];

function parseListParam(v: unknown): string[] | undefined {
  if (!v) return undefined;
  if (Array.isArray(v)) return v.map(String);
  return String(v).split(",").map((s) => s.trim()).filter(Boolean);
}

tendersRouter.get("/tenders/search", async (req, res, next) => {
  try {
    const q = req.query.q ? String(req.query.q) : undefined;
    const portal = req.query.portal ? String(req.query.portal) : undefined;
    const portals = parseListParam(req.query.portals);
    const keywords = parseListParam(req.query.keywords);
    const status = req.query.status ? String(req.query.status) : undefined;
    const relevance = req.query.relevance ? String(req.query.relevance) : undefined;
    const state = req.query.state ? String(req.query.state) : undefined;
    const category = req.query.category ? String(req.query.category) : undefined;
    const department = req.query.department ? String(req.query.department) : undefined;
    const minValue = req.query.minValue ? Number(req.query.minValue) : undefined;
    const maxValue = req.query.maxValue ? Number(req.query.maxValue) : undefined;
    const page = req.query.page ? Number(req.query.page) : 1;
    const limit = req.query.limit ? Number(req.query.limit) : 20;
    const fromDate = req.query.fromDate ? String(req.query.fromDate) : undefined;
    const toDate = req.query.toDate ? String(req.query.toDate) : undefined;
    const semantic = req.query.semantic === undefined ? true : String(req.query.semantic).toLowerCase() !== "false";

    // Per-portal counts and freshness used to be computed here too, but
    // nothing in the frontend ever read them from this response -- both are
    // already available independently via /api/portals and
    // /api/tenders/stats. Every search request was paying for 1 + 22 extra
    // queries (getPortalCounts + one scrapeRun lookup per registry entry)
    // for data no one used.
    const sort = SORTS.find((option) => option === req.query.sort);
    const { rows, total, semanticApplied, matchQuality, aiExpansion, appliedFilters } = await searchTenders({
      q,
      portal,
      portals,
      keywords,
      status,
      relevance,
      state,
      category,
      department,
      minValue,
      maxValue,
      page,
      limit,
      fromDate,
      toDate,
      semantic,
      sort,
    });

    res.json({
      data: rows,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
      totalMatching: total,
      source: semanticApplied || aiExpansion?.terms.length ? "postgresql+ollama" : "postgresql",
      semanticApplied,
      matchQuality,
      aiExpansion: aiExpansion ?? null,
      appliedFilters,
      searchedAt: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

tendersRouter.get("/tenders/stats", async (_req, res, next) => {
  try {
    const now = new Date();
    if (statsCache && statsCache.expiresAt > now.getTime()) {
      res.set("Cache-Control", "private, max-age=15");
      return res.json(statsCache.payload);
    }
    const open = { OR: [{ closingDate: null }, { closingDate: { gte: now } }] };
    // Midnight in India, whatever time zone the server runs in.
    const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
    const startOfToday = istDate(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate());
    const sevenDaysOut = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    const [totalTenders, portalCounts, reportedRows, relevantClosingSoon, newToday, relevantOpen, lastRunOverall, ollama, enrichment] = await Promise.all([
      prisma.tender.count({ where: open }),
      getPortalCounts(),
      prisma.$queryRaw<{ portal: string; statedTotal: number }[]>(Prisma.sql`
        SELECT DISTINCT ON (portal) portal, "statedTotal"
        FROM "ScrapeRun"
        WHERE "statedTotal" IS NOT NULL
        ORDER BY portal, "startedAt" DESC
      `),
      prisma.tender.count({ where: { relevance: "relevant", closingDate: { gte: now, lte: sevenDaysOut } } }),
      prisma.tender.count({ where: { createdAt: { gte: startOfToday } } }),
      prisma.tender.count({ where: { relevance: "relevant", ...open } }),
      prisma.scrapeRun.findFirst({ where: { status: { in: ["success", "partial"] } }, orderBy: { finishedAt: "desc" } }),
      checkOllama(),
      getEnrichmentProgress(),
    ]);
    const reportedByPortal = new Map(reportedRows.map((row) => [row.portal, row.statedTotal]));
    const reportedTotals = PORTAL_REGISTRY.map((portal) => ({ portal: portal.key, statedTotal: reportedByPortal.get(portal.key) ?? null }));
    const totalReported = reportedTotals.reduce((sum, portal) => sum + (portal.statedTotal ?? 0), 0);
    const portalsReportingCount = reportedTotals.filter((portal) => portal.statedTotal != null).length;
    const gemListedTotal = reportedByPortal.get("gem") ?? 0;

    const payload = {
      totalTenders,
      totalReported,
      gemListedTotal,
      newToday,
      relevantOpen,
      portalsReportingCount,
      portalCounts,
      reportedTotals,
      portalsEnabled: PORTAL_REGISTRY.filter((p) => p.enabled).length,
      portalsTotal: PORTAL_REGISTRY.length,
      relevantClosingSoon,
      // Shown on the dashboard, so the local AI's state is visible, not assumed.
      ai: {
        enabled: ollama.enabled,
        available: ollama.available,
        model: ollama.model,
        embedModel: env.ollamaEmbedModel,
        missingModels: ollama.missingModels,
        indexed: semanticIndexSize(),
        embeddingsPending: enrichment.embeddingsPending,
        summarised: enrichment.summariesDone,
      },
      lastScrapeAt: lastRunOverall?.finishedAt ?? null,
      generatedAt: new Date().toISOString(),
    };
    statsCache = { expiresAt: now.getTime() + Math.max(1_000, env.statsCacheMs), payload };
    res.set("Cache-Control", "private, max-age=15");
    res.json(payload);
  } catch (err) {
    next(err);
  }
});
