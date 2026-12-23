import { useEffect, useRef, useState } from "react";
import { Loader2, PlayCircle, CheckCircle2, XCircle, PauseCircle, HelpCircle, ExternalLink, Download, Ban, List } from "lucide-react";
import {
  PortalSummary,
  triggerScrapePortal,
  startAssistedSession,
  getAssistedSessionStatus,
  importAssistedSession,
  cancelAssistedSession,
  AssistedSessionStatus,
} from "@/lib/api";
import { useToast } from "@/lib/toast";

interface Props {
  portals: PortalSummary[];
  loading: boolean;
  error: string | null;
  onScrapeTriggered: () => void;
  onViewTenders: (portalKey: string) => void;
}

function statusBadge(p: PortalSummary) {
  if (!p.enabled && !p.supportsAssistedScrape) return <span className="badge muted"><PauseCircle size={12} />Switched off</span>;
  if (p.running) return <span className="badge warning"><Loader2 size={12} className="spin" />Running</span>;
  if (!p.lastRun) return <span className="badge muted"><HelpCircle size={12} />Never run</span>;
  if (p.lastRun.status === "success") return <span className="badge success"><CheckCircle2 size={12} />OK</span>;
  if (p.lastRun.status === "failed") return <span className="badge danger"><XCircle size={12} />Failed</span>;
  return <span className="badge muted">{p.lastRun.status}</span>;
}

function fmt(n: number) {
  return n.toLocaleString("en-IN");
}

