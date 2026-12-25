import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { expandAliases } from "./searchAliases";
import { findSimilarTenders } from "./semanticIndex";
import { peekQueryExpansion, QueryExpansion, requestQueryExpansion } from "./queryExpansion";
import { parseQueryIntent } from "../utils/queryIntent";

export type SearchSort = "relevance" | "closing" | "newest" | "value";

export interface SearchParams {
  q?: string;
  portal?: string;
  portals?: string[];
  keywords?: string[];
  status?: string;
  relevance?: string;
  state?: string;
  category?: string;
  department?: string;
  minValue?: number;
  maxValue?: number;
  page?: number;
  limit?: number;
  fromDate?: string;
  toDate?: string;
  sort?: SearchSort;
  /** Keep tenders with no stated value when a value limit is set. */
  includeUnknownValue?: boolean;
  /** False turns off meaning-based matches and leaves keyword search only. */
  semantic?: boolean;
}

export interface SearchResultRow {
  id: string;
  portal: string;
  portalName: string;
  tenderId: string;
  title: string;
  organisation: string | null;
  department: string | null;
  location: string | null;
  state: string | null;
  category: string | null;
  status: string | null;
  relevance: string | null;
  publishedDate: Date | null;
  closingDate: Date | null;
  tenderURL: string;
  documentURL: string | null;
  estimatedValue: Prisma.Decimal | null;
  emdAmount: Prisma.Decimal | null;
  tenderFee: Prisma.Decimal | null;
  aiSummary: string | null;
  aiCategory: string | null;
  aiKeywords: string[];
  eligibilityCriteria: string | null;
  technicalSpecifications: string | null;
  requiredDocuments: string[];
  documents: Prisma.JsonValue | null;
  documentPaths: string[];
  rank: number;
  /** How the tender matched: keyword, ai (a model-suggested term), meaning, partial, some-words, fuzzy, reference. */
  matchType: string | null;
  /** Meaning-based similarity to the query, 0-1, when it was computed. */
  similarity: number | null;
}

/**
 * How closely the results as a whole match: every word ("exact"), word
 * beginnings ("partial"), most of the words ("some-words"), or spelling
 * lookalikes ("fuzzy"). The page says so when it is not "exact".
 */
export type MatchQuality = "exact" | "partial" | "some-words" | "fuzzy";

export interface SearchResult {
  rows: SearchResultRow[];
  total: number;
  semanticApplied: boolean;
  matchQuality: MatchQuality;
  /** Search terms the local model suggested for this query, or "pending" while it works. */
  aiExpansion?: QueryExpansion;
  /** Filters read from the query text, so the UI can show what was applied. */
  appliedFilters: { state?: string; minValue?: number; maxValue?: number; closingBefore?: string };
}

type CountedRow = SearchResultRow & { total_count: bigint };

const COLUMNS = Prisma.sql`t.id, t.portal, t."portalName", t."tenderId", t.title, t.organisation, t.department, t.location, t.state, t.category,
  t.status, t.relevance, t."publishedDate", t."closingDate", t."tenderURL", t."documentURL", t."estimatedValue", t."emdAmount", t."tenderFee",
  t."aiSummary", t."aiCategory", t."aiKeywords", t."eligibilityCriteria", t."technicalSpecifications", t."requiredDocuments", t.documents, t."documentPaths"`;

function unwrap(rows: CountedRow[]): { rows: SearchResultRow[]; total: number } {
  return { rows: rows.map(({ total_count: _total, ...row }) => row), total: rows.length > 0 ? Number(rows[0].total_count) : 0 };
}

/**
 * Ranks and counts matches on their ids alone, then reads the full rows for one
 * page. Sorting the full rows of every match is what made broad searches slow.
 */
async function fetchPage(
  rank: Prisma.Sql,
  from: Prisma.Sql,
  order: Prisma.Sql,
  paging: Prisma.Sql,
  columns: Prisma.Sql = Prisma.sql`NULL::text AS "matchType", NULL::float8 AS similarity`,
): Promise<{ rows: SearchResultRow[]; total: number }> {
  return unwrap(
    await prisma.$queryRaw<CountedRow[]>(Prisma.sql`
      WITH hit AS (
        SELECT t.id, ${rank} AS rank, ${columns}, COUNT(*) OVER() AS total_count ${from}
        ORDER BY ${order} ${paging}
      )
      SELECT ${COLUMNS}, hit.rank, hit."matchType", hit.similarity, hit.total_count FROM hit JOIN "Tender" t ON t.id = hit.id
      ORDER BY ${order}`),
  );
}

