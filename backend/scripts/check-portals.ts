/**
 * Live check of every enabled portal. Needs no database and stores nothing.
 *   npm run check:portals -- [portal ...]
 */
import { getEnabledPortals } from "../src/portals/portalRegistry";
import { PortalTender } from "../src/portals/portal.types";

const only = process.argv.slice(2);
const BUDGET_MS = 40_000;

async function check(entry: ReturnType<typeof getEnabledPortals>[number]): Promise<string> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BUDGET_MS);
  const seen: PortalTender[] = [];
  try {
    const availability = await entry.adapter.checkAvailability();
    if (!availability.available) return `FAIL ${entry.key}: [${availability.reason}] ${availability.detail}`;
    let stated: number | undefined;
    const tenders = await entry.adapter.scrapeAll({
      runId: "check", mode: "full", maxPages: Number(process.env.CHECK_PAGES ?? 8), signal: controller.signal,
      onProgress: (progress) => (stated = progress.statedTotal ?? stated),
      onBatch: async (batch) => void seen.push(...batch),
    });
    const withDates = tenders.filter((tender) => tender.closingDate).length;
    const ids = new Set(tenders.map((tender) => tender.tenderId)).size;
    let detail = "";
    const sample = tenders.find((tender) => tender.sourceRef);
    if (sample?.sourceRef && entry.adapter.fetchDetail) {
      const record = await entry.adapter.fetchDetail(sample.sourceRef);
      detail = ` | detail: value=${record.estimatedValue ?? "-"} emd=${record.emdAmount ?? "-"} docs=${record.documents.length} loc=${record.location ?? "-"}`;
    }
    const verdict = tenders.length > 0 ? "OK  " : "NONE";
    return `${verdict} ${entry.key}: ${tenders.length} tenders (${ids} unique, ${withDates} dated, stated ${stated ?? "-"}) in ${((Date.now() - started) / 1000).toFixed(1)}s${detail}`;
  } catch (err) {
    return `FAIL ${entry.key}: ${String(err)}`;
  } finally {
    clearTimeout(timer);
  }
}

void (async () => {
  const portals = getEnabledPortals().filter((entry) => only.length === 0 || only.includes(entry.key));
  await Promise.all(portals.map(async (entry) => console.log(await check(entry))));
  process.exit(0);
})();
