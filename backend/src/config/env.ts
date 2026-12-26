import dotenv from "dotenv";
import path from "node:path";

const inheritedDatabaseUrl = process.env.DATABASE_URL?.trim();
const inheritedDatabaseUrlIsValid =
  inheritedDatabaseUrl === undefined || /^postgres(?:ql)?:\/\//i.test(inheritedDatabaseUrl);

dotenv.config({ override: !inheritedDatabaseUrlIsValid });

// Docker injects DATABASE_URL directly, while the repository-level .env is
// used by Docker Compose and the native Windows launcher.  Native startup
// runs with backend/ as its working directory, so fall back to the root file
// when backend/.env did not provide a connection string.
if (!process.env.DATABASE_URL?.trim()) {
  dotenv.config({ path: path.resolve(__dirname, "../../../.env"), override: false });
}

function databaseUrl(): string {
  const configured = process.env.DATABASE_URL?.trim();
  if (configured) return configured;

  const user = process.env.POSTGRES_USER?.trim();
  const password = process.env.POSTGRES_PASSWORD ?? "";
  const database = process.env.POSTGRES_DB?.trim();
  if (!user || !database) return "";

  const port = process.env.DB_PORT?.trim() || "5432";
  return `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@127.0.0.1:${port}/${encodeURIComponent(database)}?schema=public`;
}

function bool(name: string, fallback: boolean): boolean {
  const v = process.env[name];
  if (v === undefined) return fallback;
  return v.toLowerCase() === "true";
}

