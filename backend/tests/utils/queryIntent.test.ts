import { parseQueryIntent } from "../../src/utils/queryIntent";
import { parseGemDocument } from "../../src/utils/gemDocument";

describe("parseQueryIntent", () => {
  const now = new Date("2026-12-23T06:00:00Z");

  it("reads state, value and deadline and leaves the product", () => {
    expect(parseQueryIntent("cctv camera in Punjab under 50 lakh closing this week", now)).toEqual({
      text: "cctv camera", state: "Punjab", maxValue: 5_000_000, closingBefore: new Date("2026-12-30T18:29:59.000Z"),
    });
  });

  it("reads a value range", () => {
    expect(parseQueryIntent("road work between 1 crore and 2.5 crore")).toMatchObject({ text: "road work", minValue: 1e7, maxValue: 2.5e7 });
  });

  it("does not turn a buyer's name or a specification into a filter", () => {
    expect(parseQueryIntent("Punjab Police radio")).toEqual({ text: "Punjab Police radio" });
    expect(parseQueryIntent("cable under 11 kv")).toEqual({ text: "cable under 11 kv" });
  });
});

describe("parseGemDocument", () => {
  it("reads the labelled fields of a bilingual bid document", () => {
    const facts = parseGemDocument(
      "बोली /Minimum Average Annual Turnover of the bidder (For the last 3\nFinancial Years) 40 Lakh (s) /Years of Past Experience Required for same/similar service 3 Year (s) " +
      "/Document required from seller Experience Criteria,Bidder Turnover,Certificate (Requested in ATC),OEM Authorization *In case any bidder /Estimated Bid Value in INR (Inclusive of all\ntaxes) 2523890.29 /EMD Detail /Advisory Bank HDFC Bank /EMD Amount 75717"
    );
    expect(facts).toEqual({
      estimatedValue: 2523890.29, emdAmount: 75717,
      requiredDocuments: ["Experience Criteria", "Bidder Turnover", "Certificate (Requested in ATC)", "OEM Authorization"],
      eligibilityCriteria: "Minimum average annual turnover (3 years): ₹40 Lakh. Past experience in same or similar work: 3 Year(s)",
    });
  });
});
