import { istDate } from "./dateParser";

/**
 * Reads filters a person types into the search box ("cctv in Punjab under 50
 * lakh closing this week"). Rules rather than an LLM: this runs on every
 * keystroke, and a wrongly guessed filter silently hides matching tenders.
 */
export interface QueryIntent {
  /** The query with recognised filter phrases removed. */
  text: string;
  state?: string;
  minValue?: number;
  maxValue?: number;
  closingBefore?: Date;
}

const STATES = [
  "Andhra Pradesh", "Assam", "Bihar", "Gujarat", "Haryana", "Jharkhand", "Karnataka", "Kerala", "Madhya Pradesh", "Maharashtra",
  "Odisha", "Punjab", "Rajasthan", "Tamil Nadu", "Telangana", "Uttar Pradesh", "Uttarakhand", "West Bengal",
];
const UNITS: Record<string, number> = { thousand: 1e3, k: 1e3, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, crore: 1e7, crores: 1e7, cr: 1e7 };
const AMOUNT = "(?:rs\\.?|inr|₹)?\\s*([\\d,]+(?:\\.\\d+)?)\\s*(thousand|k|lakhs?|lacs?|crores?|cr)\\b";
const DAY_MS = 24 * 60 * 60 * 1000;

const rupees = (value: string, unit: string) => Number(value.replace(/,/g, "")) * UNITS[unit.toLowerCase()];

/** Last minute of the day `days` from now, in India. */
function endOfIndianDay(now: Date, days: number): Date {
  const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000 + days * DAY_MS);
  return istDate(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), 23, 59, 59);
}

export function parseQueryIntent(query: string, now = new Date()): QueryIntent {
  const intent: QueryIntent = { text: query };
  const take = (pattern: RegExp, apply: (match: RegExpMatchArray) => void) => {
    const match = intent.text.match(pattern);
    if (!match) return;
    apply(match);
    intent.text = intent.text.replace(match[0], " ");
  };

  take(new RegExp(`\\bbetween\\s+${AMOUNT}\\s+(?:and|to|-)\\s+${AMOUNT}`, "i"), (m) => {
    intent.minValue = rupees(m[1], m[2]);
    intent.maxValue = rupees(m[3], m[4]);
  });
  take(new RegExp(`\\b(?:under|below|less than|up ?to|maximum|max)\\s+${AMOUNT}`, "i"), (m) => (intent.maxValue = rupees(m[1], m[2])));
  take(new RegExp(`\\b(?:above|over|more than|at least|minimum|min)\\s+${AMOUNT}`, "i"), (m) => (intent.minValue = rupees(m[1], m[2])));
  take(/\bclosing\s+(?:(today)|(tomorrow)|this\s+(week)|(?:in|within)\s+(?:the\s+)?(?:next\s+)?(\d{1,3})\s+days?)\b/i, (m) => {
    intent.closingBefore = endOfIndianDay(now, m[1] ? 0 : m[2] ? 1 : m[3] ? 7 : Number(m[4]));
  });
  // Only "in/from/at <state>" is a filter: "Punjab Police" names a buyer.
  take(new RegExp(`\\b(?:in|from|at)\\s+(${STATES.join("|")})\\b`, "i"), (m) => {
    intent.state = STATES.find((state) => state.toLowerCase() === m[1].toLowerCase());
  });
  intent.text = intent.text.replace(/\s+/g, " ").trim();
  return intent;
}
