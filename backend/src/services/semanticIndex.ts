import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { embedQuery, embedTexts } from "./ollamaService";
import { logger } from "../utils/logger";

/**
 * In-memory nearest-neighbour search over tender embeddings.
 *
 * Vectors are unit length and quantised to int8: 384 bytes per tender, about
 * 35 MB for 90,000. A brute-force scan of that takes tens of milliseconds, so
 * no database extension is needed and any PostgreSQL works.
 */
const DIMENSIONS = 384;
const LOAD_PAGE = 5_000;

const slots = new Map<string, number>();
const ids: string[] = [];
let vectors = new Int8Array(DIMENSIONS * 1_024);

export function quantise(vector: number[]): Buffer {
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1;
  return Buffer.from(Int8Array.from(vector, (value) => Math.round((value / norm) * 127)).buffer);
}

export function addToIndex(id: string, bytes: Uint8Array): void {
  if (bytes.length !== DIMENSIONS) return;
  let slot = slots.get(id);
  if (slot === undefined) {
    slot = ids.length;
    ids.push(id);
    slots.set(id, slot);
    if (ids.length * DIMENSIONS > vectors.length) {
      const grown = new Int8Array(vectors.length * 2);
      grown.set(vectors);
      vectors = grown;
    }
  }
  vectors.set(new Int8Array(bytes.buffer, bytes.byteOffset, DIMENSIONS), slot * DIMENSIONS);
}

export function clearIndex(): void {
  slots.clear();
  ids.length = 0;
}

export function searchIndex(query: Buffer, limit: number, minSimilarity: number): { id: string; similarity: number }[] {
  const target = new Int8Array(query.buffer, query.byteOffset, DIMENSIONS);
  const hits: { id: string; similarity: number }[] = [];
  for (let slot = 0; slot < ids.length; slot += 1) {
    const base = slot * DIMENSIONS;
    let dot = 0;
    for (let i = 0; i < DIMENSIONS; i += 1) dot += vectors[base + i] * target[i];
    const similarity = dot / (127 * 127);
    if (similarity >= minSimilarity) hits.push({ id: ids[slot], similarity });
  }
  return hits.sort((a, b) => b.similarity - a.similarity).slice(0, limit);
}

/** Rebuilt from the database, which also drops vectors of deleted tenders. */
export async function loadSemanticIndex(): Promise<number> {
  clearIndex();
  let cursor: string | undefined;
  for (;;) {
    const rows = await prisma.tender.findMany({
      where: { embedding: { not: null } },
      select: { id: true, embedding: true },
      orderBy: { id: "asc" },
      take: LOAD_PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    for (const row of rows) if (row.embedding) addToIndex(row.id, row.embedding);
    if (rows.length < LOAD_PAGE) break;
    cursor = rows[rows.length - 1].id;
  }
  logger.info({ tenders: ids.length }, "semantic index loaded");
  return ids.length;
}

export function semanticIndexSize(): number {
  return ids.length;
}

export async function findSimilarTenders(query: string, limit: number, minSimilarity: number) {
  if (ids.length === 0) return [];
  const vector = await embedQuery(query);
  return vector ? searchIndex(quantise(vector), limit, minSimilarity) : null;
}

/** Embeds the next batch of tenders without a vector. Returns how many were done, or null if Ollama is unavailable. */
export async function embedPendingTenders(batchSize: number): Promise<number | null> {
  // Business-relevant tenders first, then the rest of the open catalogue,
  // then closed history: on a CPU-only host the full backlog takes hours and
  // search should be good where it matters long before that.
  const pending = (where: Prisma.TenderWhereInput) =>
    prisma.tender.findMany({
      where: { embedding: null, ...where },
      select: { id: true, title: true, organisation: true },
      orderBy: { createdAt: "desc" },
      take: batchSize,
    });
  const now = new Date();
  const open: Prisma.TenderWhereInput = { OR: [{ closingDate: null }, { closingDate: { gte: now } }] };
  let rows = await pending({ relevance: { in: ["relevant", "unclassified"] } });
  if (rows.length === 0) rows = await pending(open);
  if (rows.length === 0) rows = await pending({});
  if (rows.length === 0) return 0;
  // Title first: the model reads roughly 256 tokens and ignores the rest.
  const embedded = await embedTexts(rows.map((row) => [row.title.slice(0, 700), row.organisation].filter(Boolean).join(". ")));
  if (!embedded) return null;
  await prisma.$transaction(
    rows.map((row, i) => prisma.tender.updateMany({ where: { id: row.id }, data: { embedding: quantise(embedded[i]) } }))
  );
  rows.forEach((row, i) => addToIndex(row.id, quantise(embedded[i])));
  return rows.length;
}
