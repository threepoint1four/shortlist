import { describe, expect, test } from "vitest";
import { client, makeCtx } from "./helpers.ts";
import { all, one, run, type DB } from "../server/db.ts";
import { ingest, seedSources } from "../server/discovery.ts";
import { getSettings, saveSettings } from "../server/settings.ts";
import { connect, disconnect, getState, merge, restore, snapshot, sync, write } from "../web/src/local/sync.ts";

const KEY = "github_pat_test_only_0000000000";
/** A private repository with one file, answering the way GitHub's API does. */
function github() {
  const g = { file: null as null | { text: string; sha: string }, saves: 0, private: true, token: KEY, canWrite: true, stale: [] as { text: string; sha: string }[], beforeSave: null as null | (() => Promise<void> | void), hosts: new Set<string>() };
  const answer = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });
  const http = async (url: string, init: RequestInit = {}) => {
    const u = new URL(url), h = init.headers as Record<string, string>; g.hosts.add(u.host);
    if (h.authorization !== `Bearer ${g.token}`) return answer(401);
    if (u.pathname === "/repos/me/data") return answer(200, { private: g.private });
    if (u.pathname !== "/repos/me/data/contents/shortlist.json") return answer(404);
    if (init.method !== "PUT") { const f = g.stale.shift() ?? g.file; return f ? answer(200, { sha: f.sha, content: Buffer.from(f.text).toString("base64").replace(/(.{60})/g, "$1\n") }) : answer(404); }
    if (!g.canWrite) return answer(403);
    if (g.beforeSave) { const f = g.beforeSave; g.beforeSave = null; await f(); }
    const b = JSON.parse(String(init.body));
    if ((b.sha ?? null) !== (g.file?.sha ?? null)) return answer(409);
    g.file = { text: Buffer.from(b.content, "base64").toString(), sha: `sha${++g.saves}` };
    return answer(200, { content: { sha: g.file.sha } });
  };
  return { g, http };
}
const now = () => new Date("2027-01-11T15:00:00Z"), quick = async () => {};
async function device() {
  const m = makeCtx(), api = await client(m.ctx), db = m.ctx.db;
  db.exec("DELETE FROM settings WHERE key LIKE 'sources_%'"); seedSources(m.ctx);
  const add = async (title: string, organization = "Northwind", more: object = {}) => { const r = await api.post("/api/quick-add", { text: `${title} at ${organization}`, ...more }); m.clock.now = new Date(m.clock.now.getTime() + 1000); return r.id as string; };
  const edit = async (id: string, b: object) => { m.clock.now = new Date(m.clock.now.getTime() + 1000); await api.patch(`/api/opportunities/${id}`, b); };
  const titles = () => all(db, "SELECT title FROM opportunities WHERE archived_at IS NULL ORDER BY title").map((r) => r.title);
  return { ...m, api, db, add, edit, titles };
}
const agree = (a: DB, b: DB) => expect(write(snapshot(a))).toBe(write(snapshot(b)));

