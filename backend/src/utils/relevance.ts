/**
 * Heuristic relevance tag for a scraped tender: is it for the equipment this
 * team sells? Decided by WHAT is being bought; the buyer only breaks ties.
 *
 * An earlier version tagged every tender from a defence buyer as relevant.
 * Defence buyers publish tens of thousands of tenders for food, medicines,
 * vehicle spares and furniture, so the "Relevant" view (and the AI summaries
 * that follow it) was mostly noise. Checked 23 Dec 2026: 25 of 25 sampled
 * "relevant" tenders were unrelated purchases by the Ministry of Defence.
 *
 *   relevant      a core product, or surveillance equipment for a security buyer
 *   unclassified  surveillance equipment for any other buyer ("possibly relevant")
 *   irrelevant    everything else: spares, repairs, AMC, services, works, supplies
 */
export type Relevance = "relevant" | "irrelevant" | "unclassified";

// Repair, maintenance, spares and staffing: not a sale of new equipment.
const NOT_EQUIPMENT_PATTERN =
  /\b(spares?|spare\s*parts?|components?\s+(?:of|for)|accessor(?:y|ies)\s+(?:of|for)|repair(?:ing|s)?|amc\b|camc\b|annual\s+maintenance|maintenance\s+(?:of|contract|service)|refurbish(?:ment)?|overhaul\w*|calibration|replacement\s+of|servicing|manpower|security\s+surveillance\s+system\s+service|surveillance\s+system\s+service|hiring\s+of|on\s+hire)\b/i;

// What this team sells (see the frontend's KEYWORD_CHIPS and businessProfile.ts).
const CORE_PRODUCT_PATTERN =
  /\b(thermal\s*(?:weapon|imag\w*|camera|sight|binocular|monocular|scope|core|sensor)s?|(?:hand\s*held|uncooled|cooled)\s+thermal|night\s*[- ]?vision|nvgs?|nvds?|hhti|weapon\s+sights?|(?:reflex|red\s*dot|holographic|day\s*(?:and|\/|&)?\s*night|telescopic|sniper)\s+(?:weapon\s+)?sights?|image\s+intensifier\w*|laser\s+range\s*finders?|lrf|electro[- ]?optic\w*|eo\s*\/\s*ir|eoss|lorr?os|long\s+range\s+(?:observation|reconnaissance)|lwir|mwir|swir|battle\s*field\s+surveillance|border\s+surveillance|bfsr|surveillance\s+radars?|target\s+acquisition|long\s+range\s+(?:ptz|camera)|ptz\s+with\s+eo|infra[- ]?red\s+(?:camera|imag\w*|sight)s?)\b/i;

// Surveillance equipment that overlaps with the product line.
const ADJACENT_PRODUCT_PATTERN =
  /\b(ptz|pan[- ]tilt[- ]zoom|cctv|surveillance\s+(?:camera|system|drone|equipment|vehicle)s?|ip\s+cameras?|bullet\s+cameras?|dome\s+cameras?|optical\s+cameras?|binoculars?|periscopes?|drones?|uavs?|unmanned\s+aerial|radars?|perimeter\s+(?:intrusion|security)|intrusion\s+detection|anpr|video\s+analytics)\b/i;

// Building and estate work. Defence estates publish thousands of these.
const CIVIL_WORKS_PATTERN =
  /\b(civil\s+works?|construction|roads?|drains?|drainage|sewage|sewer(?:age)?|toilets?|bathrooms?|boundary\s+wall|compound\s+wall|plaster\w*|paint(?:ing)?|white\s*wash\w*|paver|flooring|roof\w*|plumbing|water\s+supply|bldgs?|buildings?|quarters?|married\s+accn|barracks?|horticulture|housekeeping|conservancy|catering)\b/i;

// Buyers for whom surveillance equipment is usually what this team sells.
const SECURITY_BUYER_PATTERN =
  /\b(army|navy|naval|air\s*force|defen[cs]e|drdo|ordnance|military|para\s*military|border|bsf|crpf|itbp|ssb|cisf|nsg|assam\s+rifles|coast\s*guard|railway\s*protection|police|home\s+affairs|mha|intelligence|bharat\s+electronics)\b/i;

export function classifyRelevance(fields: {
  title?: string | null;
  category?: string | null;
  organisation?: string | null;
  department?: string | null;
}): Relevance {
  const item = `${fields.title ?? ""} ${fields.category ?? ""}`;
  if (NOT_EQUIPMENT_PATTERN.test(item)) return "irrelevant";
  if (CORE_PRODUCT_PATTERN.test(item)) return "relevant";
  if (CIVIL_WORKS_PATTERN.test(item)) return "irrelevant";
  if (ADJACENT_PRODUCT_PATTERN.test(item)) {
    return SECURITY_BUYER_PATTERN.test(`${fields.organisation ?? ""} ${fields.department ?? ""}`) ? "relevant" : "unclassified";
  }
  return "irrelevant";
}
