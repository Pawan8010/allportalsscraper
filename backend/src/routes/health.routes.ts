import { Router } from "express";
import { prisma } from "../services/prisma";
import { checkOllama } from "../services/ollamaService";
import { getEnrichmentProgress } from "../services/tenderEnrichmentService";
import { semanticIndexSize } from "../services/semanticIndex";

export const healthRouter = Router();

healthRouter.get("/health", async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    const [ollama, enrichment] = await Promise.all([checkOllama(), getEnrichmentProgress()]);
    res.json({ status: "ok", database: "connected", ollama, enrichment: { ...enrichment, semanticIndex: semanticIndexSize() }, time: new Date().toISOString() });
  } catch (err) {
    res.status(503).json({ status: "error", database: "unreachable", message: String(err) });
  }
});
