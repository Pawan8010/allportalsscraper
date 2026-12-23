import { ReactNode, useState } from "react";
import {
  Search,
  Radar,
  History,
  Layers,
  RefreshCw,
  Loader2,
  ShieldCheck,
  Menu,
  X,
  Users,
  LogOut,
  BellRing,
} from "lucide-react";
import { useAuth } from "@/lib/authContext";

export type View = "search" | "portals" | "activity" | "alerts" | "sessions";

interface NavItem {
  id: View;
  label: string;
  icon: typeof Search;
  count?: number;
  live?: boolean;
}

interface Props {
  view: View;
  onViewChange: (v: View) => void;
  navCounts: { search: number; portals: number; activity: number };
  /** Number of portals currently mid-scrape -- drives the live indicator. */
  activeRuns: number;
  scrapingBatch: boolean;
  onScrapeAll: (mode: "all" | "new") => void;
  lastUpdated: Date | null;
  subtitle: string;
  children: ReactNode;
}

const TITLES: Record<View, string> = {
  search: "Find tenders",
  portals: "Portals",
  activity: "Activity",
  alerts: "Email alerts",
  sessions: "Admin",
};

function fmt(n: number) {
  return n.toLocaleString("en-IN");
}

export default function AppShell({
  view,
  onViewChange,
  navCounts,
  activeRuns,
  scrapingBatch,
  onScrapeAll,
  lastUpdated,
  subtitle,
  children,
}: Props) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const { user, logout } = useAuth();

  const nav: NavItem[] = [
    { id: "search", label: "Search", icon: Search, count: navCounts.search },
    { id: "portals", label: "Portals", icon: Radar, count: navCounts.portals },
    { id: "activity", label: "Activity", icon: History, count: navCounts.activity, live: activeRuns > 0 },
    { id: "alerts", label: "Alerts", icon: BellRing },
  ];
  if (user?.role === "admin") {
    nav.push({ id: "sessions", label: "Admin", icon: Users });
  }

  function pick(v: View) {
    onViewChange(v);
    setMobileOpen(false);
  }

  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobileOpen ? "open" : ""}`}>
        <div className="sidebar-brand">
          <div className="brand-mark">
            <ShieldCheck size={20} />
          </div>
          <div className="brand-text">
            <strong>RRP Groups</strong>
            <span>Tender Intelligence</span>
          </div>
          <button className="sidebar-close" onClick={() => setMobileOpen(false)} aria-label="Close menu">
            <X size={18} />
          </button>
        </div>

        <nav className="sidebar-nav">
          {nav.map((item) => (
            <button
              key={item.id}
              className={`nav-item ${view === item.id ? "active" : ""}`}
              onClick={() => pick(item.id)}
              aria-current={view === item.id ? "page" : undefined}
            >
              <item.icon size={16} />
              <span className="nav-label">{item.label}</span>
              {item.count !== undefined && (
                <span className={`nav-count ${item.live ? "live" : ""}`}>{fmt(item.count)}</span>
              )}
            </button>
          ))}
        </nav>

        <div className="sidebar-section">
          <div className="sidebar-heading">Update tenders</div>
          <button className="btn secondary full" disabled={scrapingBatch} onClick={() => onScrapeAll("new")}>
            {scrapingBatch ? <Loader2 size={15} className="spin" /> : <RefreshCw size={15} />}
            Get new tenders
          </button>
          <button className="btn full" disabled={scrapingBatch} onClick={() => onScrapeAll("all")}>
            {scrapingBatch ? <Loader2 size={15} className="spin" /> : <Layers size={15} />}
            Full update
          </button>
        </div>

        <div className="sidebar-footer">
          <div className={`run-indicator ${activeRuns > 0 ? "active" : ""}`}>
            <span className="live-dot" />
            {activeRuns > 0 ? `${activeRuns} portal${activeRuns === 1 ? "" : "s"} updating` : "Up to date"}
          </div>
          {user && (
            <div className="user-menu">
              <span className="user-email" title={user.email}>
                {user.email}
              </span>
              <button className="icon-btn" onClick={() => void logout()} aria-label="Log out" title="Log out">
                <LogOut size={15} />
              </button>
            </div>
          )}
        </div>
      </aside>

      {mobileOpen && <div className="sidebar-scrim" onClick={() => setMobileOpen(false)} />}

      <div className="shell-main">
        <header className="topbar">
          <button className="icon-btn mobile-only" onClick={() => setMobileOpen(true)} aria-label="Open menu">
            <Menu size={18} />
          </button>
          <div className="topbar-title">
            <h1>{TITLES[view]}</h1>
            <p>{subtitle}</p>
          </div>
          <div className="topbar-meta">
            {lastUpdated && (
              <span title={lastUpdated.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}>
                Updated {lastUpdated.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" })}
              </span>
            )}
          </div>
        </header>

        <main className="shell-content">{children}</main>
      </div>
    </div>
  );
}
