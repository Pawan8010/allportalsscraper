import { normalizeQuery } from "../../src/services/searchService";
import { expandAliases } from "../../src/services/searchAliases";

describe("normalizeQuery", () => {
  it("lowercases and collapses whitespace", () => {
    expect(normalizeQuery("  Thermal   Weapon Sight  ")).toBe("thermal weapon sight");
  });

  it("keeps reference-number punctuation like / and -", () => {
    expect(normalizeQuery("IIPE/SnP/2025-26/09")).toBe("iipe/snp/2025-26/09");
  });

  it("keeps underscores used by non-GeM tender references", () => {
    expect(normalizeQuery("2026_HFWD_53002_1")).toBe("2026_hfwd_53002_1");
  });

  it("strips other punctuation", () => {
    expect(normalizeQuery("Night Vision Goggles (NVG)!!")).toBe("night vision goggles nvg");
  });

  it("applies Unicode NFKC normalisation", () => {
    // Full-width characters should normalise to their ASCII equivalents.
    expect(normalizeQuery("ＮＶＧ")).toBe("nvg");
  });
});

describe("expandAliases", () => {
  it("expands a known acronym to its spelled-out form", () => {
    expect(expandAliases("nvg")).toEqual(["nvg", "night vision goggles", "night vision goggle"]);
  });

  it("expands an acronym inside a longer query", () => {
    expect(expandAliases("handheld lrf")).toContain("handheld laser range finder");
  });

  it("does not require both forms when a query states them together", () => {
    expect(expandAliases("night vision goggles nvg")).toEqual(expect.arrayContaining(["night vision goggles", "nvg"]));
  });

  it("passes through unknown terms unchanged", () => {
    expect(expandAliases("bulldozer")).toEqual(["bulldozer"]);
  });
});

describe("expandAliases: product vocabulary", () => {
  it("finds thermal imagers for plain-language camera words", () => {
    expect(expandAliases("heat sensing camera")).toEqual(expect.arrayContaining(["thermal imager", "thermal camera"]));
  });

  it("treats the sight types RRP builds as one family", () => {
    expect(expandAliases("red dot sight")).toEqual(expect.arrayContaining(["reflex sight", "holographic sight"]));
    expect(expandAliases("rifle scope")).toEqual(expect.arrayContaining(["weapon sight", "telescopic sight"]));
  });

  it("knows drones by their procurement names", () => {
    expect(expandAliases("quadcopter")).toEqual(expect.arrayContaining(["uav", "drone", "unmanned aerial vehicle"]));
  });
});

describe("expandAliases: ambiguous acronyms are not used", () => {
  it("does not search TWS (tube wells in civil tenders) for thermal weapon sights", () => {
    expect(expandAliases("thermal weapon sight")).not.toContain("tws");
  });
});
