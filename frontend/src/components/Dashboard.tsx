import { useEffect, useRef, useState, useCallback } from "react";
import { Loader2, RefreshCw, Search, SlidersHorizontal, Sparkles } from "lucide-react";
import {
  getPortals,
  getStats,
  searchTenders,
  triggerScrapeAll,
  getScrapeRuns,
  PortalSummary,
  StatsResponse,
  TenderRow,
  ApiError,
  PAGE_SIZE,
  SearchSort,
  SearchResponse,
  permanentlyDeleteTender,
} from "@/lib/api";
import { useToast } from "@/lib/toast";
import AppShell, { View } from "./AppShell";
import StatsBar from "./StatsBar";
import PortalFilter from "./PortalFilter";
import TenderCard from "./TenderCard";
import PortalStatusPanel from "./PortalStatusPanel";
import ScrapeProgressTable from "./ScrapeProgressTable";
import SessionsPanel from "./SessionsPanel";
import AlertsPanel from "./AlertsPanel";
import Pagination from "./Pagination";
import { SkeletonTenderList } from "./Skeleton";
import { KEYWORD_CHIPS } from "@/lib/keywordChips";
import { useAuth } from "@/lib/authContext";

const SEARCH_DEBOUNCE_MS = 250;
// While the local AI works out other terms for a query, the search is asked
// again every few seconds, for at most about a minute.
const EXPANSION_POLL_MS = 3_000;
const EXPANSION_MAX_POLLS = 20;

const WEAK_MATCH_NOTE: Record<string, string> = {
  partial: "No tender has every word, so these match the beginnings of your words.",
  "some-words": "No tender has every word, so these match most of them.",
  fuzzy: "No tender has these words, so these are similar spellings.",
};
const VISIBLE_KEYWORDS = 8;

const RELEVANCE_OPTIONS = [
  { id: undefined, label: "All tenders" },
  { id: "relevant", label: "Relevant" },
  { id: "unclassified", label: "Possibly relevant" },
  { id: "irrelevant", label: "Not our products" },
];

function describeApplied(applied: SearchResponse["appliedFilters"] | null): string[] {
  if (!applied) return [];
  const lakh = (n: number) => (n >= 1e7 ? `₹${n / 1e7} crore` : `₹${n / 1e5} lakh`);
  return [
    applied.state && `In ${applied.state}`,
    applied.minValue && `Above ${lakh(applied.minValue)}`,
    applied.maxValue && `Under ${lakh(applied.maxValue)}`,
    applied.closingBefore && `Closing by ${new Date(applied.closingBefore).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" })}`,
  ].filter((label): label is string => Boolean(label));
}