describe("sync", () => {
  test("a second device gets everything, and later edits on each reach the other", async () => {
    const { g, http } = github(), a = await device(), b = await device();
    const id = await a.add("Lab Program"); await a.api.post(`/api/opportunities/${id}/tasks`, { title: "Ask for a letter", due: "2027-01-20" }); await a.api.post(`/api/opportunities/${id}/events`, { type: "deadline", date: "2027-02-01" });
    await connect(a.db, http, now, "https://github.com/me/data/", ` ${KEY}\n`); await connect(b.db, http, now, "me/data", KEY);
    expect(b.titles()).toEqual(["Lab Program"]); agree(a.db, b.db);
    expect(one(b.db, "SELECT title, due FROM tasks")).toEqual({ title: "Ask for a letter", due: "2027-01-20" });
    await a.edit(id, { notes: "From the laptop" }); await b.add("Data Intern"); // different records on each side
    await sync(a.db, http, now, quick); await sync(b.db, http, now, quick); await sync(a.db, http, now, quick);
    expect(a.titles()).toEqual(["Data Intern", "Lab Program"]); expect(one(b.db, "SELECT notes FROM opportunities WHERE id=?", id)!.notes).toBe("From the laptop"); agree(a.db, b.db);
    expect([...g.hosts]).toEqual(["api.github.com"]);
  });

  test("with nothing new, syncing saves nothing, and two devices don't trade changes forever", async () => {
    const { g, http } = github(), a = await device(), b = await device();
    await a.add("Lab Program"); await connect(a.db, http, now, "me/data", KEY); await connect(b.db, http, now, "me/data", KEY); await sync(a.db, http, now, quick);
    const settled = g.saves;
    for (let i = 0; i < 3; i++) { await sync(a.db, http, now, quick); await sync(b.db, http, now, quick); }
    expect(g.saves).toBe(settled); agree(a.db, b.db);
  });

  test("different fields of one item, edited on both devices, are both kept", async () => {
    const { http } = github(), a = await device(), b = await device(), id = await a.add("Lab Program");
    await connect(a.db, http, now, "me/data", KEY); await connect(b.db, http, now, "me/data", KEY);
    await a.edit(id, { notes: "Rolling" }); await b.edit(id, { location: "Boston" }); await b.api.post("/api/bulk", { ids: [id], action: "status", status: "applied", appliedOn: "2027-01-10" });
    await sync(a.db, http, now, quick); await sync(b.db, http, now, quick); await sync(a.db, http, now, quick);
    for (const d of [a, b]) expect(one(d.db, "SELECT notes, location, status, applied_on FROM opportunities WHERE id=?", id)).toEqual({ notes: "Rolling", location: "Boston", status: "applied", applied_on: "2027-01-10" });
    agree(a.db, b.db);
  });

  test("deleting forever reaches the other device, but never beats an edit made there", async () => {
    const { http } = github(), a = await device(), b = await device(), gone = await a.add("Old Program"), kept = await a.add("Lab Program");
    await connect(a.db, http, now, "me/data", KEY); await connect(b.db, http, now, "me/data", KEY);
    await a.api.post("/api/bulk", { ids: [gone, kept], action: "archive" }); await a.api.post("/api/bulk", { ids: [gone, kept], action: "purge" }); await b.edit(kept, { notes: "Still want this" });
    await sync(a.db, http, now, quick); await sync(b.db, http, now, quick); await sync(a.db, http, now, quick);
    expect(a.titles()).toEqual(["Lab Program"]); expect(one(b.db, "SELECT 1 FROM opportunities WHERE id=?", gone)).toBeUndefined(); agree(a.db, b.db);
  });

  test("a save that lands first on another device is merged, not overwritten", async () => {
    const { g, http } = github(), a = await device(), b = await device();
    await connect(a.db, http, now, "me/data", KEY); await connect(b.db, http, now, "me/data", KEY);
    await a.add("Laptop Intern"); await b.add("Phone Intern"); g.beforeSave = async () => { await sync(b.db, http, now, quick); };
    await sync(a.db, http, now, quick); await sync(b.db, http, now, quick);
    expect(a.titles()).toEqual(["Laptop Intern", "Phone Intern"]); agree(a.db, b.db);
  });

  test("an out-of-date answer from GitHub can't undo recent work, and a version you restore there is used", async () => {
    const { g, http } = github(), a = await device(), id = await a.add("Lab Program");
    await connect(a.db, http, now, "me/data", KEY); const old = { ...g.file! };
    await a.edit(id, { notes: "New" }); await a.add("Second Program"); await sync(a.db, http, now, quick);
    g.stale = [old, old]; await sync(a.db, http, now, quick);
    expect(a.titles()).toEqual(["Lab Program", "Second Program"]); expect(one(a.db, "SELECT notes FROM opportunities WHERE id=?", id)!.notes).toBe("New");
    g.file = { text: old.text, sha: "restored" }; await sync(a.db, http, now, quick);
    expect(a.titles()).toEqual(["Lab Program"]);
  });

  test("a listing dismissed on one device is gone on the other, and bringing it back works too", async () => {
    const { http } = github(), a = await device(), b = await device(), item = { id: "feedid00000000000001", externalId: "x1", title: "Software Engineer Intern", organization: "Lakemont", url: "https://example.org/jobs/1", category: "software" as const, type: "role" as const, season: "Summer 2027" };
    for (const d of [a, b]) ingest(d.ctx, one(d.db, "SELECT * FROM sources LIMIT 1")!, [item], true);
    await connect(a.db, http, now, "me/data", KEY); await connect(b.db, http, now, "me/data", KEY);
    await a.api.post(`/api/discover/${item.id}`, { action: "not_relevant" }); await sync(a.db, http, now, quick); await sync(b.db, http, now, quick);
    expect(one(b.db, "SELECT state, feedback FROM discoveries")).toEqual({ state: "dismissed", feedback: "not_relevant" });
    await b.api.post(`/api/discover/${item.id}`, { action: "restore" }); await sync(b.db, http, now, quick); await sync(a.db, http, now, quick);
    expect(one(a.db, "SELECT state, feedback, COUNT(*) n FROM discoveries")).toEqual({ state: "new", feedback: "", n: 1 });
  });

  test("a new device follows your sources and settings instead of bringing its own back", async () => {
    const { http } = github(), a = await device(), b = await device();
    run(a.db, "DELETE FROM sources WHERE label='Notion'"); run(a.db, "UPDATE sources SET enabled=0 WHERE label='Figma'"); const p = getSettings(a.db).profile; saveSettings(a.db, { profile: { ...p, year: "sophomore", interests: ["combinatorics"] } });
    await connect(a.db, http, now, "me/data", KEY); await connect(b.db, http, now, "me/data", KEY);
    expect(one(b.db, "SELECT 1 FROM sources WHERE label='Notion'")).toBeUndefined(); expect(one(b.db, "SELECT enabled FROM sources WHERE label='Figma'")!.enabled).toBe(0); expect(getSettings(b.db).profile.year).toBe("sophomore");
    saveSettings(a.db, { reminderDays: [3] }); saveSettings(b.db, { profile: { ...getSettings(b.db).profile, school: "Example College" } });
    await sync(a.db, http, now, quick); await sync(b.db, http, now, quick); await sync(a.db, http, now, quick);
    for (const d of [a, b]) { expect(getSettings(d.db).reminderDays).toEqual([3]); expect(getSettings(d.db).profile).toMatchObject({ school: "Example College", interests: ["combinatorics"] }); }
  });

  test("history stays in the order things happened on both devices", async () => {
    const { http } = github(), a = await device(), b = await device(), id = await a.add("Lab Program");
    await connect(a.db, http, now, "me/data", KEY); await connect(b.db, http, now, "me/data", KEY); b.clock.now = new Date(a.clock.now.getTime() + 60_000);
    await b.api.post(`/api/opportunities/${id}/log`, { text: "Second" }); a.clock.now = new Date(a.clock.now.getTime() + 30_000); await a.api.post(`/api/opportunities/${id}/log`, { text: "First" });
    await sync(b.db, http, now, quick); await sync(a.db, http, now, quick); await sync(b.db, http, now, quick);
    for (const d of [a, b]) expect(all(d.db, "SELECT text FROM history WHERE kind='contact' ORDER BY id").map((r) => r.text)).toEqual(["First", "Second"]);
  });

  test("a public repository, a bad key, and a read-only key are refused in plain words, and nothing is sent", async () => {
    const { g, http } = github(), a = await device(); await a.add("Lab Program");
    g.private = false; await expect(connect(a.db, http, now, "me/data", KEY)).rejects.toThrow("is public"); expect(getState(a.db)).toBeNull(); expect(g.file).toBeNull();
    g.private = true; await expect(connect(a.db, http, now, "me/data", "github_pat_another_key_0000000")).rejects.toThrow("no longer accepts this key"); await expect(connect(a.db, http, now, "me/other", KEY)).rejects.toThrow("can't see me/other"); await expect(connect(a.db, http, now, "not a repo", KEY)).rejects.toThrow("name/repository");
    g.canWrite = false; await expect(connect(a.db, http, now, "me/data", KEY)).rejects.toThrow("can't save to it"); expect(getState(a.db)!.error).toMatch("can't save");
    disconnect(a.db); expect(getState(a.db)).toBeNull(); expect(a.titles()).toEqual(["Lab Program"]);
  });

  test("the key never leaves the browser except as GitHub's sign-in header", async () => {
    const { g, http } = github(), a = await device(); await a.add("Lab Program"); await connect(a.db, http, now, "me/data", KEY);
    expect(g.file!.text).not.toContain(KEY); expect(JSON.stringify((await a.api.get("/api/export/everything.json")))).not.toContain(KEY); expect(JSON.stringify(await a.api.get("/api/settings"))).not.toContain(KEY);
  });

  test("an export from the Mac brings everything across once, however often it's read", async () => {
    const mac = await device(), web = await device(), id = await mac.add("Lab Program"), old = await mac.add("Old Program");
    await mac.api.post(`/api/opportunities/${id}/events`, { type: "deadline", date: "2027-02-01" }); await mac.api.post("/api/bulk", { ids: [old], action: "archive" }); saveSettings(mac.db, { profile: { ...getSettings(mac.db).profile, year: "first-year" } });
    const file = await mac.api.get("/api/export/everything.json");
    expect(restore(web.db, file)).toEqual({ items: 2, total: 2 }); expect(web.titles()).toEqual(["Lab Program"]); expect(one(web.db, "SELECT date FROM events")!.date).toBe("2027-02-01"); expect(getSettings(web.db).profile.year).toBe("first-year");
    expect(restore(web.db, file)).toEqual({ items: 0, total: 2 }); expect(() => restore(web.db, { hello: 1 })).toThrow("isn't a Shortlist export");
  });

  test("merging gives the same answer whichever device does it", async () => {
    const a = await device(), id = await a.add("Lab Program"), base = snapshot(a.db); await a.edit(id, { notes: "A" }); const one_ = snapshot(a.db); await a.edit(id, { notes: "B", location: "Boston" }); const two = snapshot(a.db);
    expect(write(merge(base, one_, two))).toBe(write(merge(base, two, one_)));
  });
});
