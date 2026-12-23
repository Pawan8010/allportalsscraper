import { useState } from "react";
import { Building2, MapPin, ExternalLink, ChevronDown, ChevronUp, Trash2, FileText, Sparkles } from "lucide-react";
import { TenderRow, enrichTender, tenderDocumentUrl } from "@/lib/api";
import { useToast } from "@/lib/toast";

// GeM "custom bid" titles are sometimes a single comma-separated list of
// every line item on the bid (real data, not a parsing bug) and can run to
// dozens of items. Clamping keeps the results list scannable; the toggle
// lets anyone who actually needs the full item list read it in place
// instead of leaving the page.
const CLAMP_LENGTH = 140;

const DAY_MS = 24 * 60 * 60 * 1000;

// A few portals have an established short form that suffix-stripping alone
// can't reconstruct ("Government e-Marketplace" isn't "GeM" by any regex).
const PORTAL_SHORT_NAMES: Record<string, string> = {
  gem: "GeM",
  cppp: "CPPP",
  ireps: "IREPS",
};

/** "Maharashtra eProcurement" -> "Maharashtra"; "Coal India e-Procurement" -> "Coal India". */
function shortPortalName(portalKey: string, portalName: string): string {
  if (PORTAL_SHORT_NAMES[portalKey]) return PORTAL_SHORT_NAMES[portalKey];
  const stripped = portalName
    .replace(/\s*\([^)]*\)\s*/g, " ")
    .replace(/\s*e-?Procurement(\s+(System|Portal))?\s*/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return stripped || portalName;
}

function closingUrgency(closingDate: string | null): "closed" | "urgent" | "soon" | "normal" | null {
  if (!closingDate) return null;
  const diff = new Date(closingDate).getTime() - Date.now();
  if (diff < 0) return "closed";
  if (diff <= DAY_MS) return "urgent";
  if (diff <= 3 * DAY_MS) return "soon";
  return "normal";
}

function rupees(value: string | number): string {
  const n = Number(value);
  if (n >= 1e7) return `₹${(n / 1e7).toLocaleString("en-IN", { maximumFractionDigits: 2 })} crore`;
  if (n >= 1e5) return `₹${(n / 1e5).toLocaleString("en-IN", { maximumFractionDigits: 2 })} lakh`;
  return `₹${n.toLocaleString("en-IN")}`;
}

function describeDeadline(closingDate: string | null): { big: string; small: string } {
  if (!closingDate) return { big: "No date", small: "Check the portal" };
  const hours = (new Date(closingDate).getTime() - Date.now()) / 3_600_000;
  if (hours < 0) return { big: "Closed", small: "" };
  if (hours < 24) return { big: `${Math.max(1, Math.floor(hours))} hour${hours < 2 ? "" : "s"}`, small: "left to bid" };
  const days = Math.floor(hours / 24);
  return { big: `${days} day${days === 1 ? "" : "s"}`, small: "left to bid" };
}

