import http from "http";
import { AddressInfo } from "net";
import { makeGepnicAdapter } from "../../src/portals/adapters/gepnicBase.adapter";

/** Mimics the live portal: pages of 50 where rows 45-49 reappear and 50-54 are never served from offset 0/50. */
function listing(offset: number, limit: number) {
  const ids = Array.from({ length: 80 }, (_, i) => i);
  if (offset % 50 === 0 && offset > 0) return [...ids.slice(45, 50), ...ids.slice(55, 80)];
  return ids.slice(offset, offset + limit);
}

describe("GePNIC organisation crawl", () => {
  let server: http.Server;
  let baseUrl: string;
  const offsets: number[] = [];

  beforeAll((done) => {
    server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        res.setHeader("Content-Type", "application/json");
        if (req.url!.includes("get-org-list-active")) return res.end(JSON.stringify({ dropdownList: [{ id: 1, stringValue: "Works" }, { id: 2, stringValue: "Empty" }] }));
        const { offset, limit, org } = JSON.parse(body);
        if (org === "Empty") return res.end();
        offsets.push(offset);
        res.end(JSON.stringify({
          tendersCount: 80,
          frontEndLatestActiveTendersList: listing(offset, limit).map((i) => ({ tenderId: `T_${i}`, tenderTitle: `Tender ${i}`, orgDept: "Works", workItemId: String(i) })),
        }));
      });
    }).listen(0, "127.0.0.1", () => {
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      done();
    });
  });
  afterAll((done) => void server.close(done));

  it("recovers tenders the portal omits at page boundaries, without repeating any", async () => {
    const adapter = makeGepnicAdapter({ key: "test", name: "Test", baseUrl });
    const batches: string[] = [];
    const tenders = await adapter.scrapeAll({ runId: "r", mode: "full", onBatch: async (batch) => void batches.push(...batch.map((t) => t.tenderId)) });
    expect(new Set(tenders.map((t) => t.tenderId)).size).toBe(80);
    expect(tenders).toHaveLength(80);
    expect(batches).toHaveLength(80);
    expect(offsets).toEqual([0, 50, 25, 75]);
  });
});
