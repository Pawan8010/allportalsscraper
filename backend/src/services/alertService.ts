import { prisma } from "./prisma";
import { findAlertMatches, SearchResultRow } from "./searchService";
import { sendAlertEmail } from "./mailer";
import { logger } from "../utils/logger";
import { env } from "../config/env";

// This is deliberately high enough to include normal portal-wide matches,
// while retaining a configurable guard against provider message-size limits
// when someone first subscribes to a very broad partial keyword.
function maxMatchesPerKeyword(): number {
  return Math.min(1_000, Math.max(1, env.alertMaxMatchesPerKeyword));
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const inIndia = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const DAY_MS = 24 * 60 * 60 * 1000;

function describeDeadline(closingDate: Date | null): string {
  if (!closingDate) return "not stated by the portal";
  const days = Math.floor((new Date(closingDate).getTime() - Date.now()) / DAY_MS);
  return `${inIndia.format(new Date(closingDate))} IST (${days < 1 ? "closes within 24 hours" : `${days} day${days === 1 ? "" : "s"} left`})`;
}

function rupees(value: unknown): string | null {
  return value == null ? null : `₹${Number(value).toLocaleString("en-IN")}`;
}

function buildEmail(rows: SearchResultRow[]): { subject: string; html: string; text: string } {
  const subject = `${rows.length} new tender${rows.length === 1 ? "" : "s"} matching your alerts`;
  const items = rows.map((r) => ({
    title: r.title.length > 300 ? `${r.title.slice(0, 300)}…` : r.title,
    url: r.tenderURL,
    summary: r.aiSummary,
    facts: [
      ["Match", r.matchType === "some-words" ? "Partly related (some of your keyword's words)" : null],
      ["Deadline", describeDeadline(r.closingDate)],
      ["Tender ID", r.tenderId],
      ["Portal", r.portalName],
      ["Organisation", [r.organisation, r.department].filter(Boolean).join(" – ")],
      ["Location", [r.location, r.state].filter(Boolean).join(", ")],
      ["Estimated value", rupees(r.estimatedValue)],
      ["EMD", rupees(r.emdAmount)],
    ].filter((fact): fact is [string, string] => Boolean(fact[1])),
  }));
  const text = `New tenders matching your saved keywords:\n\n${items
    .map((item) => [item.title, ...item.facts.map(([label, value]) => `  ${label}: ${value}`), item.summary && `  Summary: ${item.summary}`, `  ${item.url}`].filter(Boolean).join("\n"))
    .join("\n\n")}`;
  const html = `<p>New tenders matching your saved keywords:</p>${items
    .map(
      (item) =>
        `<div style="border:1px solid #ddd;border-radius:6px;padding:12px;margin:0 0 12px"><strong>${escapeHtml(item.title)}</strong>` +
        `<table style="margin:8px 0;font-size:14px">${item.facts
          .map(([label, value]) => `<tr><td style="color:#666;padding-right:12px;vertical-align:top">${label}</td><td>${escapeHtml(value)}</td></tr>`)
          .join("")}</table>` +
        (item.summary ? `<p style="font-size:14px">${escapeHtml(item.summary)}</p>` : "") +
        `<a href="${escapeHtml(item.url)}">Open on the portal</a></div>`
    )
    .join("")}`;
  return { subject, html, text };
}

const byDeadline = (a: SearchResultRow, b: SearchResultRow) =>
  (a.closingDate ? new Date(a.closingDate).getTime() : Infinity) - (b.closingDate ? new Date(b.closingDate).getTime() : Infinity) || 0;

const byMatchThenDeadline = (a: SearchResultRow, b: SearchResultRow) =>
  Number(a.matchType === "some-words") - Number(b.matchType === "some-words") || byDeadline(a, b);

let lastCycle: Promise<unknown> = Promise.resolve();

/**
 * Finds new tenders matching each active subscription's keywords and emails
 * one batched digest per user -- not one email per tender. Idempotent by
 * design (no in-memory "last run" timestamp to lose on restart): every
 * currently-matching, still-open tender is a candidate every cycle, and
 * AlertSentLog's unique constraint is what actually prevents a tender from
 * ever being emailed to the same user twice.
 */
export function runAlertCycle(): Promise<{ usersNotified: number; tendersSent: number }> {
  // Hourly, daily and manual scrapes can finish together. Overlapping cycles
  // would both read the log before either wrote it, and email twice. They run
  // one after another rather than sharing a result, because the cycle already
  // under way may have searched before the later scrape's tenders were saved.
  const run = lastCycle.then(sendPendingAlerts);
  lastCycle = run.catch(() => undefined);
  return run;
}

async function sendPendingAlerts(): Promise<{ usersNotified: number; tendersSent: number }> {
  const subscriptions = await prisma.alertSubscription.findMany({
    where: { active: true, keywords: { isEmpty: false } },
    include: { user: { select: { id: true, email: true } } },
  });

  let usersNotified = 0;
  let tendersSent = 0;

  for (const sub of subscriptions) {
    try {
      const matched = new Map<string, SearchResultRow>();
      for (const keyword of sub.keywords) {
        const { rows } = await findAlertMatches(keyword, maxMatchesPerKeyword(), sub.userId);
        for (const row of rows) {
          const key = `${row.portal}:${row.tenderId}`;
          // One keyword may match fully where another only partly does.
          if (!matched.has(key) || row.matchType !== "some-words") matched.set(key, row);
        }
      }
      if (matched.size === 0) continue;

      const alreadySent = await prisma.alertSentLog.findMany({
        where: { userId: sub.userId, portal: { in: [...new Set([...matched.values()].map((r) => r.portal))] } },
        select: { portal: true, tenderId: true },
      });
      const sentKeys = new Set(alreadySent.map((s) => `${s.portal}:${s.tenderId}`));
      const toSend = [...matched.entries()].filter(([key]) => !sentKeys.has(key)).map(([, row]) => row).sort(byMatchThenDeadline);
      if (toSend.length === 0) continue;

      const { subject, html, text } = buildEmail(toSend);
      const sent = await sendAlertEmail(sub.deliveryEmail || sub.user.email, subject, html, text);
      if (!sent) continue; // don't record as sent if the email never actually went out

      await prisma.alertSentLog.createMany({
        data: toSend.map((r) => ({ userId: sub.userId, portal: r.portal, tenderId: r.tenderId, title: r.title })),
        skipDuplicates: true,
      });

      usersNotified += 1;
      tendersSent += toSend.length;
    } catch (err) {
      logger.error({ err: String(err), userId: sub.userId }, "alert cycle failed for subscription");
    }
  }

  if (usersNotified > 0) {
    logger.info({ usersNotified, tendersSent }, "alert cycle finished");
  }
  return { usersNotified, tendersSent };
}
