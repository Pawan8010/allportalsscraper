-- Gujarat nProcure tenders are now keyed by the portal's numeric Tender ID.
-- Rows keyed by the office's notice number ("04/2026-27", "Second Attempt")
-- merged different tenders and are replaced on the next scrape.
DELETE FROM "Tender" WHERE portal = 'gujarat_nprocure' AND "tenderId" !~ '^[0-9]+$';