const contains = (value: string) => `%${value.trim().replace(/[\\%_]/g, "\\$&")}%`;

/** Each phrase matches when all its words do; any one phrase is enough. */
function anyPhrase(phrases: string[]): Prisma.Sql {
  return Prisma.sql`(${Prisma.join(phrases.map((phrase) => Prisma.sql`plainto_tsquery('english', ${phrase})`), " || ")})`;
}

/** As anyPhrase, but the words must also be adjacent and in order. */
function anyExactPhrase(phrases: string[]): Prisma.Sql {
  return Prisma.sql`(${Prisma.join(phrases.map((phrase) => Prisma.sql`phraseto_tsquery('english', ${phrase})`), " || ")})`;
}

/** As anyPhrase, but only in tender titles (weight A of search_vector). */
function anyTitlePhrase(phrases: string[]): Prisma.Sql | null {
  const queries = phrases
    .map((phrase) => phrase.split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= 2))
    .filter((words) => words.length > 0)
    .map((words) => Prisma.sql`to_tsquery('english', ${words.map((word) => `${word}:A`).join(" & ")})`);
  return queries.length ? Prisma.sql`(${Prisma.join(queries, " || ")})` : null;
}

/** Matches word beginnings: "therm" finds "thermal". */
function prefixQuery(phrase: string): Prisma.Sql | null {
  const words = phrase.split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= 3);
  return words.length ? Prisma.sql`to_tsquery('english', ${words.map((word) => `${word}:*`).join(" & ")})` : null;
}

/**
 * Normalises a raw query string: Unicode NFKC, lowercase, whitespace
 * collapse, and light punctuation stripping (keeps alphanumerics and a few
 * separators that are meaningful inside reference numbers, e.g. "/", "-").
 */
export function normalizeQuery(raw: string): string {
  return raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s/_\-.]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isStructuredReference(value: string): boolean {
  return (
    value.length >= 6 &&
    /[a-z]/i.test(value) &&
    /\d/.test(value) &&
    /[/_.-]/.test(value) &&
    /^[\p{L}\p{N}/_.\-\s]+$/u.test(value)
  );
}

function isRawReferenceCandidate(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length >= 3 && /\d/.test(trimmed) && (/^\d+$/.test(trimmed) || /[/_.:&,-]/.test(trimmed));
}

function buildFilters(params: SearchParams): Prisma.Sql[] {
  const portals = params.portals?.length ? params.portals : params.portal ? [params.portal] : [];
  // A closed tender is never shown. One with no known closing date (a real gap
  // on some portals) is kept rather than guessed away.
  const filters: Prisma.Sql[] = [Prisma.sql`(t."closingDate" IS NULL OR t."closingDate" >= NOW())`];
  if (portals.length) filters.push(Prisma.sql`t.portal IN (${Prisma.join(portals)})`);
  if (params.status) filters.push(Prisma.sql`t.status = ${params.status}`);
  if (params.relevance) filters.push(Prisma.sql`t.relevance = ${params.relevance}`);
  if (params.state) filters.push(Prisma.sql`(t.state ILIKE ${contains(params.state)} OR t.location ILIKE ${contains(params.state)})`);
  if (params.category) {
    const like = contains(params.category);
    filters.push(Prisma.sql`(t.category ILIKE ${like} OR t."aiCategory" ILIKE ${like} OR t.title ILIKE ${like} OR t."technicalSpecifications" ILIKE ${like})`);
  }
  if (params.department) filters.push(Prisma.sql`(t.department ILIKE ${contains(params.department)} OR t.organisation ILIKE ${contains(params.department)})`);
  const orUnknown = params.includeUnknownValue ? Prisma.sql`OR t."estimatedValue" IS NULL` : Prisma.empty;
  if (params.minValue !== undefined && Number.isFinite(params.minValue)) filters.push(Prisma.sql`(t."estimatedValue" >= ${params.minValue} ${orUnknown})`);
  if (params.maxValue !== undefined && Number.isFinite(params.maxValue)) filters.push(Prisma.sql`(t."estimatedValue" <= ${params.maxValue} ${orUnknown})`);
  if (params.fromDate) filters.push(Prisma.sql`t."closingDate" >= ${new Date(params.fromDate)}`);
  if (params.toDate) filters.push(Prisma.sql`t."closingDate" <= ${new Date(params.toDate)}`);
  return filters;
}