export default function Dashboard() {
  const toast = useToast();
  const { user } = useAuth();
  const [tab, setTab] = useState<View>("search");

  const [portals, setPortals] = useState<PortalSummary[]>([]);
  const [portalsLoading, setPortalsLoading] = useState(true);
  const [portalsError, setPortalsError] = useState<string | null>(null);

  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [statsLoading, setStatsLoading] = useState(true);

  const [selectedPortals, setSelectedPortals] = useState<string[]>([]);
  const [selectedKeywords, setSelectedKeywords] = useState<string[]>([]);
  const [selectedRelevance, setSelectedRelevance] = useState<string | undefined>(undefined);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [stateFilter, setStateFilter] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [departmentFilter, setDepartmentFilter] = useState("");
  const [minValue, setMinValue] = useState("");
  const [maxValue, setMaxValue] = useState("");
  const [closingBy, setClosingBy] = useState("");
  const [sort, setSort] = useState<SearchSort>("relevance");
  const [showAllKeywords, setShowAllKeywords] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [applied, setApplied] = useState<SearchResponse["appliedFilters"] | null>(null);
  const [semanticApplied, setSemanticApplied] = useState(false);
  const [matchQuality, setMatchQuality] = useState<SearchResponse["matchQuality"]>("exact");
  const [aiExpansion, setAiExpansion] = useState<SearchResponse["aiExpansion"]>(null);
  const [expansionPoll, setExpansionPoll] = useState(0);
  const expansionPolls = useRef({ key: "", count: 0 });

  const [results, setResults] = useState<TenderRow[]>([]);
  const [total, setTotal] = useState<number>(0);
  const [totalPages, setTotalPages] = useState<number>(0);
  const [page, setPage] = useState(1);
  const [searchLoading, setSearchLoading] = useState(true);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [deletingTenderId, setDeletingTenderId] = useState<string | null>(null);

  const [runs, setRuns] = useState<any[]>([]);
  const [runsLoading, setRunsLoading] = useState(true);
  const [runsError, setRunsError] = useState<string | null>(null);

  const [scraping, setScraping] = useState<"all" | "new" | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

  // First load of each panel shows its own loading state; background polls
  // (see the effect below) update the same data silently so the page feels
  // live without flickering a spinner over content every few seconds.
  const loadPortals = useCallback(async (opts: { silent?: boolean } = {}) => {
    if (!opts.silent) setPortalsLoading(true);
    setPortalsError(null);
    try {
      const res = await getPortals();
      setPortals(res.portals);
    } catch (err) {
      if (!opts.silent) setPortalsError(err instanceof ApiError ? err.message : "Unknown error");
    } finally {
      if (!opts.silent) setPortalsLoading(false);
    }
  }, []);

  const loadStats = useCallback(async (opts: { silent?: boolean } = {}) => {
    if (!opts.silent) setStatsLoading(true);
    try {
      const res = await getStats();
      setStats(res);
    } catch {
      /* stats are supplementary -- a failure here shouldn't block the rest of the page */
    } finally {
      if (!opts.silent) setStatsLoading(false);
    }
  }, []);

  const loadRuns = useCallback(async (opts: { silent?: boolean } = {}) => {
    if (!opts.silent) setRunsLoading(true);
    if (!opts.silent) setRunsError(null);
    try {
      const res = await getScrapeRuns();
      setRuns(res.runs);
    } catch (err) {
      if (!opts.silent) setRunsError(err instanceof ApiError ? err.message : "Unknown error");
    } finally {
      if (!opts.silent) setRunsLoading(false);
    }
  }, []);

  // Debounce typing into the search box; Enter/the Search button flush this
  // immediately instead (see handleSearchNow) so an explicit request never
  // waits out the timer.
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  // Cancels the previous in-flight search whenever a new one starts, so a
  // slow older request can never resolve after a newer one and overwrite
  // fresher results with stale ones.
  const abortRef = useRef<AbortController | null>(null);

  const runSearch = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setSearchLoading(true);
    setSearchError(null);
    try {
      const res = await searchTenders(
        {
          q: debouncedQuery || undefined,
          portals: selectedPortals.length ? selectedPortals : undefined,
          keywords: selectedKeywords.length ? selectedKeywords : undefined,
          relevance: selectedRelevance,
          state: stateFilter || undefined,
          category: categoryFilter || undefined,
          department: departmentFilter || undefined,
          minValue: minValue === "" ? undefined : Number(minValue),
          maxValue: maxValue === "" ? undefined : Number(maxValue),
          // The chosen day counts in full, in Indian time.
          toDate: closingBy ? new Date(`${closingBy}T23:59:59+05:30`).toISOString() : undefined,
          sort,
          page,
        },
        controller.signal
      );
      setResults(res.data);
      setApplied(res.appliedFilters);
      setSemanticApplied(Boolean(res.semanticApplied));
      setMatchQuality(res.matchQuality ?? "exact");
      setAiExpansion(res.aiExpansion ?? null);
      setTotal(res.totalMatching);
      setTotalPages(res.pagination.totalPages);
    } catch (err) {
      if (err instanceof ApiError && err.aborted) return; // superseded by a newer search
      setSearchError(err instanceof ApiError ? err.message : "Unknown error");
      setResults([]);
      setTotal(0);
      setTotalPages(0);
    } finally {
      if (abortRef.current === controller) setSearchLoading(false);
    }
    // expansionPoll only re-runs the same search once the AI terms are ready.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedQuery, selectedPortals, selectedKeywords, selectedRelevance, stateFilter, categoryFilter, departmentFilter, minValue, maxValue, closingBy, sort, page, expansionPoll]);

  // Ask again while the local AI is still expanding this query.
  useEffect(() => {
    if (aiExpansion?.status !== "pending") return;
    const key = debouncedQuery;
    if (expansionPolls.current.key !== key) expansionPolls.current = { key, count: 0 };
    if (expansionPolls.current.count >= EXPANSION_MAX_POLLS) return;
    const timer = setTimeout(() => {
      expansionPolls.current.count += 1;
      setExpansionPoll((n) => n + 1);
    }, EXPANSION_POLL_MS);
    return () => clearTimeout(timer);
  }, [aiExpansion, debouncedQuery]);

  const refreshAll = useCallback(
    (opts: { silent?: boolean } = {}) => {
      loadPortals(opts);
      loadStats(opts);
      loadRuns(opts);
      setLastUpdated(new Date());
    },
    [loadPortals, loadStats, loadRuns]
  );

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    runSearch();
  }, [runSearch]);

  // Keep scrape activity responsive without repeatedly reloading every
  // dashboard dataset while a tab is hidden or the user is reading results.
  const pollingRef = useRef(refreshAll);
  pollingRef.current = refreshAll;
  useEffect(() => {
    let ticks = 0;
    const interval = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      // Runs and portal status need frequent updates during a scrape; the
      // aggregate stats query is heavier and changes much less often.
      loadPortals({ silent: true });
      loadRuns({ silent: true });
      ticks += 1;
      if (ticks % 4 === 0) loadStats({ silent: true });
    }, 15000);
    return () => clearInterval(interval);
  }, [loadPortals, loadRuns, loadStats]);

  function toggleKeyword(k: string) {
    setPage(1);
    setSelectedKeywords((prev) => (prev.includes(k) ? prev.filter((x) => x !== k) : [...prev, k]));
  }

  // Portal cards are an operational view; this creates the direct bridge to
  // the searchable local database rather than making people manually find
  // the same portal chip again in the Search tab.
  function showPortalTenders(portalKey: string) {
    setSelectedPortals([portalKey]);
    setPage(1);
    setTab("search");
  }

  /** Every filter change starts again from page one. */
  function change<T>(set: (value: T) => void) {
    return (value: T) => {
      setPage(1);
      set(value);
    };
  }

  function clearFilters() {
    setPage(1);
    setSelectedPortals([]);
    setSelectedKeywords([]);
    setSelectedRelevance(undefined);
    for (const reset of [setStateFilter, setCategoryFilter, setDepartmentFilter, setMinValue, setMaxValue, setClosingBy]) reset("");
  }

  /** Explicit Enter/Search-button path: skip the debounce timer entirely. */
  function handleSearchNow() {
    setPage(1);
    setDebouncedQuery(query);
  }

  async function handleScrapeAll(mode: "all" | "new") {
    setScraping(mode);
    try {
      const res = await triggerScrapeAll(mode);
      if (!res.accepted) {
        toast.info("An update is already running. See its progress under Activity.");
      } else {
        const busy = res.skipped.filter((s) => s.reason === "already-running").length;
        // Report what actually happened: a sweep that skipped half the
        // portals because the scheduler already has them is a normal
        // outcome, not a silent partial failure.
        toast.success(
          `Started ${res.started.length} portal${res.started.length === 1 ? "" : "s"}` +
            (busy > 0 ? ` — ${busy} already scraping` : "") +
            ". Progress appears under Activity."
        );
      }
      refreshAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to start scrape");
    } finally {
      setScraping(null);
    }
  }

  async function handleDeleteTender(tender: TenderRow) {
    if (!window.confirm(`Permanently delete ${tender.tenderId}? It will be blocked from every future scrape.`)) return;
    setDeletingTenderId(tender.id);
    try {
      await permanentlyDeleteTender(tender.id);
      setResults((current) => current.filter((item) => item.id !== tender.id));
      setTotal((current) => Math.max(0, current - 1));
      toast.success(`${tender.tenderId} deleted and permanently blocked from re-scraping.`);
      void loadStats({ silent: true });
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not delete tender.");
    } finally {
      setDeletingTenderId(null);
    }
  }

  const enabledCount = portals.filter((p) => p.enabled).length;
  const gapToScrape = stats && stats.totalReported > stats.totalTenders ? stats.totalReported - stats.totalTenders : 0;
  const activeRuns = runs.filter((r) => r.status === "running").length;
  // The batch keeps running long after the trigger request returns, so the
  // button reflects real in-flight work (polled every 6s) rather than just
  // the brief moment the POST was in flight.
  const batchBusy = scraping !== null || activeRuns > 0;

  const subtitle = portalsLoading
    ? "Loading portals…"
    : portalsError
    ? "Portal status unavailable"
    : tab === "search"
    ? `${stats ? stats.totalTenders.toLocaleString("en-IN") : "—"} open tenders from ${enabledCount} portals`
    : tab === "portals"
    ? `${enabledCount} of ${portals.length} portals update automatically`
    : `${runs.length} recent run${runs.length === 1 ? "" : "s"}${activeRuns > 0 ? ` — ${activeRuns} in progress` : ""}`;

  return (
    <AppShell
      view={tab}
      onViewChange={setTab}
      navCounts={{ search: total, portals: enabledCount, activity: runs.length }}
      activeRuns={activeRuns}
      scrapingBatch={batchBusy}
      onScrapeAll={handleScrapeAll}
      lastUpdated={lastUpdated}
      subtitle={subtitle}
    >
      {tab === "search" && (
        <>
          <section className="search-hero">
            <div className="search-bar">
              <div className="search-field">
                <Search size={20} />
                <input
                  className="input"
                  aria-label="Search tenders"
                  placeholder="Product, tender ID, department or state"
                  value={query}
                  onChange={(e) => change(setQuery)(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleSearchNow()}
                />
              </div>
              <button className="btn" onClick={handleSearchNow}>Search</button>
            </div>
            <p className="search-hint">Try “CCTV camera in Kerala under 50 lakh” or “drone closing this week”</p>
            <div className="chip-row">
              {KEYWORD_CHIPS.filter((k, i) => showAllKeywords || i < VISIBLE_KEYWORDS || selectedKeywords.includes(k)).map((k) => (
                <button key={k} type="button" aria-pressed={selectedKeywords.includes(k)} className={`chip ${selectedKeywords.includes(k) ? "active" : ""}`} onClick={() => toggleKeyword(k)}>
                  {k}
                </button>
              ))}
              <button type="button" className="link-btn" onClick={() => setShowAllKeywords((v) => !v)}>
                {showAllKeywords ? "Show fewer" : `Show all ${KEYWORD_CHIPS.length}`}
              </button>
            </div>
          </section>

          <StatsBar stats={stats} loading={statsLoading} />

          <div className="search-layout">
            <aside className={`card filters ${filtersOpen ? "open" : ""}`}>
              <div className="filters-head">
                <h2 className="section-title">Filters</h2>
                <button type="button" className="link-btn" onClick={clearFilters}>Clear all</button>
              </div>
              <fieldset>
                <legend>Show</legend>
                {RELEVANCE_OPTIONS.map((option) => (
                  <label className="option" key={option.label}>
                    <input type="radio" name="relevance" checked={selectedRelevance === option.id} onChange={() => change(setSelectedRelevance)(option.id)} />
                    {option.label}
                  </label>
                ))}
              </fieldset>
              <label className="field"><span>State or city</span><input className="input" value={stateFilter} onChange={(e) => change(setStateFilter)(e.target.value)} /></label>
              <label className="field"><span>Category or specification</span><input className="input" value={categoryFilter} onChange={(e) => change(setCategoryFilter)(e.target.value)} /></label>
              <label className="field"><span>Department</span><input className="input" value={departmentFilter} onChange={(e) => change(setDepartmentFilter)(e.target.value)} /></label>
              <fieldset>
                <legend>Estimated value in rupees</legend>
                <div className="field-pair">
                  <input className="input" inputMode="numeric" aria-label="Lowest value" placeholder="From" value={minValue} onChange={(e) => change(setMinValue)(e.target.value.replace(/[^\d.]/g, ""))} />
                  <input className="input" inputMode="numeric" aria-label="Highest value" placeholder="To" value={maxValue} onChange={(e) => change(setMaxValue)(e.target.value.replace(/[^\d.]/g, ""))} />
                </div>
              </fieldset>
              <label className="field"><span>Closing on or before</span><input className="input" type="date" value={closingBy} onChange={(e) => change(setClosingBy)(e.target.value)} /></label>
              <PortalFilter portals={portals} selected={selectedPortals} onChange={change(setSelectedPortals)} />
            </aside>

            <section aria-busy={searchLoading}>
              <div className="results-head">
                <h2>{searchError ? "Results" : searchLoading && results.length === 0 ? "Searching…" : `${total.toLocaleString("en-IN")} tender${total === 1 ? "" : "s"}`}</h2>
                <button type="button" className="btn small secondary filters-toggle" aria-expanded={filtersOpen} onClick={() => setFiltersOpen((v) => !v)}>
                  <SlidersHorizontal size={16} /> Filters
                </button>
                <select className="select" aria-label="Sort results" value={sort} onChange={(e) => change(setSort)(e.target.value as SearchSort)}>
                  <option value="relevance">Best match first</option>
                  <option value="closing">Closing soonest</option>
                  <option value="newest">Newest first</option>
                  <option value="value">Highest value</option>
                </select>
              </div>
              {(describeApplied(applied).length > 0 || semanticApplied || aiExpansion?.status === "pending" || Boolean(aiExpansion?.terms.length)) && (
                <div className="applied">
                  {describeApplied(applied).length > 0 && <>From your search: {describeApplied(applied).map((label) => <span className="badge" key={label}>{label}</span>)}</>}
                  {semanticApplied && (
                    <span className="badge ai" title="The local AI also matched tenders that describe the same item in other words.">
                      <Sparkles size={13} /> Includes matches by meaning
                    </span>
                  )}
                  {aiExpansion?.status === "pending" && (
                    <span className="badge ai" title="The local AI model is working out the words tenders use for this. Results update when it is done.">
                      <Loader2 size={13} className="spin" /> Local AI is finding related terms…
                    </span>
                  )}
                  {aiExpansion?.status === "ready" && aiExpansion.terms.length > 0 && (
                    <>
                      <span title="Suggested by the local AI model and searched as well.">AI also searched for:</span>
                      {aiExpansion.terms.map((term) => (
                        <span className="badge ai" key={term}>{term}</span>
                      ))}
                    </>
                  )}
                </div>
              )}
              {!searchLoading && results.length > 0 && matchQuality && WEAK_MATCH_NOTE[matchQuality] && (
                <div className="applied weak-match">{WEAK_MATCH_NOTE[matchQuality]}</div>
              )}
              {/* Earlier results stay on screen while the next ones load. */}
              {searchLoading && results.length === 0 && <SkeletonTenderList />}
              {!searchLoading && searchError && (
                <div className="error-state">
                  Results could not be loaded: {searchError}{" "}
                  <button className="btn small secondary" onClick={() => runSearch()}>Try again</button>
                </div>
              )}
              {!searchLoading && !searchError && results.length === 0 && (
                <div className="empty-state">No open tenders match. Try fewer words, or clear the filters.</div>
              )}
              {!searchError && results.map((t) => <TenderCard key={t.id} tender={t} canDelete={user?.role === "admin"} deleting={deletingTenderId === t.id} onDelete={handleDeleteTender} />)}
              {!searchError && results.length > 0 && (
                <Pagination page={page} totalPages={totalPages} total={total} pageSize={PAGE_SIZE} onPageChange={setPage} />
              )}
            </section>
          </div>
        </>
      )}

      {tab === "portals" && (
        <>
        {gapToScrape > 0 && (
          <div className="banner">
            <RefreshCw size={18} />
            <span>
              Portals list <strong>{stats!.totalReported.toLocaleString("en-IN")}</strong> tenders and <strong>{stats!.totalTenders.toLocaleString("en-IN")}</strong> are stored. Run a full update to collect the rest.
            </span>
          </div>
        )}
        <PortalStatusPanel
          portals={portals}
          loading={portalsLoading}
          error={portalsError}
          onScrapeTriggered={refreshAll}
          onViewTenders={showPortalTenders}
        />
        </>
      )}

      {tab === "activity" && (
        <div className="card">
          <div className="section-title">Recent updates</div>
          <ScrapeProgressTable runs={runs} loading={runsLoading} error={runsError} />
        </div>
      )}

      {tab === "alerts" && <AlertsPanel />}

      {tab === "sessions" && <SessionsPanel />}
    </AppShell>
  );
}
