// Use an empty string by default so API calls hit the local Next.js server,
// which then proxies the requests to the backend using next.config.js rewrites.
const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL || "";
export const AUTH_SESSION_EXPIRED_EVENT = "rrp:auth-session-expired";

// Shared page size for search results -- used both when building the
// request and when computing "Showing A-B of C" display math, so the two
// can never drift apart.
export const PAGE_SIZE = 20;

export class ApiError extends Error {
  status?: number;
  aborted?: boolean;
  constructor(message: string, status?: number, aborted?: boolean) {
    super(message);
    this.status = status;
    this.aborted = aborted;
  }
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      ...init,
      // The whole API now sits behind a login session cookie -- without
      // this, the browser never sends it cross-origin (frontend :3001,
      // backend :4001) and every request would 401 regardless of login.
      credentials: "include",
      headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      // A caller (e.g. debounced search cancelling a stale request)
      // deliberately aborted this -- not a real failure, so callers can
      // tell it apart from an actual network error and stay silent.
      throw new ApiError("Request aborted", undefined, true);
    }
    // Network-level failure (backend down, CORS, DNS) -- never silently
    // return an empty/zero result for this, surface it as a real error.
    throw new ApiError(`Could not reach the backend at ${API_BASE}. Is it running?`);
  }

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const body = await res.json();
      if (body?.message) message = body.message;
    } catch {
      /* ignore body parse failure */
    }
    if (res.status === 401 && typeof window !== "undefined") {
      window.dispatchEvent(new Event(AUTH_SESSION_EXPIRED_EVENT));
    }
    throw new ApiError(message, res.status);
  }
  return res.json() as Promise<T>;
}

export interface PortalSummary {
  key: string;
  name: string;
  baseUrl: string;
  enabled: boolean;
  supportsAssistedScrape: boolean;
  running: boolean;
  tenderCount: number;
  lastRun: {
    id: string;
    status: string;
    mode: string;
    startedAt: string;
    finishedAt: string | null;
    errorMessage: string | null;
    statedTotal: number | null;
  } | null;
  lastSuccessfulScrapeAt: string | null;
}

export interface StatsResponse {
  totalTenders: number;
  totalReported: number;
  gemListedTotal: number;
  newToday: number;
  relevantOpen: number;
  portalsReportingCount: number;
  portalCounts: Record<string, number>;
  reportedTotals: { portal: string; statedTotal: number | null }[];
  portalsEnabled: number;
  portalsTotal: number;
  relevantClosingSoon: number;
  /** The local AI (Ollama) behind summaries and meaning-based search. */
  ai?: {
    enabled: boolean;
    available: boolean;
    model: string;
    embedModel: string;
    missingModels: string[];
    indexed: number;
    embeddingsPending: number;
    summarised: number;
  };
  lastScrapeAt: string | null;
  generatedAt: string;
}

export function getPortals() {
  return apiFetch<{ portals: PortalSummary[]; count: number }>("/api/portals");
}

export function getStats() {
  return apiFetch<StatsResponse>("/api/tenders/stats");
}

export function triggerScrapePortal(portalKey: string, mode: "full" | "incremental", maxPages?: number) {
  return apiFetch(`/api/scrape/portal/${portalKey}`, {
    method: "POST",
    body: JSON.stringify(maxPages ? { mode, maxPages } : { mode }),
  });
}

export interface StartBatchResult {
  /** False when a batch sweep was already in flight, so nothing new started. */
  accepted: boolean;
  mode: "full" | "incremental";
  started: string[];
  skipped: { portal: string; reason: string }[];
}

/**
 * Returns as soon as the sweep is queued -- a full run across every portal
 * takes tens of minutes, so the backend no longer holds the request open
 * for it. Watch progress via getScrapeRuns().
 */
export function triggerScrapeAll(mode: "all" | "new") {
  const path = mode === "all" ? "/api/scrape/all-portals" : "/api/scrape/new-all-portals";
  return apiFetch<StartBatchResult>(path, { method: "POST" });
}

export function getScrapeRuns(params: { portal?: string; status?: string } = {}) {
  const qs = new URLSearchParams(params as Record<string, string>).toString();
  return apiFetch<{ runs: any[]; count: number }>(`/api/scrape/runs${qs ? `?${qs}` : ""}`);
}

export interface AssistedSession {
  sessionId: string;
  portal: string;
  url: string;
  instructions?: string;
  expiresAt: string;
  reused?: boolean;
}

