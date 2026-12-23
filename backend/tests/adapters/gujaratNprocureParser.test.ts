import { istDate } from "../../src/utils/dateParser";
import fs from "fs";
import path from "path";
import {
  extractTenderCounts,
  parseClosingReport,
  parseGujaratReportDate,
  reportDates,
  toUniqueTenders,
} from "../../src/portals/adapters/gujaratNprocureParser";

const FIXTURES = path.join(__dirname, "..", "fixtures");

function loadFixture(name: string): string {
  return fs.readFileSync(path.join(FIXTURES, name), "utf-8");
}

describe("gujaratNprocureParser.extractTenderCounts", () => {
  it("parses the embedded tenderCounts JSON from a real capture", () => {
    const html = loadFixture("gujarat-closing-calendar.html");
    const counts = extractTenderCounts(html);
    expect(counts["2026-07-30"]).toBe(545);
    expect(counts["2026-07-01"]).toBe(187);
    expect(Object.keys(counts)).toHaveLength(25);
  });

  it("returns an empty object when no tenderCounts script is present", () => {
    expect(extractTenderCounts("<html></html>")).toEqual({});
  });
});

describe("gujaratNprocureParser.parseClosingReport", () => {
  it("parses every tender from a real capture, grouped under the right org/department", () => {
    const html = loadFixture("gujarat-closing-report.html");
    const tenders = parseClosingReport(html, "gujarat_nprocure");
    expect(tenders).toHaveLength(5);
    expect(tenders.every((t) => t.portal === "gujarat_nprocure" && t.state === "Gujarat")).toBe(true);

    const first = tenders[0];
    expect(first.tenderId).toBe("27/2026-27/CNCD/AMC");
    expect(first.organisation).toBe("Ahmedabad Municipal Corporation");
    expect(first.department).toContain("Cattle Nuisance Control Department");
    expect(first.closingDate).toBe(istDate(2026, 6, 30, 15, 0).toISOString());

    const fourth = tenders[3];
    expect(fourth.organisation).toBe("Dakshin Gujarat Vij Company Ltd. (DGVCL)");
    expect(fourth.tenderId).toBe("E-Tender Notice No.14/2026-27/Ankleshwar");
  });

  it("returns an empty array for HTML with no tender rows", () => {
    expect(parseClosingReport("<html><body>no data</body></html>", "gujarat_nprocure")).toEqual([]);
  });
});

describe("gujaratNprocureParser.toUniqueTenders", () => {
  const row = (internalId: string, tenderId: string) => ({ internalId, tenderId, portal: "gujarat_nprocure", title: tenderId, tenderURL: "https://tender.nprocure.com/" });

  it("keys tenders on the portal's own Tender ID, keeps shared notice numbers apart, and drops repeated lots", () => {
    const tenders = toUniqueTenders([row("101", "Second Attempt"), row("102", "Second Attempt"), row("103", "NIT-7"), row("103", "NIT-7")]);
    expect(tenders.map((t) => t.tenderId)).toEqual(["101", "102", "103"]);
    expect(tenders.map((t) => t.title)).toEqual(["Second Attempt", "Second Attempt", "NIT-7"]);
    expect(tenders[0].description).toBe("Notice No. Second Attempt | Tender ID 101");
  });

  it("gives the same key on every run, whatever else the run contains", () => {
    expect(toUniqueTenders([row("101", "Second Attempt")])[0].tenderId).toBe(toUniqueTenders([row("101", "Second Attempt"), row("102", "Second Attempt")])[0].tenderId);
  });
});

describe("gujaratNprocureParser five-column report (Dec 2026 layout)", () => {
  const html = `<table id="mytable"><tbody>
    <tr><td colspan="4" class="color-primary table_heading_row">Ahmedabad Municipal Corporation-Urban Development and Urban Housing Department-Central Zone-WORKS </td></tr>
    <tr><td>2</td><td>372103</td><td>Central Zone  E-Tender Notice No.12/2026-2027 Tender No.489</td><td>WORKS</td><td>23-12-2026 18:00</td></tr>
  </tbody></table>`;

  it("reads the closing date from the last column and the tender type as category", () => {
    const [row] = parseClosingReport(html, "gujarat_nprocure");
    expect(row.closingDate).toBe(istDate(2026, 11, 23, 18, 0).toISOString());
    expect(row.category).toBe("Works");
    expect(row.title).toBe("Central Zone E-Tender Notice No.12/2026-2027 Tender No.489");
    expect(row.department).toBe("Urban Development and Urban Housing Department - Central Zone");
  });
});

describe("gujaratNprocureParser.reportDates", () => {
  const now = new Date("2026-12-23T06:00:00Z");

  it("skips past days, keeps listed days this month, and adds every day after the month ends", () => {
    const dates = reportDates({ "2026-12-01": 5, "2026-12-23": 3, "2026-12-29": 2 }, now, 12);
    expect(dates[0]).toBe("2026-12-23");
    expect(dates).toContain("2026-12-29");
    expect(dates).not.toContain("2026-12-01");
    expect(dates).not.toContain("2026-12-24");
    expect(dates).toContain("2027-01-01");
    expect(dates[dates.length - 1]).toBe("2027-01-04");
  });
});

describe("gujaratNprocureParser.parseGujaratReportDate", () => {
  it("parses a 24-hour DD-MM-YYYY HH:MM string", () => {
    const date = parseGujaratReportDate("30-07-2026 15:00");
    expect(date?.toISOString()).toBe(istDate(2026, 6, 30, 15, 0).toISOString());
  });

  it("returns null for garbage input instead of throwing", () => {
    expect(parseGujaratReportDate("not a date")).toBeNull();
    expect(parseGujaratReportDate(null)).toBeNull();
  });
});
