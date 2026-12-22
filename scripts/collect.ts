// Builds the public listings file for the browser version: node scripts/collect.ts <folder> [previous listings.json, a file or address]
// It reads public sources only. It never opens data/, so nothing of yours can end up in the file.
// COMMIT is the version of the code this goes out with, so the next morning can rebuild that one (scripts/plan.ts).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDb } from "../server/open.ts";
import { safeFetch } from "../server/safe-fetch.ts";
import { saveSettings } from "../server/settings.ts";
import { collect, type Feed } from "../server/feed.ts";
import type { Ctx } from "../server/context.ts";

const [folder, previous] = process.argv.slice(2), num = (k: string, or: number) => Number(process.env[k] ?? or);
if (!folder) throw new Error("Say which folder to write to.");
const db = openDb(":memory:");
saveSettings(db, { timezone: "America/New_York" });
const ctx: Ctx = { db, config: { braveKey: null } as Ctx["config"], now: () => new Date(), fetch: safeFetch, googleFetch: fetch, mail: { ready: false, label: "", send: async () => {} }, ai: null, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), kick: () => {} };
let before: Feed | null = null;
if (previous) try {
  const text = /^https:/.test(previous) ? (await safeFetch(previous, { maxBytes: 40_000_000, timeoutMs: 60_000 })).body : readFileSync(previous, "utf8"), f = JSON.parse(text);
  if (f.v === 1) before = f;
} catch { console.log("No earlier listings to build on, so every posting is read fresh."); }
const began = Date.now(), feed = await collect(ctx, before, { boards: num("READ_BOARDS", 900), pages: num("READ_PAGES", 150), slow: num("READ_SLOW", 60), minutes: num("READ_MINUTES", 12) }, console.log);
mkdirSync(folder, { recursive: true });
const body = JSON.stringify(feed), n = feed.sources.reduce((s, x) => s + x.items.length, 0);
writeFileSync(join(folder, "listings.json"), body);
writeFileSync(join(folder, "latest.json"), JSON.stringify({ v: feed.v, builtAt: feed.builtAt, count: n, commit: process.env.COMMIT }));
console.log(`${n.toLocaleString("en-US")} listings from ${feed.sources.filter((s) => !s.error).length} of ${feed.sources.length} sources, ${(body.length / 1e6).toFixed(1)} MB, in ${Math.round((Date.now() - began) / 1000)} s`);
