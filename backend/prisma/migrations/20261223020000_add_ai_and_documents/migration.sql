ALTER TABLE "Tender"
  ADD COLUMN "sourceRef" TEXT,
  ADD COLUMN "detailFetchedAt" TIMESTAMP(3),
  ADD COLUMN "detailAttempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "aiAttempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "documents" JSONB,
  ADD COLUMN "embedding" BYTEA,
  ADD COLUMN "eligibilityCriteria" TEXT,
  ADD COLUMN "technicalSpecifications" TEXT,
  ADD COLUMN "requiredDocuments" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "aiSummary" TEXT,
  ADD COLUMN "aiKeywords" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "aiCategory" TEXT,
  ADD COLUMN "aiEnrichedAt" TIMESTAMP(3),
  ADD COLUMN "documentPaths" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

CREATE INDEX "Tender_aiCategory_idx" ON "Tender"("aiCategory");

-- Make the local-AI extraction searchable. The earlier search_vector was a
-- generated column, so PostgreSQL requires recreating it to change the
-- expression. Recreating its GIN index is part of this tracked migration;
-- fresh deployments no longer depend on a forgotten manual SQL step.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
-- array_to_string() is only STABLE, so a generated column rejects it directly.
-- Joining plain text values is deterministic, which makes this wrapper safe.
CREATE OR REPLACE FUNCTION tender_keywords_text(TEXT[]) RETURNS TEXT
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT array_to_string($1, ' ') $$;
DROP INDEX IF EXISTS tender_search_vector_idx;
ALTER TABLE "Tender" DROP COLUMN IF EXISTS search_vector;
ALTER TABLE "Tender"
  ADD COLUMN search_vector tsvector
  GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(organisation, '') || ' ' || coalesce(department, '')), 'B') ||
    setweight(to_tsvector('english', coalesce(description, '') || ' ' || coalesce(category, '') || ' ' || coalesce("aiCategory", '') || ' ' || coalesce(tender_keywords_text("aiKeywords"), '')), 'C') ||
    setweight(to_tsvector('english', coalesce("aiSummary", '') || ' ' || coalesce("technicalSpecifications", '') || ' ' || coalesce("eligibilityCriteria", '')), 'D')
  ) STORED;
CREATE INDEX tender_search_vector_idx ON "Tender" USING GIN (search_vector);
CREATE INDEX IF NOT EXISTS tender_title_trgm_idx ON "Tender" USING GIN (title gin_trgm_ops);
CREATE INDEX IF NOT EXISTS tender_tenderid_trgm_idx ON "Tender" USING GIN ("tenderId" gin_trgm_ops);