function orderBy(sort: SearchSort | undefined, fallback: Prisma.Sql): Prisma.Sql {
  if (sort === "closing") return Prisma.sql`t."closingDate" ASC NULLS LAST, t.id`;
  if (sort === "newest") return Prisma.sql`t."publishedDate" DESC NULLS LAST, t.id`;
  if (sort === "value") return Prisma.sql`t."estimatedValue" DESC NULLS LAST, t.id`;
  return fallback;
}

/** 0 for the product line, 1 for possibly relevant, 2 for the rest (relevance.ts). */
const BUSINESS_TIER = Prisma.sql`(CASE t.relevance WHEN 'relevant' THEN 0 WHEN 'unclassified' THEN 1 ELSE 2 END)`;

// Below this, all-minilm similarity between short titles is mostly noise.
const MIN_SIMILARITY = 0.5;
// A tender that shares no words with the query needs a closer meaning to be
// shown at all ("night vision goggles" is 0.5-0.6 from "eyeglasses").
const SEMANTIC_ONLY_MIN = 0.62;
// Fewer results than this and the local model is asked for other terms.
const FEW_RESULTS = 5;
// Words that say nothing about the item ("supply of ... for the department").
const FILLER_WORDS = new Set(["supply", "supplies", "procurement", "purchase", "tender", "tenders", "item", "items", "required", "requirement", "providing", "provision", "various", "goods", "services", "service", "work", "works", "new", "nos", "qty", "quantity", "for", "with", "and", "the", "from", "under", "our", "need", "needed", "want", "buy"]);

/** The words of a query that name the item, for matching most of them. */
function significantWords(query: string): string[] {
  const words = query.split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= 3 && !FILLER_WORDS.has(word) && !/^\d+$/.test(word));
  return [...new Set(words)];
}
const SEMANTIC_LIMIT = 300;
// Asking for these explicitly means spares and repair work are wanted.
const WANTS_PARTS = /\b(spares?|parts?|repair\w*|amc|maintenance|accessor\w+|overhaul|calibration|servic\w+)\b/i;

