// The browser version's engine. It runs the server's own routes in a background thread, on a database in this
// browser's private storage. Only one tab can hold that database, so the others pass their requests to it.
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { Hono } from "hono";
import type { Ctx } from "../../../server/context.ts";
import type { Config } from "../../../server/config.ts";
import { insert, migrate, one, type DB } from "../../../server/db.ts";
import { catchUp, rescore } from "../../../server/discovery.ts";
import { body, dataRoutes, eraseAll, settingsView, showError } from "../../../server/routes.ts";
import { due, execute, runJobs, runNow, startOver } from "../../../server/scheduler.ts";
import { UserError, getRaw, setRaw } from "../../../server/settings.ts";
import { today } from "../../../server/context.ts";
import { boardFetch } from "./fetch.ts";
import { listings } from "./listings.ts";
import { wrap } from "./sqlite.ts";
import * as cloud from "./sync.ts";

declare const __BUILD__: string;
const MIGRATIONS = import.meta.glob<string>("../../../server/migrations/*.sql", { query: "?raw", import: "default", eager: true });
export interface Ask { id: number; from: string; path: string; method: string; body?: unknown; file?: File }
export interface Answer { id: number; to: string; status: number; text: string; type: string; name?: string }
type Note = { kind: "ask"; ask: Ask } | { kind: "answer"; answer: Answer } | { kind: "leader" } | { kind: "changed" } | { kind: "seen" };

const me = crypto.randomUUID(), bus = new BroadcastChannel("shortlist"), page = (m: unknown) => (self as unknown as Worker).postMessage(m);
const base = new URL(import.meta.env.BASE_URL, self.location.origin).href, files = listings(base);
let handle: ((a: Ask) => Promise<Answer>) | null = null, seen: () => void = () => {}, waiting: Ask[] = [];
const sentAway = new Map<number, Ask>();
const say = (n: Note) => bus.postMessage(n), changed = () => { page({ changed: true }); say({ kind: "changed" }); };

// ---------- the database ----------

/** How many files the database gets. They're counted at every start, because a first visit that's cut off can leave too few to ever save anything. */
const FILES = 6;
/** The database program is a download of its own, so a dropped connection gets a few more tries. */
async function engine() {
  for (let i = 0; ; i++) try { return await sqlite3InitModule(); } catch { if (i === 3) throw new Error("download"); await new Promise((r) => setTimeout(r, 500 * 2 ** i)); }
}
async function open(): Promise<{ db: DB; kept: boolean }> {
  const sqlite = await engine();
  let raw, kept = true;
  try {
    // A tab that just closed can take a moment to let go of the files.
    for (let i = 0; ; i++) try { const pool = await sqlite.installOpfsSAHPoolVfs({ name: `shortlist${i || ""}`, directory: "/shortlist", initialCapacity: FILES }); await pool.reserveMinimumCapacity(FILES); raw = new pool.OpfsSAHPoolDb("/shortlist.db"); break; } catch (e) { if (i === 6 || !navigator.storage?.getDirectory) throw e; await new Promise((r) => setTimeout(r, 250 * (i + 1))); }
  } catch (e) { console.warn("This browser can't keep a database here:", (e as Error).message); raw = new sqlite.oo1.DB(":memory:"); kept = false; }
  const db = wrap(raw as never);
  db.exec("PRAGMA foreign_keys = ON; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -16000;");
  migrate(db, Object.entries(MIGRATIONS).map(([path, sql]) => ({ name: path.split("/").at(-1)!, sql })));
  return { db, kept };
}