function num(name: string, fallback: number): number {
  const v = process.env[name];
  if (v === undefined || v === "") return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export const env = {
  port: num("PORT", 4000),
  nodeEnv: process.env.NODE_ENV ?? "development",
  databaseUrl: databaseUrl(),
  corsAllowedOrigins: (process.env.CORS_ALLOWED_ORIGINS ?? "http://localhost:3000")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),

  portalScrapeEnabled: bool("PORTAL_SCRAPE_ENABLED", true),
  portalConcurrency: num("PORTAL_CONCURRENCY", 6),
  portalRequestDelayMs: num("PORTAL_REQUEST_DELAY_MS", 500),
  portalMaxRetries: num("PORTAL_MAX_RETRIES", 3),
  portalTimeoutMs: num("PORTAL_TIMEOUT_MS", 45000),
  // Database work happens after a portal response is received, so it can be
  // parallelised safely without increasing traffic to public portals.
  databaseWriteConcurrency: num("DATABASE_WRITE_CONCURRENCY", 8),
  statsCacheMs: num("STATS_CACHE_MS", 15000),
  // Concurrent organisation-page fetches within a single GePNIC portal's
  // by-organisation crawl (separate dial from portalConcurrency, which is
  // how many *portals* run at once).
  gepnicOrgConcurrency: num("GEPNIC_ORG_CONCURRENCY", 6),
  // Incremental (latest-page-only) check: cheap per portal, so hourly is
  // fine. Full sweep: re-walks every page, so kept to once a day.
  scrapeCron: process.env.SCRAPE_CRON ?? "0 * * * *",
  fullScrapeCron: process.env.FULL_SCRAPE_CRON ?? "0 3 * * *",
  // A startup sweep competes with the API for CPU, database connections and
  // outbound bandwidth. Keep a newly deployed dashboard responsive first;
  // scheduled jobs and the explicit "Scrape" controls still collect every
  // enabled portal. Deployments that have spare capacity can opt in.
  scrapeOnStartup: bool("SCRAPE_ON_STARTUP", false),

  // GeM's public JSON API can be walked with real concurrency (unlike the
  // GePNIC portals, which are plain HTML pages on much smaller government
  // servers) -- kept separate from the shared portalConcurrency/
  // portalRequestDelayMs so cranking this up for a full 48k-bid sweep never
  // also speeds up (and stresses) every other portal's scraper.
  gemApiConcurrency: num("GEM_API_CONCURRENCY", 5),
  gemApiRequestDelayMs: num("GEM_API_REQUEST_DELAY_MS", 300),
  // GeM's firewall drops requests whose User-Agent it does not recognise
  // (checked 23 Dec 2026: every custom name, honest or not, was dropped;
  // the HTTP library's own default was served). Empty sends that default.
  // Its robots.txt does not disallow the bid listing used here.
  gemUserAgent: process.env.GEM_USER_AGENT ?? "",
  // Pages fetched per priority keyword in GeM's own search (10 bids a page).
  gemKeywordMaxPages: num("GEM_KEYWORD_MAX_PAGES", 30),
  // Gujarat's closing report is read one day at a time, this far ahead.
  gujaratDaysAhead: num("GUJARAT_DAYS_AHEAD", 60),

  logLevel: process.env.LOG_LEVEL ?? "info",

  // Per-portal enable flags, read lazily by the registry so a portal can be
  // disabled purely through .env without touching code.
  portalEnabled(key: string, fallback = true): boolean {
    const envKey = `PORTAL_${key.toUpperCase()}_ENABLED`;
    return bool(envKey, fallback);
  },

  // Permanently deletes tenders past their own closingDate -- separate from
  // the incremental/full scrape schedules since it never touches a portal.
  tenderCleanupEnabled: bool("TENDER_CLEANUP_ENABLED", true),
  tenderCleanupCron: process.env.TENDER_CLEANUP_CRON ?? "30 3 * * *",
  tenderCleanupGraceDays: num("TENDER_CLEANUP_GRACE_DAYS", 0),

  // --- Authentication ---
  sessionCookieName: process.env.SESSION_COOKIE_NAME ?? "sid",
  sessionCookieSecure: bool("SESSION_COOKIE_SECURE", (process.env.NODE_ENV ?? "development") === "production"),
  sessionTtlHours: num("SESSION_TTL_HOURS", 720),
  // Comma-separated allowlist of the only accounts permitted to be admins.
  // When unset, every newly registered account is a regular user.
  adminEmails: (process.env.ADMIN_EMAILS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),

  // --- Email alerts ---
  alertsEnabled: bool("ALERTS_ENABLED", false),
  // A digest includes all newly matched tenders up to this high safety cap.
  // It is configurable because mail providers impose message-size limits.
  alertMaxMatchesPerKeyword: num("ALERT_MAX_MATCHES_PER_KEYWORD", 250),
  smtpHost: process.env.SMTP_HOST ?? "smtp.gmail.com",
  smtpPort: num("SMTP_PORT", 465),
  smtpUser: process.env.SMTP_USER ?? "",
  smtpAppPassword: process.env.SMTP_APP_PASSWORD ?? "",
  alertFromEmail: process.env.ALERT_FROM_EMAIL || process.env.SMTP_USER || "",
  mailSettingsKey: process.env.MAIL_SETTINGS_KEY ?? "",

  // --- Local backups ---
  backupEnabled: bool("BACKUP_ENABLED", true),
  backupCron: process.env.BACKUP_CRON ?? "0 4 * * *",
  backupRetentionDays: num("BACKUP_RETENTION_DAYS", 14),

  // --- Local AI (Ollama only; tender data never leaves this machine) ---
  ollamaEnabled: bool("OLLAMA_ENABLED", true),
  ollamaBaseUrl: process.env.OLLAMA_BASE_URL ?? "http://127.0.0.1:11434",
  ollamaModel: process.env.OLLAMA_MODEL ?? "qwen2.5:1.5b-instruct",
  // Must produce 384-dimension vectors to match the "embedding" column.
  ollamaEmbedModel: process.env.OLLAMA_EMBED_MODEL ?? "all-minilm",
  // Generous because a CPU-only laptop needs a minute or more per document.
  ollamaTimeoutMs: num("OLLAMA_TIMEOUT_MS", 240_000),
  // How long a search waits for the query embedding before going keyword-only.
  ollamaSearchTimeoutMs: num("OLLAMA_SEARCH_TIMEOUT_MS", 800),
  // "relevant" summarises tenders tagged relevant plus alert matches; "all"
  // works through everything; "off" leaves summaries to the on-demand button.
  aiAutoEnrich: process.env.AI_AUTO_ENRICH ?? "relevant",
  enrichmentWorkersEnabled: bool("ENRICHMENT_WORKERS_ENABLED", true),
  // Pause between detail requests to any one portal.
  detailRequestDelayMs: num("DETAIL_REQUEST_DELAY_MS", 700),

  // Documents are written below this directory using portal/tender-id
  // subdirectories. Remote URLs are still validated before every request.
  documentDownloadEnabled: bool("DOCUMENT_DOWNLOAD_ENABLED", true),
  documentStorageDir: process.env.DOCUMENT_STORAGE_DIR ?? "./data/documents",
  documentMaxBytes: num("DOCUMENT_MAX_BYTES", 25 * 1024 * 1024),
  documentTimeoutMs: num("DOCUMENT_TIMEOUT_MS", 30_000),
};
