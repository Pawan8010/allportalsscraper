import { classifyRelevance } from "../../src/utils/relevance";

describe("classifyRelevance", () => {
  it("marks the core product line relevant whoever is buying", () => {
    expect(classifyRelevance({ title: "Procurement of Thermal Weapon Sights", organisation: "Ordnance Factory Board" })).toBe("relevant");
    expect(classifyRelevance({ title: "Supply of Thermal Imaging Camera", organisation: "Kerala Police" })).toBe("relevant");
    expect(classifyRelevance({ title: "Night Vision Goggles", organisation: "Municipal Corporation" })).toBe("relevant");
    expect(classifyRelevance({ title: "HH THERMAL IMAGER CAMERA 640 X 480", organisation: "Ministry of Defence" })).toBe("relevant");
    expect(classifyRelevance({ title: "Passive Night Vision Binocular as per MHA QR (V2)" })).toBe("relevant");
    expect(classifyRelevance({ title: "SUPPLY OF SURVEILLANCE DRONE (DAY / NIGHT THERMAL IMAGING)" })).toBe("relevant");
    expect(classifyRelevance({ title: "Supply of Surveillance Radar", organisation: "DRDO" })).toBe("relevant");
    expect(classifyRelevance({ title: "Reflex Sight for 5.56mm rifle" })).toBe("relevant");
  });

  it("does not call a purchase relevant just because a defence buyer made it", () => {
    // Real tenders tagged relevant by the previous rule (23 Dec 2026 scrape).
    for (const title of [
      "Adidas Football,Nivia Volleyball,Nivia Handball,Cosco Basketball,Air Pump",
      "Aceclofenac 100 Mg Tab,Levocetrizine 5 Mg Tab,Montelukast 10 Mg",
      "SUPPLY OF BROILER ALIVE AT SUPPLY POINT URI FOR THE PERIOD FROM 01 APR 2027",
      "Revolving Chair (V5)",
      "Procurement of Radios",
    ]) {
      expect(classifyRelevance({ title, organisation: "Ministry of Defence", department: "Department of Military Affairs" })).toBe("irrelevant");
    }
  });

  it("marks spares, repairs, AMC and staffing irrelevant even for the product line", () => {
    expect(classifyRelevance({ title: "Supply of Spare Parts for Night Vision Goggles", organisation: "Indian Army" })).toBe("irrelevant");
    expect(classifyRelevance({ title: "AMC of Thermal Imaging Systems", organisation: "Ministry of Defence" })).toBe("irrelevant");
    expect(classifyRelevance({ title: "Repair and Overhauling Service - Small CCTV Surveillance System (V4)" })).toBe("irrelevant");
    expect(classifyRelevance({ title: "INTEGRATED SECURITY SURVEILLANCE SYSTEM SERVICE - Theft Prevention; Capture Devices" })).toBe("irrelevant");
    expect(classifyRelevance({ title: "Comprehensive Annual Maintenance Contract (CAMC) for the CCTV Surveillance System" })).toBe("irrelevant");
  });

  it("ties adjacent surveillance equipment to the buyer", () => {
    expect(classifyRelevance({ title: "PTZ Camera 20X Optical Zoom", organisation: "DG,BSF,MHA" })).toBe("relevant");
    expect(classifyRelevance({ title: "Supply of CCTV cameras", organisation: "Delhi Police" })).toBe("relevant");
    expect(classifyRelevance({ title: "PTZ Camera 20X Optical Zoom", organisation: "Anna University" })).toBe("unclassified");
    expect(classifyRelevance({ title: "Upgradation of CCTV surveillance system at Kuttiady power house" })).toBe("unclassified");
  });

  it("marks building work irrelevant, even at a defence site", () => {
    expect(classifyRelevance({ title: "Construction of drain at Ward No.05", organisation: "Directorate General Defence Estates" })).toBe("irrelevant");
    expect(classifyRelevance({ title: "Provn of roof shed", category: "Works / Civil Works", organisation: "Military Engineer Services" })).toBe("irrelevant");
  });

  it("treats a tender with nothing to go on as not relevant", () => {
    expect(classifyRelevance({})).toBe("irrelevant");
    expect(classifyRelevance({ title: "Supply of Office Chairs", organisation: "Karnataka Power Corporation" })).toBe("irrelevant");
  });

  it("is case-insensitive", () => {
    expect(classifyRelevance({ title: "SPARE PARTS for thermal camera" })).toBe("irrelevant");
    expect(classifyRelevance({ title: "procurement of laser range finder" })).toBe("relevant");
  });
});
