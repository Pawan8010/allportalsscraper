// Runs representative buyer searches against the live API and prints the
// top results, so relevance can be judged on real data.
//   node search-eval.js [query ...]
const fs = require("fs");
const path = require("path");

const BASE = "http://127.0.0.1:4000";
const QUERIES = process.argv.slice(2).length
  ? process.argv.slice(2)
  : [
      "thermal camera",
      "night vision goggles",
      "NVG",
      "HHTI",
      "weapon sight",
      "laser rangefinder",
      "electro optical surveillance",
      "PTZ camera",
      "border surveillance",
      "binoculars",
      "heat sensing camera for soldiers",
      "cctv in Punjab under 50 lakh",
      "drone closing this week",
      "equipment to see in the dark for border patrol",
      "device to measure distance to target",
    ];
// Plain-language queries are expanded by the local model in the background;
// with --wait the script asks again until the expansion is ready.
const WAIT = process.env.WAIT_FOR_AI === "1";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function login() {
  const creds = Object.fromEntries(
    fs.readFileSync(path.join(__dirname, "qa-login.txt"), "utf8").trim().split(/\r?\n/).map((l) => l.split("="))
  );
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: creds.email, password: creds.password }),
  });
  if (!res.ok) throw new Error(`login failed ${res.status}`);
  return res.headers.get("set-cookie").split(";")[0];
}

(async () => {
  const cookie = await login();
  for (const q of QUERIES) {
    let started = Date.now();
    let res = await fetch(`${BASE}/api/tenders/search?q=${encodeURIComponent(q)}&limit=6`, { headers: { cookie } });
    let body = await res.json();
    let ms = Date.now() - started;
    const firstAnswer = body.aiExpansion?.status;
    const waitStarted = Date.now();
    while (WAIT && body.aiExpansion?.status === "pending" && Date.now() - waitStarted < 120_000) {
      await sleep(3_000);
      started = Date.now();
      res = await fetch(`${BASE}/api/tenders/search?q=${encodeURIComponent(q)}&limit=6`, { headers: { cookie } });
      body = await res.json();
      ms = Date.now() - started;
    }
    const ai = body.aiExpansion
      ? ` [ai ${body.aiExpansion.status}${firstAnswer === "pending" && body.aiExpansion.status !== "pending" ? ` after ${((Date.now() - waitStarted) / 1000).toFixed(0)} s` : ""}${body.aiExpansion.terms.length ? `: ${body.aiExpansion.terms.join(", ")}` : ""}]`
      : "";
    const filters = Object.entries(body.appliedFilters || {}).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => `${k}=${v}`).join(" ");
    console.log(`\n"${q}" -> ${body.totalMatching} results in ${ms} ms (${body.matchQuality})${body.semanticApplied ? " [meaning]" : ""}${filters ? ` [${filters}]` : ""}${ai}`);
    for (const row of body.data || []) {
      const tag = row.relevance === "relevant" ? "R" : row.relevance === "unclassified" ? "?" : "-";
      const how = `${row.matchType || ""}${row.similarity ? ` ${Number(row.similarity).toFixed(2)}` : ""}`;
      console.log(`  ${tag} ${String(Number(row.rank).toFixed(0)).padStart(4)} ${how.padEnd(15)} ${row.portal.padEnd(14)} ${row.title.replace(/\s+/g, " ").slice(0, 85)}`);
    }
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