export async function searchTenders(input: SearchParams): Promise<SearchResult> {
  const intent = parseQueryIntent(input.q?.normalize("NFKC").trim() ?? "");
  const params: SearchParams = {
    ...input,
    state: input.state || intent.state,
    minValue: input.minValue ?? intent.minValue,
    maxValue: input.maxValue ?? intent.maxValue,
    // Many portals publish no value. A limit typed in a sentence ranks those
    // lower instead of hiding them; the filter boxes stay strict.
    includeUnknownValue: input.minValue === undefined && input.maxValue === undefined,
    toDate: input.toDate ?? intent.closingBefore?.toISOString(),
  };
  const appliedFilters = { state: intent.state, minValue: intent.minValue, maxValue: intent.maxValue, closingBefore: intent.closingBefore?.toISOString() };
  const page = Math.max(1, Math.floor(params.page || 1));
  const limit = Math.min(100, Math.max(1, Math.floor(params.limit || 20)));
  const paging = Prisma.sql`OFFSET ${(page - 1) * limit} LIMIT ${limit}`;
  const filters = buildFilters(params);
  const where = (extra: Prisma.Sql[] = []) => Prisma.sql`WHERE ${Prisma.join([...filters, ...extra], " AND ")}`;

  const query = normalizeQuery(intent.text);
  const keywords = (params.keywords ?? []).map(normalizeQuery).filter(Boolean);

  if (!query && keywords.length === 0) {
    // With nothing typed, "best match" means best for this business: tenders
    // for its products first, each group newest first.
    const order = orderBy(params.sort, Prisma.sql`${BUSINESS_TIER}, t."publishedDate" DESC NULLS LAST, t.id`);
    const all = await fetchPage(Prisma.sql`0`, Prisma.sql`FROM "Tender" t ${where()}`, order, paging);
    return { ...all, semanticApplied: false, matchQuality: "exact", appliedFilters };
  }

  // A pasted bid number or reference should return that tender, not lookalikes.
  if (keywords.length === 0 && (isStructuredReference(query) || isRawReferenceCandidate(intent.text))) {
    const like = contains(intent.text);
    const rows = await prisma.$queryRaw<CountedRow[]>(Prisma.sql`
      SELECT ${COLUMNS},
        (CASE WHEN lower(t."tenderId") = ${intent.text.toLowerCase()} THEN 4 WHEN t."tenderId" ILIKE ${like} THEN 3 WHEN t.title ILIKE ${like} THEN 2 ELSE 1 END) AS rank,
        'reference' AS "matchType", NULL::float8 AS similarity,
        COUNT(*) OVER() AS total_count
      FROM "Tender" t ${where([Prisma.sql`(t."tenderId" ILIKE ${like} OR t.title ILIKE ${like} OR t.description ILIKE ${like})`])}
      ORDER BY rank DESC, t."publishedDate" DESC NULLS LAST, t.id ${paging}`);
    const found = unwrap(rows);
    if (found.total > 0 || page > 1) return { ...found, semanticApplied: false, matchQuality: "exact", appliedFilters };
  }

  // Selected keywords are alternatives; typed text narrows them further.
  // Terms the local model suggested for a plain-language query (cached from
  // an earlier request) are further alternatives to the typed text.
  const typedPhrases = query ? expandAliases(query) : [];
  const words = significantWords(query);
  // Not for acronyms and trade names: the alias list knows them, and a small
  // model guesses ("NVG" -> "navy vessel").
  const knownTerm = typedPhrases.length > 1 && words.length < 3;
  const acronym = !query.includes(" ") && query.length <= 5;
  const expansionAllowed = Boolean(query) && input.semantic !== false && keywords.length === 0 && !knownTerm && !acronym;
  const cachedExpansion = expansionAllowed ? peekQueryExpansion(query) : undefined;
  const aiTerms = cachedExpansion?.status === "ready" ? cachedExpansion.terms : [];
  // The model's terms must appear in a title: matched anywhere, a broad term
  // such as "border security system" finds every civil work at a border post.
  const aiPhrases = [...new Set(aiTerms.flatMap(expandAliases))].filter((phrase) => !typedPhrases.includes(phrase));
  const aiMatch = anyTitlePhrase(aiPhrases);
  const keywordPhrases = keywords.flatMap(expandAliases);
  const phrases = typedPhrases.length ? [...typedPhrases, ...aiPhrases] : keywordPhrases;
  const typedMatch = anyPhrase(typedPhrases.length ? typedPhrases : keywordPhrases);
  const matchQuery =
    typedPhrases.length && keywordPhrases.length
      ? Prisma.sql`(${anyPhrase(typedPhrases)} && ${anyPhrase(keywordPhrases)})`
      : aiMatch
        ? Prisma.sql`(${typedMatch} || ${aiMatch})`
        : typedMatch;

  const similar = input.semantic === false || !query || keywords.length ? [] : await findSimilarTenders(query, SEMANTIC_LIMIT, MIN_SIMILARITY);
  const similarRows = similar?.length
    ? Prisma.sql`SELECT * FROM unnest(${similar.map((hit) => hit.id)}::text[], ${similar.map((hit) => hit.similarity)}::float8[]) AS s(id, similarity)`
    : Prisma.sql`SELECT NULL::text AS id, NULL::float8 AS similarity WHERE false`;

  const partsPenalty = WANTS_PARTS.test(intent.text) ? 0 : 25;
  const valueRequested = intent.minValue !== undefined || intent.maxValue !== undefined;
  const run = async (match: Prisma.Sql, matchType: Prisma.Sql, extra: { where?: Prisma.Sql; rank?: Prisma.Sql } = {}) => {
    // In order of weight: the exact phrase in the title, every word in the
    // title, meaning, then full-text rank across the remaining fields. Among
    // equally good matches, tenders for this business's products come first.
    const rank = Prisma.sql`
        ( CASE WHEN to_tsvector('english', t.title) @@ ${anyExactPhrase(typedPhrases.length ? typedPhrases : phrases)} THEN 60 ELSE 0 END
        + CASE WHEN to_tsvector('english', t.title) @@ ${match} THEN 30 ELSE 0 END
        + ts_rank_cd(to_tsvector('english', t.title), ${match}, 2) * 100
        + COALESCE(sem.similarity, 0) * 40
        + CASE WHEN ${valueRequested}::boolean AND t."estimatedValue" IS NOT NULL THEN 40 ELSE 0 END
        + ts_rank_cd(t.search_vector, ${match}, 1) * 20
        + CASE t.relevance WHEN 'relevant' THEN 15 WHEN 'unclassified' THEN 5 ELSE 0 END
        - CASE WHEN t.title ~* '\\m(spares?|spare parts?|repair|amc|maintenance|overhaul|calibration|servicing|accessories for)\\M' THEN ${partsPenalty}::int ELSE 0 END
        ${extra.rank ? Prisma.sql`+ ${extra.rank}` : Prisma.empty}
        )`;
    // UNION rather than OR: an OR across the join would skip the text index and
    // scan every tender. A tender found by meaning alone must be a closer
    // match than one that also shares the words.
    const from = Prisma.sql`
      FROM (SELECT id FROM "Tender" WHERE search_vector @@ ${match}
            UNION SELECT id FROM (${similarRows}) s WHERE s.similarity >= ${SEMANTIC_ONLY_MIN}) candidate
      JOIN "Tender" t ON t.id = candidate.id
      LEFT JOIN (${similarRows}) sem ON sem.id = t.id
      ${where(extra.where ? [extra.where] : [])}`;
    const columns = Prisma.sql`(CASE WHEN t.search_vector @@ ${match} THEN ${matchType} ELSE 'meaning' END) AS "matchType", sem.similarity AS similarity`;
    return fetchPage(rank, from, orderBy(params.sort, Prisma.sql`rank DESC, t."publishedDate" DESC NULLS LAST, t.id`), paging, columns);
  };

  // Plain-language queries, and ones that find little, also get the local
  // model's terms on the next request (see queryExpansion.ts).
  const expansionFor = (found: number) =>
    expansionAllowed && (words.length >= 3 || found < FEW_RESULTS) ? requestQueryExpansion(query) : cachedExpansion;
  const result = (found: { rows: SearchResultRow[]; total: number }, matchQuality: MatchQuality): SearchResult => ({
    ...found,
    semanticApplied: found.rows.some((row) => row.matchType === "meaning"),
    matchQuality,
    aiExpansion: expansionFor(found.total),
    appliedFilters,
  });

  const typedMatchType = Prisma.sql`(CASE WHEN t.search_vector @@ ${typedMatch} THEN 'keyword' ELSE 'ai' END)`;
  const exact = await run(matchQuery, aiTerms.length ? typedMatchType : Prisma.sql`'keyword'`);
  if (exact.total > 0 || page > 1) return result(exact, "exact");

  // Nothing matched whole words: try word beginnings, then most of the words,
  // then misspellings.
  const prefix = prefixQuery(query);
  if (prefix) {
    const partial = await run(prefix, Prisma.sql`'partial'`);
    if (partial.total > 0) return result(partial, "partial");
  }
  if (words.length >= 3) {
    const need = Math.max(2, Math.ceil(words.length / 2));
    const hits = Prisma.join(words.map((word) => Prisma.sql`(CASE WHEN t.search_vector @@ plainto_tsquery('english', ${word}) THEN 1 ELSE 0 END)`), " + ");
    const most = await run(anyPhrase(words), Prisma.sql`'some-words'`, { where: Prisma.sql`(${hits}) >= ${need}`, rank: Prisma.sql`(${hits}) * 20` });
    if (most.total > 0) return result(most, "some-words");
  }
  // Trigrams of a short word or acronym match unrelated words ("nvg", "NVIDIA").
  if (query.length < 5) return result({ rows: [], total: 0 }, "exact");
  // <% uses the trigram index; its default threshold of 0.6 keeps lookalikes out.
  const fuzzy = await fetchPage(
    Prisma.sql`word_similarity(${query}, t.title) * 10`,
    Prisma.sql`FROM "Tender" t ${where([Prisma.sql`${query} <% t.title`])}`,
    orderBy(params.sort, Prisma.sql`rank DESC, t."publishedDate" DESC NULLS LAST, t.id`),
    paging,
    Prisma.sql`'fuzzy' AS "matchType", NULL::float8 AS similarity`,
  );
  return result(fuzzy, "fuzzy");
}