export interface AssistedSessionStatus {
  sessionId: string;
  portal: string;
  url: string;
  detectedTenders: number;
  detectedTotal: number | null;
  captchaVisible: boolean;
  verificationRequired: boolean;
  readyForImport: boolean;
  expiresAt: string;
}

export function startAssistedSession(portalKey: string) {
  return apiFetch<AssistedSession>(`/api/scrape/assisted/${portalKey}/start`, { method: "POST" });
}

export function getAssistedSessionStatus(sessionId: string) {
  return apiFetch<AssistedSessionStatus>(`/api/scrape/assisted/${sessionId}/status`);
}

export function importAssistedSession(sessionId: string) {
  return apiFetch<{
    runId: string;
    portal: string;
    pagesScanned: number;
    found: number;
    inserted: number;
    updated: number;
    skipped: number;
    statedTotal: number | null;
  }>(`/api/scrape/assisted/${sessionId}/import`, { method: "POST" });
}

export function cancelAssistedSession(sessionId: string) {
  return apiFetch<{ cancelled: boolean }>(`/api/scrape/assisted/${sessionId}/cancel`, { method: "POST" });
}

export interface TenderRow {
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
  publishedDate: string | null;
  closingDate: string | null;
  tenderURL: string;
  documentURL: string | null;
  estimatedValue: string | number | null;
  emdAmount: string | number | null;
  aiSummary: string | null;
  aiCategory: string | null;
  aiKeywords: string[];
  eligibilityCriteria: string | null;
  technicalSpecifications: string | null;
  requiredDocuments: string[];
  /** Files listed by the portal; some portals require a CAPTCHA to download them. */
  documents: { name: string; description?: string; size?: string }[] | null;
  /** Files already saved on this server. */
  documentPaths: string[];
  /** How the tender matched a search: keyword, ai, meaning, partial, some-words, fuzzy, reference. */
  matchType?: string | null;
}

export type SearchSort = "relevance" | "closing" | "newest" | "value";

export function tenderDocumentUrl(tenderId: string, index: number) {
  return `${API_BASE}/api/tenders/${encodeURIComponent(tenderId)}/documents/${index}`;
}

export function enrichTender(id: string) {
  return apiFetch<{ summarised: boolean; documentSaved: boolean; tender: TenderRow }>(`/api/tenders/${encodeURIComponent(id)}/enrich`, { method: "POST" });
}

