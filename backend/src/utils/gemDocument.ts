import { parseIndianAmount } from "../portals/adapters/gepnicApiParser";

export interface GemDocumentFacts {
  estimatedValue?: number;
  emdAmount?: number;
  requiredDocuments: string[];
  eligibilityCriteria?: string;
}

function amountAfter(text: string, label: RegExp): number | undefined {
  const match = text.match(new RegExp(`${label.source}[^0-9a-z]{0,20}([0-9][0-9,]*(?:\\.[0-9]+)?)`, "i"));
  return match ? parseIndianAmount(match[1]) : undefined;
}

/**
 * Reads the fixed-label fields of GeM's standard bid PDF. These come straight
 * from the document, so they are preferred over anything the LLM extracts.
 */
export function parseGemDocument(raw: string): GemDocumentFacts {
  // Labels are bilingual ("... /EMD Amount"); dropping the Hindi leaves plain text.
  const text = raw.replace(/[\u0900-\u097F]+/g, " ").replace(/\s+/g, " ");
  const documents = text.match(/Document required from seller\s+(.{5,600}?)\s*(?:\*\s*In case|\/?\s*Do you want to show|\/?\s*Bid to RA|\/?\s*Past Performance)/i)?.[1];
  const turnover = text.match(/Minimum Average Annual Turnover of the bidder \(For [^)]*\)\s*([0-9.,]+\s*(?:Lakh|Crore)?)/i)?.[1];
  const experience = text.match(/Years of Past Experience Required for same\/similar (?:service|product)?\s*([0-9]+\s*Year)/i)?.[1];
  const eligibility = [
    turnover && `Minimum average annual turnover (3 years): ₹${turnover.trim()}`,
    experience && `Past experience in same or similar work: ${experience.trim()}(s)`,
  ].filter(Boolean).join(". ");
  return {
    estimatedValue: amountAfter(text, /(?:Total )?Estimated Bid Value(?: in INR)?(?: \(Inclusive of all taxes\))?/),
    emdAmount: amountAfter(text, /EMD Amount/),
    requiredDocuments: documents ? [...new Set(documents.split(/,(?![^(]*\))/).map((item) => item.replace(/\s+/g, " ").trim()).filter((item) => item.length > 2))].slice(0, 30) : [],
    eligibilityCriteria: eligibility || undefined,
  };
}