const ALERT_FILLER_WORDS = new Set(["and", "for", "the", "with", "from", "supply", "purchase", "procurement", "work", "works"]);

/**
 * Alert matching is stricter than search, since a wrong hit is an unwanted
 * email: every word of the keyword (or of a known synonym) must begin a word
 * in the tender. Saved fragments such as "therm" still match "thermal".
 *
 * Keywords of three or more words also return partly related tenders, those
 * with at least half the words (the same rule search uses), as 'some-words'.
 * Shorter keywords do not: "camera" alone is not a match for "thermal camera".
 *
 * With `notSentToUserId`, tenders already emailed to that user are left out
 * before the limit applies. Filtering afterwards would let a full page of
 * already-sent matches hide every newer one.
 */
export async function findAlertMatches(
  keyword: string,
  limit = 50,
  notSentToUserId?: string
): Promise<{ rows: SearchResultRow[]; total: number }> {
  const normalized = normalizeQuery(keyword);
  const queries = expandAliases(normalized)
    .map((phrase) => prefixQuery(phrase) ?? (phrase ? Prisma.sql`plainto_tsquery('english', ${phrase})` : null))
    .filter((query): query is Prisma.Sql => query !== null);
  if (queries.length === 0) return { rows: [], total: 0 };
  const match = Prisma.sql`(${Prisma.join(queries, " || ")})`;
  const wordQueries = [...new Set(normalized.split(/[^\p{L}\p{N}]+/u))]
    .filter((word) => word.length >= 3 && !ALERT_FILLER_WORDS.has(word))
    .map((word) => Prisma.sql`to_tsquery('english', ${`${word}:*`})`);
  const anyWord = wordQueries.length >= 3 ? Prisma.sql`(${Prisma.join(wordQueries, " || ")})` : null;
  const hits = anyWord
    ? Prisma.sql`(${Prisma.join(wordQueries.map((word) => Prisma.sql`(t.search_vector @@ ${word})::int`), " + ")})`
    : Prisma.sql`0`;
  const need = Math.max(2, Math.ceil(wordQueries.length / 2));
  const related = anyWord
    ? Prisma.sql`(t.search_vector @@ ${match} OR (t.search_vector @@ ${anyWord} AND ${hits} >= ${need}))`
    : Prisma.sql`t.search_vector @@ ${match}`;
  const notSent = notSentToUserId
    ? Prisma.sql`AND NOT EXISTS (
        SELECT 1 FROM "AlertSentLog" sent
        WHERE sent."userId" = ${notSentToUserId} AND sent.portal = t.portal AND sent."tenderId" = t."tenderId")`
    : Prisma.empty;
  // Full matches always rank above partly related ones, so the limit drops the latter first.
  const rows = await prisma.$queryRaw<CountedRow[]>(Prisma.sql`
    SELECT ${COLUMNS},
      CASE WHEN t.search_vector @@ ${match} THEN 100 ELSE ${hits} END + CASE WHEN to_tsvector('english', t.title) @@ ${match} THEN 10 ELSE 0 END + ts_rank_cd(t.search_vector, ${match}, 1) AS rank,
      CASE WHEN t.search_vector @@ ${match} THEN 'keyword' ELSE 'some-words' END AS "matchType", NULL::float8 AS similarity,
      COUNT(*) OVER() AS total_count
    FROM "Tender" t
    WHERE (t."closingDate" IS NULL OR t."closingDate" >= NOW()) AND ${related} ${notSent}
    ORDER BY rank DESC, t."publishedDate" DESC NULLS LAST, t.id
    LIMIT ${Math.min(1_000, Math.max(1, limit))}`);
  return unwrap(rows);
}

export async function getPortalCounts(): Promise<Record<string, number>> {
  const rows = await prisma.$queryRaw<{ portal: string; count: bigint }[]>(Prisma.sql`
    SELECT portal, COUNT(*)::bigint AS count FROM "Tender" GROUP BY portal
  `);
  const out: Record<string, number> = {};
  for (const r of rows) out[r.portal] = Number(r.count);
  return out;
}
