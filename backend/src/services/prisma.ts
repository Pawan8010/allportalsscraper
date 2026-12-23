import { PrismaClient } from "@prisma/client";

// Single shared Prisma client instance for the whole process.
export const prisma = new PrismaClient();

export async function disconnectPrisma(): Promise<void> {
  await prisma.$disconnect();
}

// Errors that mean "the database was briefly out of reach", not "this write
// is wrong": connection refused or timed out (P1001/P1002), connection closed
// (P1017), pool exhausted (P2024). A busy host (swapping, a long checkpoint)
// produces these for a few seconds; retrying then loses nothing.
const TRANSIENT_CODES = new Set(["P1001", "P1002", "P1017", "P2024"]);
const TRANSIENT_TEXT = /can't reach database server|connection (?:pool|closed|reset|refused|terminated)|timed out fetching a new connection/i;

export function isTransientDbError(err: unknown): boolean {
  const code = (err as { code?: unknown })?.code;
  if (typeof code === "string" && TRANSIENT_CODES.has(code)) return true;
  return TRANSIENT_TEXT.test(String((err as { message?: unknown })?.message ?? err));
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs a database call, retrying it with backoff while the failure is transient. */
export async function withDbRetry<T>(operation: () => Promise<T>, attempts = 4, baseDelayMs = 1_000): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await operation();
    } catch (err) {
      if (attempt >= attempts || !isTransientDbError(err)) throw err;
      await sleep(baseDelayMs * 2 ** (attempt - 1));
    }
  }
}
