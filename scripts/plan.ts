// Decides what a publishing run on GitHub should do: node scripts/plan.ts
// GitHub starts scheduled runs late and drops some when it's busy, so the workflow asks for several a day. The first to arrive does the work.
// It uses nothing from node_modules, so a run with nothing to do ends in seconds.
import { appendFileSync } from "node:fs";

export interface Live { builtAt?: string; commit?: string }
export interface Run { event: string; listings?: string; sha: string }

/** Listings are today's if they were collected after the latest 10:00 UTC, which is 5 or 6 a.m. Eastern. A run delayed past midnight still does the day it was meant for. */
function todays(builtAt: string | undefined, now: Date): boolean {
  const morning = new Date(now); morning.setUTCHours(10, 0, 0, 0);
  if (morning > now) morning.setUTCDate(morning.getUTCDate() - 1);
  return Date.parse(builtAt ?? "") >= +morning;
}
export function plan(run: Run, live: Live, now: Date): { tests: boolean; build: boolean; commit: string } {
  const listings = run.event === "schedule" ? "if today's are missing" : run.listings || "no";
  if (listings === "no") return { tests: true, build: true, commit: run.sha };
  // The version that's live passed its checks. Newer code may have failed them, so it can't go out with the morning's listings.
  return { tests: false, build: listings === "yes" || !todays(live.builtAt, now), commit: /^[0-9a-f]{40}$/.test(live.commit ?? "") ? live.commit! : run.sha };
}

if (import.meta.main) {
  const { EVENT = "push", LISTINGS, SHA = "", SITE = "", GITHUB_OUTPUT } = process.env, run = { event: EVENT, listings: LISTINGS, sha: SHA };
  let live: Live = {};
  if (!plan(run, live, new Date()).tests) for (let i = 1; ; i++) try {
    const r = await fetch(`${SITE}/listings/latest.json`, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`it answered ${r.status}`);
    live = await r.json() as Live; break;
  } catch (e) { if (i === 4) throw new Error(`The live site couldn't be read, so this run stops and a later one tries again: ${(e as Error).message}`); await new Promise((r) => setTimeout(r, 5000 * i)); }
  const p = plan(run, live, new Date());
  console.log(live.builtAt ? `Live listings are from ${live.builtAt}, version ${live.commit ?? "unknown"}.` : "", p.build ? (p.tests ? "Checking and publishing this change." : `Refreshing the listings for version ${p.commit}.`) : "Today's listings are already in. Nothing to do.");
  if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, Object.entries(p).map(([k, v]) => `${k}=${v}\n`).join(""));
}
