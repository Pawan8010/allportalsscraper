import { StatsResponse } from "@/lib/api";
import { SkeletonBar } from "@/components/Skeleton";

function fmt(n: number | undefined) {
  return (n ?? 0).toLocaleString("en-IN");
}

const lastScrape = (s: StatsResponse) =>
  s.lastScrapeAt
    ? `Last update ${new Date(s.lastScrapeAt).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" })}`
    : "No update yet";

const FIGURES: { key: "totalTenders" | "newToday" | "relevantOpen" | "relevantClosingSoon" | "gemListedTotal"; label: string; hot?: boolean; hint: (s: StatsResponse) => string }[] = [
  { key: "totalTenders", label: "Open tenders", hint: (s) => `From ${fmt(s.portalsEnabled)} portals` },
  { key: "newToday", label: "New today", hint: lastScrape },
  { key: "relevantOpen", label: "Relevant to you", hint: () => "Defence and surveillance" },
  { key: "relevantClosingSoon", label: "Relevant, closing soon", hot: true, hint: () => "Within 7 days" },
  { key: "gemListedTotal", label: "Listed on GeM", hint: () => "Total the portal reports" },
];

/** What the local model is doing, in words a buyer can check. */
function aiStatus(ai: NonNullable<StatsResponse["ai"]>): { value: string; hint: string } {
  if (!ai.enabled) return { value: "Off", hint: "Keyword search only" };
  if (!ai.available) {
    return {
      value: "Offline",
      hint: ai.missingModels.length ? `Model not installed: ${ai.missingModels.join(", ")}` : "Ollama is not running. Keyword search only",
    };
  }
  const pending = ai.embeddingsPending > 0 ? `, ${fmt(ai.embeddingsPending)} queued` : "";
  return { value: "Online", hint: `${ai.model} · ${fmt(ai.indexed)} indexed${pending} · ${fmt(ai.summarised)} summarised` };
}

export default function StatsBar({ stats, loading }: { stats: StatsResponse | null; loading: boolean }) {
  const pending = loading || !stats;
  const ai = stats?.ai ? aiStatus(stats.ai) : null;
  return (
    <div className="stats-grid">
      {FIGURES.map(({ key, label, hint, hot }) => (
        <div className={`stat-card ${hot ? "hot" : ""}`} key={key}>
          <div className="stat-label">{label}</div>
          <div className="stat-value">{pending ? <SkeletonBar width={90} height={24} /> : fmt(stats[key])}</div>
          <div className="stat-hint">{pending ? <SkeletonBar width={110} height={12} /> : hint(stats)}</div>
        </div>
      ))}
      <div className={`stat-card ai-card ${ai?.value === "Online" ? "online" : ""}`} title="Runs on this server through Ollama. No tender text leaves the machine.">
        <div className="stat-label">Local AI</div>
        <div className="stat-value">{pending ? <SkeletonBar width={90} height={24} /> : ai?.value ?? "Unknown"}</div>
        <div className="stat-hint">{pending ? <SkeletonBar width={110} height={12} /> : ai?.hint ?? "Status not reported"}</div>
      </div>
    </div>
  );
}