async function lead() {
  const { db, kept } = await open();
  const config: Config = { dataDir: "", host: "", port: 0, origin: self.location.origin, key: null as never, cronSecret: null, setupCode: null, google: null, emailTransport: "off", smtpUrl: "", emailFrom: "", braveKey: null, aiModel: "", hasAiKey: false, demo: false };
  let jobs: Promise<void> | null = null, again = false;
  const ctx: Ctx = {
    db, config, now: () => new Date(), fetch: boardFetch, googleFetch: () => Promise.reject(new Error("Not available here")), mail: { ready: false, label: "", send: async () => {} }, ai: null, sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    kick: () => { if (jobs) { again = true; return; } jobs = runJobs(ctx).catch(() => {}).finally(() => { jobs = null; changed(); soon(); if (again) { again = false; ctx.kick(); } }); },
    read: files.reader(() => ctx),
  };
  const claim = () => { if (!one(db, "SELECT 1 FROM account")) insert(db, "account", { id: 1, password_hash: "", created_at: ctx.now().toISOString() }); }; // some rules wait for an account to exist
  claim(); startOver(db);

  // ----- syncing -----
  let timer: ReturnType<typeof setTimeout> | undefined, busy: Promise<unknown> | null = null, dirty = false, tries = 0, pulledAt = 0;
  const exchange = async () => {
    if (!cloud.getState(db)) return;
    if (busy) { dirty = true; return busy; }
    clearTimeout(timer); timer = undefined; dirty = false; pulledAt = Date.now();
    busy = cloud.sync(db, (u, i) => fetch(u, i), ctx.now).then((r) => { tries = 0; if (r.changed) { rescore(ctx); changed(); } }, (e) => { tries++; changed(); if (tries < 6) later(15_000 * 2 ** tries); throw e; }).finally(() => { busy = null; if (dirty) later(1500); });
    return busy;
  };
  const later = (ms: number) => { clearTimeout(timer); timer = setTimeout(() => void exchange().catch(() => {}), ms); };
  const soon = () => { if (cloud.getState(db)) later(5000); };

  // ----- routes -----
  const app = new Hono();
  app.onError(showError);
  app.get("/api/session", (c) => c.json({ signedIn: true, needsSetup: false, needsCode: false, demo: false, kept }));
  app.get("/api/sync", (c) => { const s = cloud.getState(db); return c.json(s ? { repo: s.repo, at: s.at, error: s.error, busy: !!busy } : null); });
  app.post("/api/sync", async (c) => { const b = await body(c); const r = await cloud.connect(db, (u, i) => fetch(u, i), ctx.now, String(b.repo ?? ""), String(b.token ?? "")); if (r.changed) rescore(ctx); changed(); return c.json({ ok: true }); });
  app.post("/api/sync/now", async (c) => { await exchange(); return c.json({ ok: true }); });
  app.delete("/api/sync", (c) => { cloud.disconnect(db); return c.json({ ok: true }); });
  app.post("/api/restore", async (c) => { const f = (await c.req.parseBody()).file; if (!(f instanceof File)) throw new UserError("Choose the file you exported."); let d; try { d = JSON.parse(await f.text()); } catch { throw new UserError("That file couldn't be read. Export it again and try once more."); } const r = cloud.restore(db, d); rescore(ctx); return c.json(r); });
  app.post("/api/run/discovery", async (c) => { const had = getRaw(db, "listings"), at = (await files.newest(true)).builtAt; await files.load(); const r = await runNow(ctx, "discovery"); if (r?.status === "done") setRaw(db, "listings", at); files.drop(); return c.json({ started: true, result: r, at, newer: at !== had }); });
  app.get("/api/listings", (c) => c.json({ builtAt: getRaw(db, "listings") }));
  app.post("/api/delete-everything", (c) => { eraseAll(db); claim(); catchUp(ctx); setRaw(db, "listings", null); setTimeout(refresh); return c.json({ ok: true }); });
  dataRoutes(app, ctx);
  app.all("/api/*", (c) => c.json({ error: "Not found." }, 404));

  handle = async (a) => {
    const form = a.file && new FormData();
    if (form) form.append("file", a.file!);
    const res = await app.fetch(new Request(`${self.location.origin}/api${a.path}`, { method: a.method, ...(form ? { body: form } : a.body !== undefined && { body: JSON.stringify(a.body), headers: { "content-type": "application/json" } }) }));
    if (a.method !== "GET" && res.ok && !a.path.startsWith("/sync")) { soon(); say({ kind: "changed" }); if (a.from !== me) page({ changed: true }); }
    return { id: a.id, to: a.from, status: res.status, text: await res.text(), type: res.headers.get("content-type") ?? "", name: /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] };
  };

  // ----- things that happen on their own -----
  const refresh = async () => {
    for (const w of due(ctx)) if (w.kind === "reminders") await execute(ctx, w.kind, w.slot);
    try {
      const n = await files.newest();
      if (getRaw(db, "listings") !== n.builtAt) { await files.load(); const r = await execute(ctx, "discovery", `listings:${n.builtAt}`); if (r?.status === "done") setRaw(db, "listings", n.builtAt); files.drop(); }
    } catch { /* offline: yesterday's listings are still here */ }
    changed();
  };
  let shown = Date.now();
  seen = () => { if (Date.now() - pulledAt > 20_000) void exchange().catch(() => {}); if (Date.now() - shown > 15 * 60_000) { shown = Date.now(); void refresh(); } };

  const mark = `${__BUILD__}:${today(ctx)}`;
  if (getRaw(db, "caught_up") !== mark) { catchUp(ctx); setRaw(db, "caught_up", mark); }
  say({ kind: "leader" });
  for (const a of waiting.splice(0)) void reply(a);
  page({ ready: true });
  await exchange().catch(() => {});
  ctx.kick();
  await refresh();
  setInterval(() => { shown = Date.now(); void refresh(); }, 30 * 60_000);
  self.addEventListener("online", () => void exchange().catch(() => {}));
  hidden = () => { if (timer) void exchange().catch(() => {}); };
}
let hidden: () => void = () => {};

