import { DateTime } from "luxon";
import { iso, today, type Ctx } from "./context.ts";
import { all, insert, newId, one, patch, run, type DB } from "./db.ts";
import { getRaw, getSettings } from "./settings.ts";
import { runDiscovery } from "./discovery.ts";
import { runReminders } from "./notify.ts";
import { digestSlot, nextDigest, sendDigest } from "./digest.ts";
import { scanGmail } from "./gmail.ts";
import { extractInto } from "./extract.ts";
import { clean } from "./text.ts";
import { UserError } from "./settings.ts";

const LEASE = { discovery: 20, gmail: 15, digest: 5, reminders: 2 } as const;
export type RunKind = keyof typeof LEASE;
const MAX_TRIES = 3;

/**
 * Claims one slot of work, such as today's discovery. The unique (kind, slot) row means a slot runs once,
 * survives a restart through its lease, and retries a failure with growing gaps.
 */
export function claim(ctx: Ctx, kind: RunKind, slot: string): string | null {
  const { db } = ctx, now = ctx.now(), at = now.toISOString(), lease = new Date(now.getTime() + LEASE[kind] * 60_000).toISOString();
  return db.transaction(() => {
    const r = one(db, "SELECT * FROM runs WHERE kind=? AND slot=?", kind, slot);
    if (!r) {
      const id = newId();
      insert(db, "runs", { id, kind, slot, status: "running", started_at: at, lease_until: lease });
      return id;
    }
    const stale = r.status === "running" && r.lease_until < at;
    const retry = r.status === "failed" && r.attempts < MAX_TRIES && now.getTime() - Date.parse(r.finished_at) > 5 * 60_000 * 3 ** (r.attempts - 1);
    if (!stale && !retry) return null;
    if (stale && r.attempts >= MAX_TRIES) { patch(db, "runs", r.id, { status: "failed", finished_at: at, error: "Stopped before finishing" }); return null; }
    patch(db, "runs", r.id, { status: "running", attempts: r.attempts + 1, started_at: at, lease_until: lease, error: null });
    return r.id as string;
  })();
}
/** For the browser version, where only one page at a time can open the database. Work still marked as under way was cut off when its page closed, so it starts over. */
export const startOver = (db: DB) => { db.exec("DELETE FROM runs WHERE status='running'; UPDATE jobs SET lease_until=NULL, attempts=attempts-1 WHERE lease_until IS NOT NULL"); };
export async function execute(ctx: Ctx, kind: RunKind, slot: string): Promise<{ status: string; summary: string } | null> {
  const id = claim(ctx, kind, slot);
  if (!id) return null;
  const end = (status: string, summary: string, error: string | null = null) => { patch(ctx.db, "runs", id, { status, summary, error, finished_at: iso(ctx), lease_until: null }); return { status, summary: error ?? summary }; };
  try {
    if (kind === "discovery") { const r = await runDiscovery(ctx); return end(r.checked === 0 && r.failed.length ? "failed" : "done", r.text, r.checked === 0 && r.failed.length ? "No source could be reached" : null); }
    if (kind === "gmail") { const r = await scanGmail(ctx); return end("done", `Checked ${r.checked} messages, found ${r.found} ${r.found === 1 ? "update" : "updates"}`); }
    if (kind === "digest") { const s = await sendDigest(ctx, slot); return end(s === "failed" ? "failed" : "done", { sent: "Sent", skipped: "Already handled", failed: "", uncertain: "May have been sent, so it wasn't repeated" }[s], s === "failed" ? "The email couldn't be sent" : null); }
    runReminders(ctx);
    return end("done", "Reminders updated");
  } catch (e) { return end("failed", "", clean((e as Error).message, 300)); }
}

export function due(ctx: Ctx): { kind: RunKind; slot: string }[] {
  const s = getSettings(ctx.db), now = DateTime.fromJSDate(ctx.now(), { zone: s.timezone }), day = today(ctx), out: { kind: RunKind; slot: string }[] = [];
  out.push({ kind: "reminders", slot: now.toFormat("yyyy-MM-dd'T'HH") });
  // Opening the laptop after 7 still runs today's check. The date is the slot, so changing time zones can't run it twice in a day.
  if (s.discoveryEnabled && now.toFormat("HH:mm") >= s.discoveryTime) out.push({ kind: "discovery", slot: day });
  if (one(ctx.db, "SELECT 1 FROM connections WHERE provider='gmail'")) out.push({ kind: "gmail", slot: `${day}T${String(Math.floor(now.hour / 3) * 3).padStart(2, "0")}` });
  if (s.digest.enabled && s.digest.verified && ctx.mail.ready) { const d = digestSlot(ctx); if (d) out.push({ kind: "digest", slot: d.week }); }
  return out;
}