export interface SearchResponse {
  data: TenderRow[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
  totalMatching: number;
  source: string;
  searchedAt: string;
  semanticApplied: boolean;
  /** "exact" unless no tender matched every word and closer-than-nothing matches are shown. */
  matchQuality?: "exact" | "partial" | "some-words" | "fuzzy";
  /** Other terms the local AI searched for; "pending" while it is still working on them. */
  aiExpansion?: { status: "pending" | "ready" | "failed"; terms: string[] } | null;
  appliedFilters: { state?: string; minValue?: number; maxValue?: number; closingBefore?: string };
}

export function searchTenders(
  params: {
    q?: string;
    portals?: string[];
    keywords?: string[];
    relevance?: string;
    state?: string;
    category?: string;
    department?: string;
    minValue?: number;
    maxValue?: number;
    page?: number;
    limit?: number;
    semantic?: boolean;
    sort?: SearchSort;
    toDate?: string;
  },
  signal?: AbortSignal
) {
  const qs = new URLSearchParams();
  if (params.q) qs.set("q", params.q);
  if (params.portals?.length) qs.set("portals", params.portals.join(","));
  if (params.keywords?.length) qs.set("keywords", params.keywords.join(","));
  if (params.relevance) qs.set("relevance", params.relevance);
  if (params.state) qs.set("state", params.state);
  if (params.category) qs.set("category", params.category);
  if (params.department) qs.set("department", params.department);
  if (params.minValue !== undefined) qs.set("minValue", String(params.minValue));
  if (params.maxValue !== undefined) qs.set("maxValue", String(params.maxValue));
  if (params.semantic !== undefined) qs.set("semantic", String(params.semantic));
  if (params.sort) qs.set("sort", params.sort);
  if (params.toDate) qs.set("toDate", params.toDate);
  qs.set("page", String(params.page ?? 1));
  qs.set("limit", String(params.limit ?? PAGE_SIZE));
  return apiFetch<SearchResponse>(`/api/tenders/search?${qs.toString()}`, { signal });
}

export function getHealth() {
  return apiFetch<{ status: string; database: string }>("/health");
}

export interface AuthUser {
  id: string;
  email: string;
  role: string;
}

export function registerAccount(email: string, password: string) {
  return apiFetch<AuthUser>("/api/auth/register", { method: "POST", body: JSON.stringify({ email, password }) });
}

export function login(email: string, password: string) {
  return apiFetch<AuthUser>("/api/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
}

export function logout() {
  return apiFetch<{ loggedOut: boolean }>("/api/auth/logout", { method: "POST" });
}

export function getCurrentUser() {
  return apiFetch<AuthUser>("/api/auth/me");
}

export interface AdminSession {
  id: string;
  email: string;
  role: string;
  ipAddress: string | null;
  active: boolean;
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
}

export function getAdminSessions() {
  return apiFetch<{ sessions: AdminSession[]; count: number }>("/api/admin/sessions");
}

export function permanentlyDeleteTender(id: string) {
  return apiFetch<{ deleted: true; portal: string; tenderId: string; permanentlySuppressed: true }>(
    `/api/tenders/${encodeURIComponent(id)}`,
    { method: "DELETE" }
  );
}

export function revokeAdminSession(sessionId: string) {
  return apiFetch<{ revoked: boolean }>(`/api/admin/sessions/${encodeURIComponent(sessionId)}/revoke`, { method: "POST" });
}

export interface AdminUser {
  id: string;
  email: string;
  role: "admin" | "user";
  loginMethods: string[];
  sessionCount: number;
  alertCount: number;
  alertsActive: boolean;
  alertKeywords: string[];
  createdAt: string;
  updatedAt: string;
}

export function getAdminUsers() {
  return apiFetch<{ users: AdminUser[]; count: number }>("/api/admin/users");
}

export function updateAdminUserRole(userId: string, role: "admin" | "user") {
  return apiFetch<{ updated: true; id: string; role: "admin" | "user" }>(
    `/api/admin/users/${encodeURIComponent(userId)}/role`,
    { method: "PUT", body: JSON.stringify({ role }) }
  );
}

export interface AlertSubscription {
  deliveryEmail: string;
  keywords: string[];
  active: boolean;
}

export interface AlertHistoryEntry {
  id: string;
  portal: string;
  tenderId: string;
  title: string;
  sentAt: string;
}

export function getAlertSubscription() {
  return apiFetch<AlertSubscription>("/api/alerts/subscription");
}

export function saveAlertSubscription(deliveryEmail: string, keywords: string[], active: boolean) {
  return apiFetch<AlertSubscription>("/api/alerts/subscription", {
    method: "PUT",
    body: JSON.stringify({ deliveryEmail, keywords, active }),
  });
}

export function getAlertHistory() {
  return apiFetch<{ history: AlertHistoryEntry[]; count: number }>("/api/alerts/history");
}

export interface BackupSummary {
  name: string;
  createdAt: string;
  sizeBytes: number;
}

export function getBackups() {
  return apiFetch<{ backups: BackupSummary[]; count: number }>("/api/admin/backups");
}

export function runBackupNow() {
  return apiFetch<{ dir: string; counts: Record<string, number> }>("/api/admin/backups/run", { method: "POST" });
}

export interface AdminMailSettings {
  enabled: boolean;
  host: string;
  port: number;
  secure: boolean;
  username: string;
  fromEmail: string;
  passwordConfigured: boolean;
  source: "database" | "environment";
  updatedAt?: string;
}

export function getAdminMailSettings() {
  return apiFetch<AdminMailSettings>("/api/admin/mail-settings");
}

export function saveAdminMailSettings(settings: Omit<AdminMailSettings, "passwordConfigured" | "source" | "updatedAt"> & { password?: string }) {
  return apiFetch<AdminMailSettings>("/api/admin/mail-settings", {
    method: "PUT",
    body: JSON.stringify(settings),
  });
}

export function sendAdminTestEmail(to: string) {
  return apiFetch<{ sent: true; to: string }>("/api/admin/mail-settings/test", {
    method: "POST",
    body: JSON.stringify({ to }),
  });
}

export function runAdminAlertCycle() {
  return apiFetch<{ usersNotified: number; tendersSent: number }>("/api/admin/alerts/run", {
    method: "POST",
  });
}