// ---------- passing requests around ----------

async function reply(a: Ask) {
  const answer = await handle!(a);
  if (a.from === me) page({ answer }); else say({ kind: "answer", answer });
}
const forward = (a: Ask) => { sentAway.set(a.id, a); say({ kind: "ask", ask: a }); setTimeout(() => { if (sentAway.delete(a.id)) page({ answer: { id: a.id, to: me, status: 503, type: "application/json", text: JSON.stringify({ error: "Shortlist is open in another tab that isn't answering. Close that tab, then reload this one." }) } }); }, 25_000); };
/** A tab left open since before an update holds the list with its old version, and can't do what's new in this one. */
const fromAnother = (a: Answer): Answer => (a.status === 404 && a.text === JSON.stringify({ error: "Not found." }) ? { ...a, text: JSON.stringify({ error: "An older version of Shortlist is still open in another tab. Close that tab, then try again." }) } : a);
let follower = false;
self.onmessage = (e: MessageEvent) => {
  const m = e.data as { ask?: Omit<Ask, "from">; visible?: boolean };
  if (m.visible !== undefined) { if (m.visible) { seen(); say({ kind: "seen" }); } else hidden(); return; }
  if (!m.ask) return;
  const a: Ask = { ...m.ask, from: me };
  if (handle) void reply(a); else if (follower) forward(a); else waiting.push(a);
};
bus.onmessage = (e: MessageEvent<Note>) => {
  const n = e.data;
  if (n.kind === "ask" && handle) void reply(n.ask);
  else if (n.kind === "answer" && n.answer.to === me) { if (sentAway.delete(n.answer.id)) page({ answer: fromAnother(n.answer) }); }
  else if (n.kind === "changed") page({ changed: true });
  else if (n.kind === "seen") seen();
  else if (n.kind === "leader" && !handle) for (const a of sentAway.values()) if (a.method === "GET") say({ kind: "ask", ask: a }); // the tab that held these has closed
};
const hold = () => new Promise<never>((_, no) => lead().catch((e) => { page({ broken: (e as Error).message }); no(e); }));
void navigator.locks.request("shortlist", { ifAvailable: true }, async (got) => {
  if (got) return hold();
  follower = true;
  for (const a of waiting.splice(0)) forward(a);
  page({ ready: true });
  void navigator.locks.request("shortlist", async () => { const mine = [...sentAway.values()]; follower = false; waiting.push(...mine.filter((a) => a.method === "GET")); for (const a of mine) sentAway.delete(a.id); return hold(); });
}).catch(() => {});
