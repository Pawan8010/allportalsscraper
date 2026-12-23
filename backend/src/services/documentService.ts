import axios from "axios";
import crypto from "crypto";
import dns from "dns/promises";
import fs from "fs/promises";
import net from "net";
import path from "path";
import { env } from "../config/env";

export interface DownloadedTenderDocument {
  path: string;
  sourceUrl: string;
  contentType: string;
  text: string | null;
}

function safeSegment(value: string): string {
  return value.normalize("NFKC").replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^\.+/, "").slice(0, 100) || "unknown";
}

function isPrivateAddress(address: string): boolean {
  if (net.isIP(address) === 4) {
    const [a, b] = address.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  const normal = address.toLowerCase();
  return normal === "::1" || normal === "::" || normal.startsWith("fc") || normal.startsWith("fd") || normal.startsWith("fe80:");
}

async function validateRemoteUrl(rawUrl: string): Promise<URL> {
  const url = new URL(rawUrl);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new Error("Only public HTTP(S) document URLs are allowed");
  const addresses = await dns.lookup(url.hostname, { all: true });
  if (!addresses.length || addresses.some((result) => isPrivateAddress(result.address))) throw new Error("Document URL resolves to a private or invalid address");
  return url;
}

// GeM's firewall closes the connection for User-Agents it does not recognise,
// Node's own included, and serves common HTTP clients. Documents are fetched
// with the same client identity the GeM adapter uses (GEM_USER_AGENT overrides).
function userAgentFor(url: URL): string {
  if (/(^|\.)gem\.gov\.in$/i.test(url.hostname)) return env.gemUserAgent || `axios/${axios.VERSION}`;
  return "TenderPlatform/1.0 (document archival)";
}

async function fetchWithValidatedRedirects(rawUrl: string): Promise<Response> {
  let current = rawUrl;
  for (let redirect = 0; redirect <= 5; redirect += 1) {
    const url = await validateRemoteUrl(current);
    const response = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(env.documentTimeoutMs),
      headers: { "User-Agent": userAgentFor(url) },
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      if (!location) throw new Error("Document redirect had no location");
      current = new URL(location, url).toString();
      continue;
    }
    if (!response.ok) throw new Error(`Document server returned ${response.status}`);
    return response;
  }
  throw new Error("Too many document redirects");
}

async function responseToLimitedBuffer(response: Response): Promise<Buffer> {
  const declared = Number(response.headers.get("content-length") || 0);
  if (declared > env.documentMaxBytes) throw new Error("Document exceeds configured size limit");
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > env.documentMaxBytes) {
      await reader.cancel();
      throw new Error("Document exceeds configured size limit");
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

function extensionFor(contentType: string, url: URL): string {
  if (contentType.includes("pdf")) return ".pdf";
  const ext = path.extname(url.pathname).toLowerCase();
  return /^\.(pdf|docx?|xlsx?|zip|txt)$/.test(ext) ? ext : ".bin";
}

const MAX_TEXT = 100_000;

interface UnpdfModule {
  extractText(data: Uint8Array, options: { mergePages: true }): Promise<{ text: string }>;
}

async function extractPdfText(buffer: Buffer): Promise<string | null> {
  try {
    // unpdf is ESM-only; TypeScript would compile a plain import() to require().
    const { extractText: readPdf } = (await new Function("return import('unpdf')")()) as UnpdfModule;
    const { text } = await readPdf(new Uint8Array(buffer), { mergePages: true });
    return text.replace(/\0/g, "").trim().slice(0, MAX_TEXT) || null;
  } catch {
    // Encrypted or malformed; scanned PDFs simply yield no text above.
    return null;
  }
}

export async function downloadTenderDocument(portal: string, tenderId: string, sourceUrl: string): Promise<DownloadedTenderDocument> {
  const response = await fetchWithValidatedRedirects(sourceUrl);
  const contentType = (response.headers.get("content-type") || "application/octet-stream").split(";")[0].trim().toLowerCase();
  const buffer = await responseToLimitedBuffer(response);
  const isPdf = buffer.subarray(0, 1024).includes("%PDF-");
  // Portals answer missing files with a 200 HTML error or login page.
  if (!isPdf && (contentType.includes("html") || buffer.length === 0)) throw new Error("Portal returned a web page instead of a document");
  const targetDir = path.resolve(env.documentStorageDir, safeSegment(portal), safeSegment(tenderId));
  await fs.mkdir(targetDir, { recursive: true });
  const digest = crypto.createHash("sha256").update(sourceUrl).digest("hex").slice(0, 20);
  const extension = isPdf ? ".pdf" : extensionFor(contentType, new URL(sourceUrl));
  const filePath = path.join(targetDir, `${digest}${extension}`);
  await fs.writeFile(filePath, buffer);
  return {
    // Relative, so files are still found if the storage folder moves.
    path: path.relative(path.resolve(env.documentStorageDir), filePath).split(path.sep).join("/"),
    sourceUrl,
    contentType: isPdf ? "application/pdf" : contentType,
    text: isPdf ? await extractPdfText(buffer) : null,
  };
}

/** Resolves a stored path, refusing anything outside the storage folder. */
export function resolveStoredDocument(storedPath: string): string | null {
  const root = path.resolve(env.documentStorageDir);
  const full = path.resolve(root, storedPath);
  return full.startsWith(root + path.sep) ? full : null;
}
