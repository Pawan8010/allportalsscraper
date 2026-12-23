// Extracts selected files from a remote zip using HTTP range requests.
// usage: node zip-extract.js <url> <outDir> <regex>
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const [url, outDir, pattern] = process.argv.slice(2);
const want = new RegExp(pattern, "i");

async function range(start, end) {
  const res = await fetch(url, { headers: { Range: `bytes=${start}-${end}` } });
  if (res.status !== 206) throw new Error(`range ${start}-${end} -> ${res.status}`);
  return { buf: Buffer.from(await res.arrayBuffer()), total: Number(res.headers.get("content-range").split("/")[1]) };
}

(async () => {
  const head = await range(0, 0);
  const size = head.total;
  const tailLen = Math.min(size, 65_557);
  const { buf: tail } = await range(size - tailLen, size - 1);
  let eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let cdOffset = tail.readUInt32LE(eocd + 16);
  let cdSize = tail.readUInt32LE(eocd + 12);
  if (cdOffset === 0xffffffff) {
    const loc = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x06, 0x07]));
    const z64 = Number(tail.readBigUInt64LE(loc + 8));
    const { buf } = await range(z64, z64 + 55);
    cdSize = Number(buf.readBigUInt64LE(40));
    cdOffset = Number(buf.readBigUInt64LE(48));
  }
  const { buf: cd } = await range(cdOffset, cdOffset + cdSize - 1);
  let p = 0;
  const entries = [];
  while (p < cd.length && cd.readUInt32LE(p) === 0x02014b50) {
    const method = cd.readUInt16LE(p + 10);
    let csize = cd.readUInt32LE(p + 20);
    let usize = cd.readUInt32LE(p + 24);
    const nlen = cd.readUInt16LE(p + 28);
    const elen = cd.readUInt16LE(p + 30);
    const clen = cd.readUInt16LE(p + 32);
    let local = cd.readUInt32LE(p + 42);
    const name = cd.toString("utf8", p + 46, p + 46 + nlen);
    let e = p + 46 + nlen;
    const eEnd = e + elen;
    while (e < eEnd) {
      const id = cd.readUInt16LE(e);
      const len = cd.readUInt16LE(e + 2);
      if (id === 1) {
        let q = e + 4;
        if (usize === 0xffffffff) { usize = Number(cd.readBigUInt64LE(q)); q += 8; }
        if (csize === 0xffffffff) { csize = Number(cd.readBigUInt64LE(q)); q += 8; }
        if (local === 0xffffffff) { local = Number(cd.readBigUInt64LE(q)); q += 8; }
      }
      e += 4 + len;
    }
    entries.push({ name, method, csize, usize, local });
    p = eEnd + clen;
  }
  const picked = entries.filter((x) => want.test(x.name) && !x.name.endsWith("/"));
  console.log(`zip has ${entries.length} entries, extracting ${picked.length}`);
  for (const x of picked) {
    const { buf: lh } = await range(x.local, x.local + 29);
    const dataStart = x.local + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
    const { buf: data } = x.csize ? await range(dataStart, dataStart + x.csize - 1) : { buf: Buffer.alloc(0) };
    const out = x.method === 8 ? zlib.inflateRawSync(data) : data;
    const target = path.join(outDir, x.name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, out);
    console.log(`${x.name} ${out.length}`);
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
