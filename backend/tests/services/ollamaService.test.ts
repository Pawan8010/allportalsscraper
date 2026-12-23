import { embedTexts, enrichTender, expandSearchQuery, PreemptedError } from "../../src/services/ollamaService";
import { clearQueryExpansions, peekQueryExpansion, requestQueryExpansion } from "../../src/services/queryExpansion";
import { addToIndex, clearIndex, quantise, searchIndex } from "../../src/services/semanticIndex";

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});
const reply = (body: unknown) => jest.fn(async () => ({ ok: true, json: async () => body })) as unknown as typeof fetch;

describe("local Ollama service", () => {
  it("returns extracted fields and drops placeholder values", async () => {
    global.fetch = reply({
      response: JSON.stringify({
        summary: "Army is buying sights.", category: "Optics", keywords: ["sight", "sight"], eligibilityCriteria: "Not specified",
        technicalSpecifications: "Uncooled 640x480 sensor", requiredDocuments: ["OEM authorisation certificate", "Audited financial statements"],
      }),
    });
    const documentText = `Specification: uncooled 640x480 sensor. Upload the OEM authorisation certificate. ${"General terms apply. ".repeat(15)}`;
    // "Audited financial statements" is not in the document, so it is dropped.
    expect(await enrichTender({ title: "Sight", documentText })).toEqual({
      summary: "Army is buying sights.", category: "Optics", keywords: ["sight"], eligibilityCriteria: null, technicalSpecifications: "Uncooled 640x480 sensor", requiredDocuments: ["OEM authorisation certificate"],
    });
  });

  it("does not report requirements when only a title is known", async () => {
    global.fetch = reply({ response: JSON.stringify({ summary: "S", category: null, keywords: [], eligibilityCriteria: "5 years experience", requiredDocuments: ["PAN"] }) });
    expect(await enrichTender({ title: "Sight" })).toMatchObject({ eligibilityCriteria: null, technicalSpecifications: null, requiredDocuments: [] });
  });

  it("returns null instead of throwing when Ollama is down or cut off", async () => {
    global.fetch = jest.fn(async () => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch;
    expect(await enrichTender({ title: "Sight" })).toBeNull();
    global.fetch = reply({ response: '{"summary": "trunc' });
    expect(await enrichTender({ title: "Sight" })).toBeNull();
  });

  it("rejects vectors of the wrong size", async () => {
    global.fetch = reply({ embeddings: [[1, 2, 3]] });
    expect(await embedTexts(["x"])).toBeNull();
  });
});

describe("semantic index", () => {
  const axis = (i: number, j = i) => Array.from({ length: 384 }, (_, n) => (n === i || n === j ? 1 : 0));

  it("ranks by similarity, applies the threshold and replaces updated vectors", () => {
    clearIndex();
    addToIndex("same", quantise(axis(0)));
    addToIndex("partial", quantise(axis(0, 1)));
    addToIndex("other", quantise(axis(5)));
    const hits = searchIndex(quantise(axis(0)), 10, 0.5);
    expect(hits.map((hit) => hit.id)).toEqual(["same", "partial"]);
    expect(hits[0].similarity).toBeCloseTo(1, 2);
    expect(hits[1].similarity).toBeCloseTo(0.707, 1);
    addToIndex("same", quantise(axis(9)));
    expect(searchIndex(quantise(axis(0)), 10, 0.5).map((hit) => hit.id)).toEqual(["partial"]);
  });
});

describe("query expansion and background preemption", () => {
  it("cleans the model's terms: lowercase, no duplicates of the query, no generic words", async () => {
    global.fetch = reply({ response: JSON.stringify({ terms: ["Thermal Imager", "night vision goggles", "supply", "see in the dark", "Thermal imager!"] }) });
    expect(await expandSearchQuery("see in the dark")).toEqual(["thermal imager", "night vision goggles"]);
  });

  it("drops terms that only add filler words to the query", async () => {
    global.fetch = reply({ response: JSON.stringify({ terms: ["hhti system", "hhti procurement", "hand held thermal imager"] }) });
    expect(await expandSearchQuery("hhti")).toEqual(["hand held thermal imager"]);
  });

  it("cancels a background summary when a person's request needs the model", async () => {
    let calls = 0;
    global.fetch = jest.fn((_url: unknown, init?: { signal?: AbortSignal }) => {
      calls += 1;
      if (calls === 1) {
        // The background summary: never answers on its own, only aborts.
        return new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
      }
      return Promise.resolve({ ok: true, json: async () => ({ response: JSON.stringify({ terms: ["thermal imager"] }) }) });
    }) as unknown as typeof fetch;
    const background = enrichTender({ title: "Sight" }, { background: true });
    await new Promise((resolve) => setImmediate(resolve));
    expect(await expandSearchQuery("heat camera")).toEqual(["thermal imager"]);
    await expect(background).rejects.toBeInstanceOf(PreemptedError);
  });
});

describe("query expansion cache", () => {
  beforeEach(() => clearQueryExpansions());

  it("answers pending at once, then serves the terms from cache", async () => {
    global.fetch = reply({ response: JSON.stringify({ terms: ["night vision goggles"] }) });
    expect(requestQueryExpansion("see at night")).toEqual({ status: "pending", terms: [] });
    expect(peekQueryExpansion("see at night")?.status).toBe("pending");
    for (let i = 0; i < 20 && peekQueryExpansion("see at night")?.status === "pending"; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(requestQueryExpansion("see at night")).toEqual({ status: "ready", terms: ["night vision goggles"] });
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it("marks the expansion failed when the model is unavailable", async () => {
    global.fetch = jest.fn(async () => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch;
    requestQueryExpansion("long range camera");
    for (let i = 0; i < 20 && peekQueryExpansion("long range camera")?.status === "pending"; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(peekQueryExpansion("long range camera")).toEqual({ status: "failed", terms: [] });
  });
});