export default function PortalStatusPanel({ portals, loading, error, onScrapeTriggered, onViewTenders }: Props) {
  const toast = useToast();
  const [assistedSessions, setAssistedSessions] = useState<Record<string, AssistedSessionStatus>>({});
  const [assistedBusy, setAssistedBusy] = useState<string | null>(null);
  const pollTimers = useRef<Record<string, ReturnType<typeof setInterval>>>({});
  // Tracks portals whose visible rows have already triggered an automatic
  // import, so a session that keeps polling after import started (or whose
  // rows flicker between 0 and >0 while the portal's own page re-renders)
  // can't fire a second overlapping import for the same session.
  const autoImported = useRef<Set<string>>(new Set());

  useEffect(() => {
    const timers = pollTimers.current;
    return () => {
      Object.values(timers).forEach(clearInterval);
    };
  }, []);

  function pollSession(portalKey: string, sessionId: string) {
    if (pollTimers.current[portalKey]) clearInterval(pollTimers.current[portalKey]);
    pollTimers.current[portalKey] = setInterval(async () => {
      try {
        const status = await getAssistedSessionStatus(sessionId);
        setAssistedSessions((prev) => ({ ...prev, [portalKey]: status }));

        // The human's only manual step is solving the CAPTCHA -- once it's
        // gone and real rows are on screen, import right away instead of
        // waiting for a separate button click. Guarded by autoImported so
        // a session isn't imported twice if rows are still visible on the
        // next poll tick while the first import is already in flight.
        if (status.readyForImport && !autoImported.current.has(portalKey)) {
          autoImported.current.add(portalKey);
          clearInterval(pollTimers.current[portalKey]);
          delete pollTimers.current[portalKey];
          void handleImportAssisted(portalKey, sessionId);
        }
      } catch {
        clearInterval(pollTimers.current[portalKey]);
        delete pollTimers.current[portalKey];
        setAssistedSessions((prev) => {
          const next = { ...prev };
          delete next[portalKey];
          return next;
        });
      }
    }, 3000);
  }

  async function handleScrape(key: string) {
    try {
      await triggerScrapePortal(key, "incremental");
      toast.success(`Scrape started for ${key}`);
      onScrapeTriggered();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to start scrape");
    }
  }

  async function handleStartAssisted(key: string) {
    setAssistedBusy(key);
    try {
      const session = await startAssistedSession(key);
      const status = await getAssistedSessionStatus(session.sessionId);
      setAssistedSessions((prev) => ({ ...prev, [key]: status }));
      autoImported.current.delete(key);
      pollSession(key, session.sessionId);
      toast.info(
        key === "ireps"
          ? "IREPS opened — complete the official mobile OTP flow and show tender results. Import will then start automatically."
          : "Browser window opened — solve the CAPTCHA there. Results import automatically once it's gone."
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to open assisted session");
    } finally {
      setAssistedBusy(null);
    }
  }

  async function handleImportAssisted(key: string, sessionIdOverride?: string) {
    const sessionId = sessionIdOverride ?? assistedSessions[key]?.sessionId;
    if (!sessionId) return;
    setAssistedBusy(key);
    try {
      const result = await importAssistedSession(sessionId);
      clearInterval(pollTimers.current[key]);
      delete pollTimers.current[key];
      autoImported.current.delete(key);
      setAssistedSessions((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      const totalNote = result.statedTotal ? ` (portal reports ${result.statedTotal.toLocaleString("en-IN")} total)` : "";
      toast.success(`Imported ${result.found} tender(s) from ${result.pagesScanned} page(s)${totalNote}.`);
      onScrapeTriggered();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to import visible tenders");
      autoImported.current.delete(key); // allow another attempt (manual or auto) after a failure
    } finally {
      setAssistedBusy(null);
    }
  }

  async function handleCancelAssisted(key: string) {
    const session = assistedSessions[key];
    if (!session) return;
    setAssistedBusy(key);
    try {
      await cancelAssistedSession(session.sessionId);
    } catch {
      /* ignore -- clearing local state regardless */
    } finally {
      clearInterval(pollTimers.current[key]);
      delete pollTimers.current[key];
      autoImported.current.delete(key);
      setAssistedSessions((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      setAssistedBusy(null);
    }
  }

  if (loading) return <div className="loading-state">Loading portal status…</div>;
  if (error) return <div className="error-state">Unable to load portal status — {error}</div>;
  if (portals.length === 0) return <div className="empty-state">No portals configured.</div>;

  return (
    <div className="portal-grid">
      {portals.map((p) => {
        const stated = p.lastRun?.statedTotal;
        const gap = stated != null && stated > p.tenderCount ? stated - p.tenderCount : 0;
        const storedExceedsSnapshot = stated != null && stated > 0 && p.tenderCount > stated;
        // Only meaningful when the portal reports its own total; otherwise
        // there's nothing to measure coverage against.
        const coverage = stated != null && stated > 0 ? Math.min(100, (p.tenderCount / stated) * 100) : null;
        const session = assistedSessions[p.key];
        const busy = assistedBusy === p.key;
        const failed = p.lastRun?.status === "failed";

        return (
          <div className={`portal-card ${p.running ? "running" : ""} ${failed ? "failed" : ""}`} key={p.key}>
            <div className="portal-card-head">
              <h3 title={p.name}>{p.name}</h3>
              {statusBadge(p)}
            </div>

            <div className="portal-card-metric">
              <span className="metric-value">{fmt(p.tenderCount)}</span>
              <span className="metric-label">tenders stored</span>
            </div>

            {coverage !== null && !storedExceedsSnapshot ? (
              <div className="coverage">
                <div className="coverage-bar">
                  <div
                    className={`coverage-fill ${gap > 0 ? "partial" : "complete"}`}
                    style={{ width: `${coverage}%` }}
                  />
                </div>
                <div className="coverage-legend">
                  <span>{coverage.toFixed(0)}% of {fmt(stated!)} reported</span>
                  {gap > 0 && <span className="coverage-gap">{fmt(gap)} to go</span>}
                </div>
              </div>
            ) : storedExceedsSnapshot ? (
              <div className="coverage snapshot-covered">
                <div className="coverage-bar"><div className="coverage-fill complete" style={{ width: "100%" }} /></div>
                <div className="coverage-legend">
                  <span>Portal lists {fmt(stated!)}</span>
                  <span className="coverage-history">{fmt(p.tenderCount)} unique stored</span>
                </div>
              </div>
            ) : (
              <div className="coverage-none">Portal does not report a total</div>
            )}

            <dl className="portal-card-facts">
              <div>
                <dt>Scraper</dt>
                <dd>
                  {p.enabled && p.supportsAssistedScrape
                    ? "Automatic, or with your login"
                    : p.enabled
                    ? "Automatic"
                    : p.supportsAssistedScrape
                    ? "With your login"
                    : "Switched off"}
                </dd>
              </div>
              <div>
                <dt>Last success</dt>
                <dd>
                  {p.lastSuccessfulScrapeAt
                    ? new Date(p.lastSuccessfulScrapeAt).toLocaleString("en-IN", {
                      timeZone: "Asia/Kolkata",
                        day: "2-digit",
                        month: "short",
                        hour: "2-digit",
                        minute: "2-digit",
                      })
                    : "Never"}
                </dd>
              </div>
            </dl>

            {failed && p.lastRun?.errorMessage && (
              <p className="portal-card-error" title={p.lastRun.errorMessage}>
                {p.lastRun.errorMessage}
              </p>
            )}

            <div className="portal-card-actions">
              <button
                className="btn small secondary"
                disabled={p.tenderCount === 0}
                onClick={() => onViewTenders(p.key)}
                title={p.tenderCount === 0 ? "No stored tenders from this portal yet" : `View ${fmt(p.tenderCount)} stored tenders`}
              >
                <List size={12} />
                View tenders
              </button>

              {p.enabled && (
                <button className="btn small secondary" disabled={p.running} onClick={() => handleScrape(p.key)}>
                  {p.running ? <Loader2 size={12} className="spin" /> : <PlayCircle size={12} />}
                  Scrape
                </button>
              )}

              {p.supportsAssistedScrape && session && (
                <>
                  <button className="btn small" disabled={busy} onClick={() => handleImportAssisted(p.key)}>
                    {busy ? <Loader2 size={12} className="spin" /> : <Download size={12} />}
                    Import Pages
                  </button>
                  <button className="btn small secondary" disabled={busy} onClick={() => handleCancelAssisted(p.key)}>
                    <Ban size={12} />
                    Cancel
                  </button>
                  <span className="assisted-hint">
                    {session.verificationRequired
                      ? "Complete mobile OTP in the IREPS window"
                      : session.captchaVisible
                      ? "CAPTCHA shown"
                      : busy
                      ? "Importing automatically…"
                      : `${session.detectedTenders} rows visible${
                          session.detectedTotal ? ` (portal reports ${session.detectedTotal.toLocaleString("en-IN")} total)` : ""
                        }`}
                  </span>
                </>
              )}

              {p.supportsAssistedScrape && !session && (
                <button className="btn small secondary" disabled={busy} onClick={() => handleStartAssisted(p.key)}>
                  {busy ? <Loader2 size={12} className="spin" /> : <ExternalLink size={12} />}
                  {p.key === "ireps" ? "Open IREPS & Verify" : p.enabled ? "Deep Scrape" : "Open CAPTCHA"}
                </button>
              )}

              {!p.enabled && !p.supportsAssistedScrape && <span className="assisted-hint">Switched off in settings</span>}
            </div>
          </div>
        );
      })}
    </div>
  );
}
