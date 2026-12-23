/**
 * What RRP bids for. Scrapers use it to fetch these tenders first, so they
 * reach the dashboard and alerts minutes, not hours, after a sweep starts.
 * Alert keywords saved by users are added to this list at scrape time.
 *
 * Kept short and broad on purpose: GeM's own search is word-based, and the
 * platform's ranking decides relevance afterwards.
 */
export const PRIORITY_SEARCH_TERMS = [
  "thermal imager",
  "thermal camera",
  "thermal weapon sight",
  "thermal sight",
  "night vision",
  "image intensifier",
  "weapon sight",
  "day night sight",
  "reflex sight",
  "red dot sight",
  "holographic sight",
  "laser range finder",
  "electro optical",
  "EOSS",
  "LOROS",
  "long range observation",
  "surveillance radar",
  "border surveillance",
  "surveillance system",
  "PTZ camera",
  "target acquisition",
  "LWIR",
  "MWIR",
  "binocular",
];

/** Buyers whose tenders are most often for this equipment. */
export const PRIORITY_BUYER_PATTERN =
  /\b(army|navy|naval|air\s*force|defen[cs]e|drdo|ordnance|military|border|bsf|crpf|itbp|ssb|cisf|nsg|assam\s+rifles|coast\s*guard|police|home\s+affairs|mha|paramilitary|security|intelligence|bharat\s+electronics|bel\b|hal\b)\b/i;

/** Merges saved alert keywords into the built-in list, ignoring case and repeats. */
export function mergeSearchTerms(...lists: string[][]): string[] {
  const seen = new Map<string, string>();
  for (const term of lists.flat()) {
    const clean = term.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
    if (clean.length >= 3 && !seen.has(clean.toLowerCase())) seen.set(clean.toLowerCase(), clean);
  }
  return [...seen.values()];
}
