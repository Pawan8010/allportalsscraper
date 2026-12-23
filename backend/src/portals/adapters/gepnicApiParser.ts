import { PortalTender } from "../portal.types";
import { parseGepnicDate } from "../../utils/dateParser";

/**
 * Pure mapping for the JSON served by NIC's GePNIC 2.x public home service
 * (`/nggepnic_home_service`). Field names come from live responses captured
 * 23 Dec 2026, when every GePNIC portal had already dropped the older
 * server-rendered `?page=FrontEndTendersByOrganisation` pages.
 */

export interface GepnicListRow {
  publishDate?: string | null;
  closingDate?: string | null;
  openingDate?: string | null;
  tenderTitle?: string | null;
  tenderRefNo?: string | null;
  tenderId?: string | null;
  orgDept?: string | null;
  workItemId?: string | null;
}

export interface TenderDocumentInfo {
  name: string;
  description?: string;
  sizeKb?: number;
}

export interface TenderDetail {
  title?: string;
  description?: string;
  category?: string;
  location?: string;
  estimatedValue?: number;
  emdAmount?: number;
  tenderFee?: number;
  openingDate?: string;
  closingDate?: string;
  eligibilityCriteria?: string;
  requiredDocuments: string[];
  documents: TenderDocumentInfo[];
}

function clean(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

/** Portal placeholders that mean "not provided" rather than a real value. */
function meaningful(value: unknown): string | undefined {
  const text = clean(value);
  return !text || /^(na|n\/a|nil|null|-+|\.+|not applicable|(please )?(kindly )?(refer|ref|see|as per|as in)( to| as)?( the)? ?(nit|(tender|bid|bidding) ?(documents?|docs?|notice))\.?)$/i.test(text)
    ? undefined
    : text;
}

/** "97,54,000" -> 9754000. Zero means "not stated" on these portals. */
export function parseIndianAmount(value: unknown): number | undefined {
  const text = clean(value).replace(/,/g, "");
  if (!/^\d+(\.\d+)?$/.test(text)) return undefined;
  const amount = Number(text);
  return amount > 0 ? amount : undefined;
}

const iso = (value: unknown) => parseGepnicDate(clean(value))?.toISOString();

export function mapGepnicRow(row: GepnicListRow, portalKey: string, origin: string, state?: string): PortalTender | null {
  const tenderId = clean(row.tenderId);
  const title = clean(row.tenderTitle);
  if (!tenderId || !title) return null;
  const chain = clean(row.orgDept).split("||").map((part) => part.trim()).filter(Boolean);
  const reference = clean(row.tenderRefNo);
  return {
    portal: portalKey,
    tenderId,
    title,
    organisation: chain[0],
    department: chain.slice(1).join(" - ") || undefined,
    state,
    description: [reference && `Ref: ${reference}`, chain.join(" | ")].filter(Boolean).join(" | ") || undefined,
    publishedDate: iso(row.publishDate),
    closingDate: iso(row.closingDate),
    openingDate: iso(row.openingDate),
    // The portal refuses external links to a single tender, so link to the
    // public page listing this organisation's tenders, newest first.
    tenderURL: chain[0]
      ? `${origin}/FrontEndLatestActiveTendersOrgwise?org=${encodeURIComponent(chain[0])}`
      : `${origin}/`,
    sourceRef: clean(row.workItemId) || undefined,
    status: "active",
  };
}

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {});
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(obj) : []);

export function mapGepnicDetail(payload: unknown): TenderDetail {
  const info = obj(obj(payload).tenderOtherInfo);
  const work = obj(info.tenderWorkItemDetails);
  const dates = obj(info.tenderCriticalDates);
  const basic = obj(info.tenderBasicDetails);

  const covers = list(info.tenderCoverDocuments).flatMap((cover) =>
    list(cover.documentDTOList).map((doc) => {
      const name = clean(doc.coverDesc);
      return name ? `${name} (${clean(cover.coverType) || "Cover"}, ${clean(doc.docType) || "file"})` : "";
    })
  );
  const documents = [...list(info.nitDocuments), ...list(info.workItemDocuments), ...list(info.preBidMeetingDocuments), ...list(info.tenderCorrigendums)]
    .map((doc) => ({
      name: clean(doc.documentName),
      description: meaningful(doc.description),
      sizeKb: typeof doc.docSize === "number" ? doc.docSize : undefined,
    }))
    .filter((doc) => doc.name);

  const category = [meaningful(basic.tenderCategory), meaningful(work.productCategory), meaningful(work.productSubCategory)]
    .filter(Boolean)
    .join(" / ");
  const location = [meaningful(work.location), work.pincode ? String(work.pincode) : undefined].filter(Boolean).join(" - ");
  const description = [
    meaningful(work.workDescription),
    meaningful(work.periodOfWork) && `Period of work: ${clean(work.periodOfWork)} days`,
    meaningful(basic.tenderType) && `Tender type: ${clean(basic.tenderType)}`,
  ].filter(Boolean).join(" | ");

  return {
    title: meaningful(work.tenderTitle),
    description: description || undefined,
    category: category || undefined,
    location: location || undefined,
    estimatedValue: parseIndianAmount(work.tenderValue),
    emdAmount: parseIndianAmount(obj(info.emdfeeDetails).emdAmount),
    tenderFee: parseIndianAmount(obj(info.tenderFeeDetails).tenderFee),
    closingDate: iso(dates.bidSubEndDate),
    openingDate: iso(dates.bidOpeningDate),
    eligibilityCriteria: meaningful(work.preQualDetails),
    requiredDocuments: [...new Set(covers.filter(Boolean))],
    documents,
  };
}
