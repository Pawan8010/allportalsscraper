import { PORTAL_REGISTRY } from "../../src/portals/portalRegistry";

describe("portal registry", () => {
  it("contains 23 unique procurement portals", () => {
    expect(PORTAL_REGISTRY).toHaveLength(23);
    expect(new Set(PORTAL_REGISTRY.map((portal) => portal.key)).size).toBe(23);
  });

  it("registers Uttarakhand through the shared GePNIC adapter", () => {
    const portal = PORTAL_REGISTRY.find((entry) => entry.key === "uttarakhand");
    expect(portal?.baseUrl).toBe("https://uktenders.gov.in/nicgep/app");
    expect(portal?.adapter.supportsIncrementalScrape).toBe(true);
  });
});
