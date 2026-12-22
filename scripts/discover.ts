// Runs one real discovery pass from the terminal: npm run discover
import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../server/config.ts";
import { all } from "../server/db.ts";
import { openDb } from "../server/open.ts";
import { safeFetch } from "../server/safe-fetch.ts";
import { createMailer } from "../server/mail.ts";
import { createAi } from "../server/ai.ts";
import { runNow } from "../server/scheduler.ts";
import { seedSources } from "../server/discovery.ts";
import type { Ctx } from "../server/context.ts";

if (existsSync(".env")) process.loadEnvFile(".env");
const config = loadConfig();
const ctx: Ctx = { db: openDb(join(config.dataDir, "shortlist.db")), config, now: () => new Date(), fetch: safeFetch, googleFetch: fetch, mail: createMailer(config), ai: createAi(config), sleep: (ms) => new Promise((r) => setTimeout(r, ms)), kick: () => {} };
seedSources(ctx);
console.time("discovery");
console.log((await runNow(ctx, "discovery"))?.summary);
console.timeEnd("discovery");
console.table(all(ctx.db, "SELECT label, last_count listings, CASE WHEN last_error IS NULL THEN 'ok' ELSE last_error END result FROM sources"));
ctx.db.close();
