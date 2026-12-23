select portal, status, "tendersFound" found, inserted, updated, skipped, failed, "statedTotal" stated,
  extract(epoch from (coalesce("finishedAt", now() at time zone 'utc') - "startedAt"))::int secs, left("errorMessage",70) err
from "ScrapeRun" where "startedAt" > (now() at time zone 'utc') - interval '3 hours' order by status, portal;
