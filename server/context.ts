import type { DB } from "./db.ts";
import type { SafeFetch } from "./safe-fetch.ts";
import type { Mailer } from "./mail.ts";
import type { AI } from "./ai.ts";
import type { Config } from "./config.ts";
import type { SourceResult } from "./sources/index.ts";
import { todayIn } from "../shared/dates.ts";
import { getSettings } from "./settings.ts";

/** Everything with a side effect, gathered here so tests can swap any piece. */
export interface Ctx {
  db: DB; config: Config; now: () => Date;
  fetch: SafeFetch;            // public web pages only
  googleFetch: typeof fetch;   // fixed Google API hosts
  mail: Mailer; ai: AI | null;
  sleep: (ms: number) => Promise<void>;
  kick: () => void;            // wake the background worker
  /** Set by the browser version, which gets listings already collected and read by the daily job. */
  read?: (kind: string, config: Record<string, string>) => Promise<SourceResult>;
}
/** Thrown when a message may or may not have gone out, so it is never sent twice. */
export class UncertainSend extends Error {}
export const iso = (ctx: Ctx) => ctx.now().toISOString();
export const today = (ctx: Ctx) => todayIn(getSettings(ctx.db).timezone, ctx.now());
