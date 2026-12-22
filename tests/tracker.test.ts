import { describe, expect, test } from "vitest";
import { client, makeCtx } from "./helpers.ts";
import { runJobs } from "../server/scheduler.ts";
import { worthApplying } from "../server/discovery.ts";
import { listNotifications, runReminders } from "../server/notify.ts";

const setup = async () => { const m = makeCtx(); return { ...m, api: await client(m.ctx) }; };
const group = (list: any, key: string) => list.groups.find((g: any) => g.key === key);

describe("capture", () => {
  test("a link is saved at once and survives a site that can't be read", async () => {
    const { ctx, api } = await setup();
    const r = await api.post("/api/quick-add", { text: "https://unreachable.example.edu/programs/summer-math" });
    expect((await api.get(`/api/opportunities/${r.id}`)).extraction).toBe("pending");
    await runJobs(ctx);
    const d = await api.get(`/api/opportunities/${r.id}`);
    expect(d.extraction).toBe("failed");
    expect(d.extractionError).toMatch(/couldn't be reached/);
    expect(d.url).toContain("unreachable.example.edu");
    expect((await api.get("/api/opportunities?q=unreachable")).total).toBe(1);
  });
  test("a past application can be logged with or without a date", async () => {
    const { api } = await setup();
    const a = await api.post("/api/quick-add", { text: "SWE Intern at Acme", status: "applied", appliedOn: "2026-11-02" });
    const b = await api.post("/api/quick-add", { text: "Data Intern at Globex", status: "applied" });
    expect(await api.get(`/api/opportunities/${a.id}`)).toMatchObject({ title: "SWE Intern", organization: "Acme", status: "applied", appliedOn: "2026-11-02", appliedUnknown: false });
    expect(await api.get(`/api/opportunities/${b.id}`)).toMatchObject({ status: "applied", appliedOn: null, appliedUnknown: true });
    expect(group(await api.get("/api/opportunities"), "waiting").total).toBe(2);
  });
  test("extraction fills blanks, keeps edits, and marks facts for review", async () => {
    const { ctx, api, pages } = await setup();
    const url = "https://summer.example.edu/program";
    pages.set(url, `<html><head><title>Summer Research | Example</title><meta property="og:site_name" content="Example University"></head><body><h1>Summer Research Program 2027</h1><p>${"We welcome curious students. ".repeat(10)}</p><p>Open to first-years and sophomores.</p><p>The application deadline is February 12, 2027. Two letters of recommendation are required.</p><p>Applications open on December 1.</p><a href="/apply">Apply now</a></body></html>`);
    const { id } = await api.post("/api/quick-add", { text: url });
    await api.patch(`/api/opportunities/${id}`, { organization: "My own name for it" });
    await runJobs(ctx);
    const d = await api.get(`/api/opportunities/${id}`);
    expect(d.organization).toBe("My own name for it");
    expect(d.title).toContain("Summer Research");
    expect(d.applyUrl).toBe("https://summer.example.edu/apply");
    expect(d.events).toMatchObject([{ type: "deadline", date: "2027-02-12", confirmed: false }]);
    expect(d.extractionError).toMatch(/without a year/);
    expect(d.fields.find((f: any) => f.field === "title")).toMatchObject({ confirmed: false, source: "extracted" });
  });
  test("adding the same link twice opens the first record", async () => {
    const { api } = await setup();
    const a = await api.post("/api/quick-add", { text: "https://jobs.lever.co/acme/abc-123?utm_source=x" }), b = await api.post("/api/quick-add", { text: "https://jobs.lever.co/acme/abc-123/apply" });
    expect(b).toMatchObject({ id: a.id, existing: true });
  });
});

describe("list and board", () => {
  test("search reaches past the visible rows of a collapsed group, and both views agree", async () => {
    const { api } = await setup();
    for (let i = 0; i < 60; i++) await api.post("/api/quick-add", { text: `Listing number ${i} at Org${i}` });
    await api.post("/api/quick-add", { text: "Combinatorics needle at Duluth" });
    const all = await api.get("/api/opportunities");
    expect(group(all, "saved")).toMatchObject({ total: 61 });
    expect(group(all, "saved").items).toHaveLength(5);
    const hit = await api.get("/api/opportunities?q=needle%20duluth");
    expect(group(hit, "saved").items.map((i: any) => i.title)).toEqual(["Combinatorics needle"]);
    const seen = new Set<string>();
    for (let o = 0; o < 61; o += 20) for (const i of group(await api.get(`/api/opportunities?group=saved&offset=${o}&limit=20`), "saved").items) seen.add(i.id);
    expect(seen.size).toBe(61);
  });
  test("a move updates every view and can be undone without losing history", async () => {
    const { api } = await setup();
    const { id } = await api.post("/api/quick-add", { text: "ML Intern at Acme", status: "applying" });
    expect((await api.get("/api/home")).nextUp.map((i: any) => i.id)).toContain(id);
    const m = await api.post("/api/bulk", { ids: [id], action: "status", status: "applied", appliedOn: "2027-01-10" });
    const list = await api.get("/api/opportunities");
    expect([group(list, "preparing").total, group(list, "waiting").total]).toEqual([0, 1]);
    expect((await api.get("/api/home")).nextUp).toEqual([]);
    await api.post(`/api/undo/${m.undoId}`);
    const d = await api.get(`/api/opportunities/${id}`);
    expect(d).toMatchObject({ status: "applying", appliedOn: null });
    expect(d.history.map((h: any) => h.kind)).toEqual(["undo", "status", "created"]);
  });
  test("undo leaves later edits alone", async () => {
    const { api } = await setup();
    const { id } = await api.post("/api/quick-add", { text: "Quant Intern at Acme" });
    const m = await api.post("/api/bulk", { ids: [id], action: "status", status: "interested" });
    await api.patch(`/api/opportunities/${id}`, { notes: "typed after the move" });
    await api.post(`/api/undo/${m.undoId}`);
    expect(await api.get(`/api/opportunities/${id}`)).toMatchObject({ status: "saved", notes: "typed after the move" });
  });
});

describe("dates", () => {
  test("three kinds of dates coexist, and finishing or submitting touches only what it should", async () => {
    const { ctx, api } = await setup();
    const { id } = await api.post("/api/quick-add", { text: "REU at Example College", status: "applying" }), p = `/api/opportunities/${id}`;
    await api.post(`${p}/events`, { type: "deadline", date: "2027-01-20" });
    await api.post(`${p}/tasks`, { title: "Ask for a reference", due: "2027-01-14" });
    await api.post(`${p}/tasks`, { title: "Submit the form", due: "2027-01-18", kind: "apply" });
    await api.post(`${p}/events`, { type: "recommendation", date: "2027-01-17" });
    await api.post(`${p}/events`, { type: "follow_up", date: "2027-02-01" });
    let d = await api.get(p);
    expect(d.next.text).toBe("Ask for a reference");
    expect(d.tasks.find((t: any) => t.kind === "reference").dependsOnOther).toBe(true);
    const fu = d.events.find((e: any) => e.type === "follow_up");
    await api.post(`${p}/events`, { id: fu.id, done: true });
    d = await api.get(p);
    expect(d.events.map((e: any) => [e.type, e.date, !!e.doneAt])).toEqual([["recommendation", "2027-01-17", false], ["deadline", "2027-01-20", false], ["follow_up", "2027-02-01", true]]);
    await api.post("/api/bulk", { ids: [id], action: "status", status: "applied" });
    d = await api.get(p);
    expect(d.tasks.find((t: any) => t.kind === "apply").doneAt).toBeTruthy();
    expect(d.tasks.find((t: any) => t.kind === "reference").doneAt).toBeNull();
    expect(d.nextDate.type).toBe("task");
    runReminders(ctx); runReminders(ctx);
    const n = listNotifications(ctx).items;
    expect(n.map((x) => x.title + x.body).join()).not.toMatch(/Application due/);
    expect(new Set(n.map((x) => x.id)).size).toBe(n.length);
    expect(n.filter((x) => x.title === "Ask for a reference")).toHaveLength(1);
  });
  test("an opening date is never treated as a deadline", async () => {
    const { api, ctx } = await setup();
    const { id } = await api.post("/api/quick-add", { text: "Math program at Example", status: "watching" });
    await api.post(`/api/opportunities/${id}/events`, { type: "opening", date: "2027-02-01" });
    expect((await api.get(`/api/opportunities/${id}`)).nextDate.type).toBe("opening");
    expect(worthApplying(ctx).map((m) => m.id)).not.toContain(id);
  });
});

describe("access", () => {
  test("nothing is readable without a session, and other sites can't write", async () => {
    const { api, ctx } = await setup();
    const anon = await ctxApp(ctx);
    expect((await anon("GET", "/api/opportunities")).status).toBe(401);
    expect((await anon("GET", "/api/export/everything.json")).status).toBe(401);
    expect((await api.call("POST", "/api/quick-add", { text: "x" }, { origin: "https://evil.example" })).status).toBe(403);
    expect((await api.call("GET", "/api/home", undefined, { host: "evil.example" })).status).toBe(200); // request URL is local
    expect((await api.call("POST", "/api/setup", { password: "another password" })).status).toBe(409);
    expect((await anon("POST", "/api/cron", {})).status).toBe(401);
    expect((await anon("POST", "/api/cron", {}, { authorization: "Bearer cron-test" })).status).toBe(200);
  });
  test("repeated wrong passwords are slowed down", async () => {
    const { ctx } = await setup(), anon = await ctxApp(ctx);
    for (let i = 0; i < 5; i++) expect((await anon("POST", "/api/login", { password: "nope" })).status).toBe(401);
    expect((await anon("POST", "/api/login", { password: "correct horse battery" })).status).toBe(429);
  });
  test("deleting forever needs deleting first", async () => {
    const { api } = await setup(), { id } = await api.post("/api/quick-add", { text: "Temp" });
    expect((await api.call("DELETE", `/api/opportunities/${id}`)).status).toBe(400);
    await api.post("/api/bulk", { ids: [id], action: "archive" });
    await api.del(`/api/opportunities/${id}`);
    expect((await api.call("GET", `/api/opportunities/${id}`)).status).toBe(404);
  });
});
async function ctxApp(ctx: any) {
  const { createApi } = await import("../server/api.ts"), app = createApi(ctx);
  return (method: string, path: string, body?: unknown, headers = {}) => app.request(`http://localhost:4173${path}`, { method, headers: { origin: "http://localhost:4173", "content-type": "application/json", ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
}