export async function runJobs(ctx: Ctx) {
  const { db } = ctx;
  for (;;) {
    const at = iso(ctx);
    const j = one(db, "UPDATE jobs SET lease_until=?, attempts=attempts+1 WHERE id=(SELECT id FROM jobs WHERE run_after<=? AND (lease_until IS NULL OR lease_until<?) ORDER BY created_at LIMIT 1) RETURNING *", new Date(ctx.now().getTime() + 3 * 60_000).toISOString(), at, at);
    if (!j) return;
    if (j.attempts <= 3) try { await extractInto(ctx, JSON.parse(j.payload).id); } catch { /* recorded on the record itself */ }
    run(db, "DELETE FROM jobs WHERE id=?", j.id);
  }
}
let ticking = false;
export async function tick(ctx: Ctx) {
  // Before setup there are no sources or time zone yet, and running would use up today's slot for nothing.
  if (ticking || !one(ctx.db, "SELECT 1 FROM account")) return;
  ticking = true;
  try { for (const w of due(ctx)) await execute(ctx, w.kind, w.slot); } finally { ticking = false; }
}
export function startScheduler(ctx: Ctx): () => void {
  let jobs: Promise<void> | null = null, again = false;
  const kick = () => { if (jobs) { again = true; return; } jobs = runJobs(ctx).catch(() => {}).finally(() => { jobs = null; if (again) { again = false; kick(); } }); };
  const loop = () => { kick(); tick(ctx).catch((e) => console.error("Scheduled work failed:", (e as Error).message)); };
  ctx.kick = () => void setImmediate(loop);
  const timer = setInterval(loop, 30_000);
  setTimeout(loop, 1500);
  return () => clearInterval(timer);
}

/** A manual run shares the lock with the scheduled one, so two never overlap. */
export async function runNow(ctx: Ctx, kind: "discovery" | "gmail") {
  if (one(ctx.db, "SELECT 1 FROM runs WHERE kind=? AND status='running' AND lease_until>?", kind, iso(ctx))) throw new UserError("It's already running.", 409);
  return execute(ctx, kind, `manual:${newId()}`);
}
export function runStatus(ctx: Ctx) {
  const { db } = ctx, s = getSettings(db), now = DateTime.fromJSDate(ctx.now(), { zone: s.timezone }), [hour, minute] = s.discoveryTime.split(":").map(Number) as [number, number];
  let next = now.set({ hour, minute, second: 0, millisecond: 0 });
  if (next <= now || one(db, "SELECT 1 FROM runs WHERE kind='discovery' AND slot=? AND status='done'", today(ctx))) next = next <= now ? next.plus({ days: 1 }) : next.plus({ days: next.toISODate() === today(ctx) ? 1 : 0 });
  const last = (k: string, ok = true) => one(db, `SELECT finished_at at, summary FROM runs WHERE kind=? ${ok ? "AND status='done'" : ""} ORDER BY started_at DESC LIMIT 1`, k) ?? null;
  // The browser version reads a file of listings that was made earlier, so what counts is when they were gathered, not when this browser got to them.
  const found = last("discovery"), made = getRaw<string>(db, "listings");
  return {
    discovery: { last: found && { ...found, at: made ?? found.at }, next: s.discoveryEnabled ? next.toUTC().toISO() : null, running: !!one(db, "SELECT 1 FROM runs WHERE kind='discovery' AND status='running' AND lease_until>?", iso(ctx)) },
    digest: { last: one(db, "SELECT updated_at at, status, week FROM digests ORDER BY updated_at DESC LIMIT 1") ?? null, next: s.digest.enabled ? nextDigest(ctx) : null },
    gmail: { last: last("gmail"), running: !!one(db, "SELECT 1 FROM runs WHERE kind='gmail' AND status='running' AND lease_until>?", iso(ctx)) },
    history: all(db, "SELECT kind, slot, status, attempts, started_at startedAt, finished_at finishedAt, summary, error FROM runs WHERE kind<>'reminders' ORDER BY started_at DESC LIMIT 30"),
  };
}
