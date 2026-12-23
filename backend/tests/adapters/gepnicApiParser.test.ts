import fs from "fs";
import path from "path";
import { mapGepnicDetail, mapGepnicRow, parseIndianAmount } from "../../src/portals/adapters/gepnicApiParser";

const detail = JSON.parse(fs.readFileSync(path.join(__dirname, "../fixtures/gepnic2-tender-detail.json"), "utf8"));

describe("GePNIC 2.x JSON mapping", () => {
  it("maps a live list row", () => {
    const tender = mapGepnicRow(
      {
        publishDate: "22-Dec-2026 06:55 PM", closingDate: "30-Dec-2026 04:30 PM", openingDate: "31-Dec-2026 11:00 AM",
        tenderTitle: "R/C Estimate for  badminton court", tenderRefNo: "73/TIC", tenderId: "2026_DLG_181307_22",
        orgDept: "Department of Local Government||Director - Local Government||MC S.A.S Nagar", workItemId: "abc",
      },
      "punjab", "https://eproc.punjab.gov.in", "Punjab"
    );
    expect(tender).toMatchObject({
      tenderId: "2026_DLG_181307_22",
      title: "R/C Estimate for badminton court",
      organisation: "Department of Local Government",
      department: "Director - Local Government - MC S.A.S Nagar",
      closingDate: "2026-12-30T11:00:00.000Z",
      sourceRef: "abc",
      tenderURL: "https://eproc.punjab.gov.in/FrontEndLatestActiveTendersOrgwise?org=Department%20of%20Local%20Government",
    });
  });

  it("skips rows without an id or title", () => {
    expect(mapGepnicRow({ tenderTitle: "x" }, "p", "https://x")).toBeNull();
  });

  it("extracts value, EMD, fee, location and documents from a live detail record", () => {
    const result = mapGepnicDetail(detail);
    expect(result).toMatchObject({
      estimatedValue: 9754000, emdAmount: 195080, tenderFee: 1000, location: "MALOUT - 151001",
      category: "Works / Civil Works", closingDate: "2026-12-31T05:30:00.000Z",
    });
    expect(result.eligibilityCriteria).toBeUndefined(); // "Please refer Tender documents." is not a criterion
    expect(result.documents.map((doc) => doc.name)).toEqual(["Tendernotice_1.pdf", "Tendernotice_2.pdf", "Tendernotice_3.pdf", "Tendernotice_4.pdf", "BOQ_372809.xls"]);
    expect(result.requiredDocuments).toContain("SPECIFICATION (Fee/PreQual/Technical, .pdf)");
  });

  it.each(["Refer as Tender documents", "Please ref tender documents", "As per NIT.", "Please refer Tender documents."])("ignores the placeholder %p", (value) => {
    const record = JSON.parse(JSON.stringify(detail).split("Please refer Tender documents.").join(value));
    expect(mapGepnicDetail(record).eligibilityCriteria).toBeUndefined();
  });

  it("treats zero and non-numeric amounts as not stated", () => {
    expect(parseIndianAmount("0.00")).toBeUndefined();
    expect(parseIndianAmount("Nil")).toBeUndefined();
    expect(parseIndianAmount("1,23,456.50")).toBe(123456.5);
  });

  it("does not throw on an empty payload", () => {
    expect(mapGepnicDetail({})).toMatchObject({ documents: [], requiredDocuments: [] });
  });
});
