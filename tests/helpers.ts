import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { openDb } from "../server/open.ts";
import { migrate } from "../server/db.ts";
import { wrap } from "../web/src/local/sqlite.ts";
import { createApi } from "../server/api.ts";
import { FetchError, type SafeFetch } from "../server/safe-fetch.ts";
import type { Ctx } from "../server/context.ts";
import type { Message } from "../server/mail.ts";
import { saveSettings } from "../server/settings.ts";

// DB=browser runs every rule against the database the browser version uses.
const wasm = process.env.DB === "browser" ? await (await import("@sqlite.org/sqlite-wasm")).default() : null, SQL = new URL("../server/migrations/", import.meta.url);
export function openBrowserDb(w = wasm!) {
  const db = wrap(new w.oo1.DB(":memory:"));
  db.pragma("foreign_keys = ON");
  migrate(db, readdirSync(SQL).map((name) => ({ name, sql: readFileSync(new URL(name, SQL), "utf8") })));
  return db;
}
export function makeCtx(at = "2027-01-11T15:00:00Z") {
  const sent: Message[] = [], pages = new Map<string, string | Error>(), clock = { now: new Date(at) };
  const fetch: SafeFetch = async (url) => {
    const p = pages.get(url);
    if (p === undefined) throw new FetchError("The site couldn't be reached.");
    if (p instanceof Error) throw p;
    return { url, status: 200, type: p.trimStart().startsWith("{") || p.trimStart().startsWith("[") ? "application/json" : "text/html", body: p };
  };
  const mail = { ready: true, label: "test", fail: null as Error | null, async send(m: Message) { if (this.fail) throw this.fail; sent.push(m); } };
  const ctx: Ctx = {
    db: wasm ? openBrowserDb() : openDb(":memory:"), now: () => clock.now, fetch, googleFetch: async () => { throw new Error("offline"); }, mail, ai: null, sleep: async () => {}, kick: () => {},
    config: { dataDir: "", host: "127.0.0.1", port: 4173, origin: "http://localhost:4173", key: randomBytes(32), cronSecret: "cron-test", setupCode: null, google: { id: "test-id", secret: "test-secret" }, emailTransport: "off", smtpUrl: "", emailFrom: "", braveKey: null, aiModel: "test", hasAiKey: false, demo: false },
  };
  saveSettings(ctx.db, { timezone: "America/New_York" });
  return { ctx, sent, pages, clock, mail };
}
export async function client(ctx: Ctx) {
  const app = createApi(ctx);
  let cookie = "";
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.request(`http://localhost:4173${path}`, { method, headers: { host: "localhost:4173", origin: "http://localhost:4173", cookie, ...(body !== undefined && { "content-type": "application/json" }), ...headers }, ...(body !== undefined && { body: JSON.stringify(body) }) });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0]!;
    const text = await res.text();
    let json: any = text; try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, json, headers: res.headers };
  };
  await call("POST", "/api/setup", { password: "correct horse battery" });
  ctx.db.exec("DELETE FROM sources");
  const ok = async (method: string, path: string, body?: unknown) => { const r = await call(method, path, body); if (r.status !== 200) throw new Error(`${method} ${path}: ${r.status} ${JSON.stringify(r.json)}`); return r.json; };
  return { call, app, get: (p: string) => ok("GET", p), post: (p: string, b: unknown = {}) => ok("POST", p, b), patch: (p: string, b: unknown) => ok("PATCH", p, b), del: (p: string) => ok("DELETE", p) };
}
