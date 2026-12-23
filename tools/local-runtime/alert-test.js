// End-to-end test of email alerts against the local database, using the test
// SMTP catcher (smtp-catcher.js) instead of a real mail server.
// It runs the alert cycle twice for the QA account only: the first run must
// email the matching open tenders, the second must send nothing (no duplicates).
// Real subscriptions are paused for the few seconds the test runs, then
// restored, and the QA subscription and its sent-log rows are removed.
//   node alert-test.js
const fs = require("fs");
const path = require("path");

const backend = path.join(__dirname, "..", "allportalsscraper", "backend");
const appEnv = Object.fromEntries(
  fs.readFileSync(path.join(backend, ".env"), "utf8").split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => {
    const i = l.indexOf("=");
    return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, "")];
  })
);
Object.assign(process.env, {
  DATABASE_URL: appEnv.DATABASE_URL,
  MAIL_SETTINGS_KEY: appEnv.MAIL_SETTINGS_KEY || "",
  ALERTS_ENABLED: "true",
  SMTP_HOST: "127.0.0.1",
  SMTP_PORT: "2525",
  SMTP_USER: "test",
  SMTP_APP_PASSWORD: "test",
  ALERT_FROM_EMAIL: "alerts@localhost.test",
  LOG_LEVEL: "warn",
});

const qaEmail = fs.readFileSync(path.join(__dirname, "qa-login.txt"), "utf8").match(/^email=(.+)$/m)[1].trim();
const { prisma } = require(path.join(backend, "dist", "services", "prisma.js"));
const { runAlertCycle } = require(path.join(backend, "dist", "services", "alertService.js"));

(async () => {
  if (await prisma.smtpSettings.findFirst()) throw new Error("SMTP settings are saved in the database; this test would use them. Aborting.");
  const qa = await prisma.user.findUnique({ where: { email: qaEmail } });
  const paused = await prisma.alertSubscription.findMany({ where: { active: true, userId: { not: qa.id } }, select: { id: true } });
  await prisma.alertSubscription.updateMany({ where: { id: { in: paused.map((s) => s.id) } }, data: { active: false } });
  try {
    await prisma.alertSentLog.deleteMany({ where: { userId: qa.id } });
    await prisma.alertSubscription.upsert({
      where: { userId: qa.id },
      create: { userId: qa.id, keywords: ["thermal imager", "night vision", "PTZ camera"], active: true },
      update: { keywords: ["thermal imager", "night vision", "PTZ camera"], active: true },
    });
    const first = await runAlertCycle();
    const second = await runAlertCycle();
    const logged = await prisma.alertSentLog.count({ where: { userId: qa.id } });
    console.log(JSON.stringify({ firstRun: first, secondRun: second, sentLogRows: logged }));
  } finally {
    await prisma.alertSubscription.deleteMany({ where: { userId: qa.id } });
    await prisma.alertSentLog.deleteMany({ where: { userId: qa.id } });
    await prisma.alertSubscription.updateMany({ where: { id: { in: paused.map((s) => s.id) } }, data: { active: true } });
    console.log(`restored ${paused.length} real subscription(s)`);
    await prisma.$disconnect();
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