function fmtDateTime(iso: string): string {
  return new Date(iso).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function TenderCard({ tender, canDelete = false, deleting = false, onDelete }: { tender: TenderRow; canDelete?: boolean; deleting?: boolean; onDelete?: (tender: TenderRow) => void }) {
  const [expanded, setExpanded] = useState(false);
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const toast = useToast();
  const [enriched, setEnriched] = useState<TenderRow | null>(null);
  const [enriching, setEnriching] = useState(false);
  if (enriched) tender = { ...tender, ...enriched };

  async function handleEnrich() {
    setEnriching(true);
    try {
      const result = await enrichTender(tender.id);
      setEnriched(result.tender);
      if (!result.summarised) toast.info("Document saved, but the local AI could not summarise it.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not summarise this tender.");
    } finally {
      setEnriching(false);
    }
  }

  const documents = tender.documents ?? [];
  const hasDetails = Boolean(tender.eligibilityCriteria || tender.technicalSpecifications || tender.requiredDocuments.length || documents.length);
  const deadline = describeDeadline(tender.closingDate);
  const isLong = tender.title.length > CLAMP_LENGTH;
  const urgency = closingUrgency(tender.closingDate);
  const shortName = shortPortalName(tender.portal, tender.portalName);

  return (
    <article className="tender-card">
      <div className="tender-main">
        <div className="tender-id">
          <span className="badge">{shortName}</span>
          {tender.relevance === "relevant" && <span className="badge success">Relevant</span>}
          {tender.relevance === "unclassified" && <span className="badge">Possibly relevant</span>}
          {tender.matchType === "meaning" && <span className="badge ai" title="Shares no words with your search; the local AI matched it by meaning.">Related by meaning</span>}
          {tender.matchType === "ai" && <span className="badge ai" title="Matched a term the local AI suggested for your search.">AI-suggested term</span>}
          {tender.tenderId}
        </div>
        <h3 className={expanded ? "" : "clamp"}>{tender.title}</h3>
        {isLong && (
          <button type="button" className="expand-toggle" onClick={() => setExpanded((v) => !v)}>
            {expanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
            {expanded ? "Show less" : "Show full title"}
          </button>
        )}

        <div className="meta">
          {tender.organisation && (
            <span>
              <Building2 size={15} />
              {tender.organisation}
            </span>
          )}
          {(tender.location || tender.state) && (
            <span>
              <MapPin size={15} />
              {[tender.location, tender.state].filter(Boolean).join(", ")}
            </span>
          )}
        </div>

        <dl className="figures">
          <div>
            <dt>Estimated value</dt>
            <dd className={tender.estimatedValue == null ? "unknown" : ""}>{tender.estimatedValue == null ? "Not stated" : rupees(tender.estimatedValue)}</dd>
          </div>
          <div>
            <dt>EMD</dt>
            <dd className={tender.emdAmount == null ? "unknown" : ""}>{tender.emdAmount == null ? "Not stated" : rupees(tender.emdAmount)}</dd>
          </div>
        </dl>

        {tender.aiSummary && (
          <div className="ai-summary">
            <Sparkles size={16} />
            <span>{tender.aiSummary}</span>
          </div>
        )}

        {hasDetails && (
          <>
            <button type="button" className="expand-toggle" onClick={() => setDetailsExpanded((value) => !value)}>
              {detailsExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
              {detailsExpanded ? "Hide requirements" : "Eligibility, specifications and documents"}
            </button>
            {detailsExpanded && (
              <div className="structured-detail-grid">
                {tender.department && tender.department !== tender.organisation && <div><strong>Department</strong><p>{tender.department}</p></div>}
                {tender.eligibilityCriteria && <div><strong>Eligibility</strong><p>{tender.eligibilityCriteria}</p></div>}
                {tender.technicalSpecifications && <div><strong>Technical specifications</strong><p>{tender.technicalSpecifications}</p></div>}
                {tender.requiredDocuments.length > 0 && <div><strong>Documents you must submit</strong><ul>{tender.requiredDocuments.map((item) => <li key={item}>{item}</li>)}</ul></div>}
                {documents.length > 0 && <div><strong>Files on the portal</strong><ul>{documents.map((doc) => <li key={doc.name}>{doc.name}{doc.description ? ` – ${doc.description}` : ""}</li>)}</ul><p>Open the portal to download these. It asks for a CAPTCHA.</p></div>}
              </div>
            )}
          </>
        )}

        <div className="tender-card-actions">
          <a href={tender.tenderURL} target="_blank" rel="noreferrer" className="btn small">
            Open on {shortName} <ExternalLink size={15} />
          </a>
          {!tender.aiSummary && (
            <button type="button" className="btn small secondary" disabled={enriching} onClick={handleEnrich}>
              <Sparkles size={15} /> {enriching ? "Reading, up to 2 minutes…" : "Summarise"}
            </button>
          )}
          {tender.documentPaths.map((path, index) => (
            <a key={path} href={tenderDocumentUrl(tender.id, index)} className="btn small secondary">
              <FileText size={15} /> Saved file{tender.documentPaths.length > 1 ? ` ${index + 1}` : ""}
            </a>
          ))}
          {tender.documentURL && tender.documentURL !== tender.tenderURL && (
            <a href={tender.documentURL} target="_blank" rel="noreferrer" className="btn small secondary">
              <FileText size={15} /> Documents
            </a>
          )}
          {canDelete && (
            <button type="button" className="delete-tender-btn" disabled={deleting} onClick={() => onDelete?.(tender)} title="Delete permanently and never collect it again">
              <Trash2 size={15} /> {deleting ? "Deleting…" : "Delete"}
            </button>
          )}
        </div>
      </div>

      <div className={`deadline ${urgency ?? ""}`}>
        <strong>{deadline.big}</strong>
        {deadline.small && <span>{deadline.small}</span>}
        {tender.closingDate && <span>{fmtDateTime(tender.closingDate)}</span>}
      </div>
    </article>
  );
}
