import { describe, expect, test } from "vitest";
import { client, makeCtx } from "./helpers.ts";
import { all, insert, one } from "../server/db.ts";
import { checkWatched, discoverList, ingest, runDiscovery, worthApplying } from "../server/discovery.ts";
import type { RawItem } from "../server/sources/index.ts";
import { ADAPTERS } from "../server/sources/index.ts";
import { parseRobots, robotsAllows } from "../server/sources/robots.ts";
import { saveSettings } from "../server/settings.ts";
import { checkEligibility, findDates, parseDate } from "../server/text.ts";
import { DEFAULTS } from "../server/settings.ts";
import { isPublicIp, checkUrl } from "../server/safe-fetch.ts";

const item = (o: Partial<RawItem> = {}): RawItem => ({ externalId: "1", title: "Machine Learning Intern", organization: "Acme", url: "https://jobs.lever.co/acme/aaa-1", category: "ai_ml", type: "role", season: "Summer 2027", availability: "rolling", description: "Open to first-years and sophomores.", ...o });
const src = (ctx: any, id: string) => { insert(ctx.db, "sources", { id, kind: "rss", label: id, config: `{"url":"https://${id}.example.org/"}`, created_at: "2027" }); return one(ctx.db, "SELECT * FROM sources WHERE id=?", id)!; };
const setup = async () => { const m = makeCtx(), api = await client(m.ctx); saveSettings(m.ctx.db, { profile: { ...DEFAULTS.profile, year: "first-year", interests: ["machine learning"] } }); return { ...m, api, a: src(m.ctx, "a"), b: src(m.ctx, "b") }; };

describe("merging", () => {
  test("one listing from two sources becomes one suggestion, and a new cycle stays separate", async () => {
    const { ctx, a, b } = await setup();
    expect(ingest(ctx, a, [item()], true)).toBe(1);
    expect(ingest(ctx, b, [item({ externalId: "z", url: "https://jobs.lever.co/acme/aaa-1/apply?utm_source=b" }), item({ externalId: "y", title: "Machine Learning Internship (Summer 2027)", url: "https://acme.example.com/careers/ml" })], true)).toBe(0);
    expect(discoverList(ctx, {}).total).toBe(1);
    expect(ingest(ctx, b, [item({ externalId: "n", season: "Summer 2028" })], false)).toBe(1);
    expect(discoverList(ctx, {}).total).toBe(2);
  });
  test("dismissed stays dismissed for its cycle, snoozed returns, and applied never shows", async () => {
    const { ctx, api, a, clock } = await setup();
    ingest(ctx, a, [item(), item({ externalId: "2", title: "Quant Research Intern", organization: "Beta", url: "https://jobs.lever.co/beta/b", category: "quant" }), item({ externalId: "3", title: "Software Intern", organization: "Gamma", url: "https://jobs.lever.co/gamma/c", category: "software" })], true);
    const id = (org: string) => one(ctx.db, "SELECT id FROM discoveries WHERE organization=?", org)!.id;
    await api.post(`/api/discover/${id("Acme")}`, { action: "dismiss" });
    await api.post(`/api/discover/${id("Beta")}`, { action: "snooze", until: "2027-01-15" });
    await api.post("/api/quick-add", { text: "Software Intern Summer 2027 at Gamma", url: "https://jobs.lever.co/gamma/c", status: "applied" });
    await runDiscovery(ctx).catch(() => {});
    ingest(ctx, a, [item(), item({ externalId: "4", title: "Software Intern", organization: "Gamma", url: "https://jobs.lever.co/gamma/c?x=1", category: "software" })], false);
    expect(worthApplying(ctx).map((m) => m.organization)).not.toContain("Acme");
    expect(discoverList(ctx, {}).items.map((m) => m.organization)).not.toContain("Beta");
    clock.now = new Date("2027-01-16T15:00:00Z");
    ctx.db.exec("DELETE FROM sources");
    await runDiscovery(ctx);
    expect(discoverList(ctx, {}).items.map((m) => m.organization)).toContain("Beta");
  });
  test("saving after adding by hand reuses the record", async () => {
    const { ctx, api, a } = await setup();
    ingest(ctx, a, [item()], true);
    const d = one(ctx.db, "SELECT id FROM discoveries")!, q = await api.post("/api/quick-add", { text: "https://jobs.lever.co/acme/aaa-1" });
    const r = await api.post(`/api/discover/${d.id}`, { action: "shortlist" });
    expect(r.opportunityId).toBe(q.id);
    expect(all(ctx.db, "SELECT id FROM opportunities")).toHaveLength(1);
    await api.post(`/api/undo/${r.undoId}`);
    expect(one(ctx.db, "SELECT state FROM discoveries")!.state).toBe("new");
    expect(one(ctx.db, "SELECT status FROM opportunities")!.status).toBe("saved");
  });
});

test("a failing source leaves the others and the tracker working", async () => {
  const { ctx, api, pages } = await setup();
  pages.set("https://a.example.org/", `<rss><channel><item><title>Summer 2027 machine learning research internship</title><link>https://a.example.org/ml</link><description>Open to all undergraduates.</description></item></channel></rss>`);
  const r = await runDiscovery(ctx);
  expect(r).toMatchObject({ added: 1, failed: ["b"] });
  const s = (await api.get("/api/settings")).sources;
  expect(s.find((x: any) => x.label === "b")).toMatchObject({ lastSuccessAt: null, lastError: "The site couldn't be reached." });
  expect((await api.post("/api/quick-add", { text: "Still works" })).id).toBeTruthy();
  expect((await runDiscovery(ctx)).added).toBe(0);
});

describe("sources that can't be read", () => {
  const start = async () => {
    const m = await setup(), url = (id: string) => `https://${id}.example.org/`, rest = ["c", "d", "e"].map((id) => src(m.ctx, id)), ids = ["a", "b", ...rest.map((s) => s.id)];
    const works = (...on: string[]) => { for (const id of ids) if (on.includes(id)) m.pages.set(url(id), `<rss><channel><item><title>Summer 2027 machine learning internship ${id}</title><link>${url(id)}ml</link><description>Open to all undergraduates.</description></item></channel></rss>`); else m.pages.delete(url(id)); };
    const told = async () => (await m.api.get("/api/notifications")).items.filter((n: any) => n.kind === "sync").map((n: any) => [n.title, n.body]);
    const check = (at: string, only?: string) => { m.clock.now = new Date(at); return runDiscovery(m.ctx, only); };
    return { ...m, ids, works, told, check };
  };
  test("several on one morning are one notice, not one each", async () => {
    const { works, told, check } = await start(); works("a");
    const r = await check("2027-01-12T12:00:00Z");
    expect(await told()).toEqual([["4 sources couldn't be checked", "b, c, d and 1 more. Your saved items aren't affected. They will be tried again tomorrow."]]);
    expect(r.text).toMatch(/Couldn't check b, c, d and 1 more$/);
  });
  test("being offline is one notice, and it goes away once a later try works", async () => {
    const { api, ids, works, told, check } = await start(); works();
    await check("2027-01-12T12:00:00Z");
    expect(await told()).toEqual([["New listings couldn't be checked", "Nothing could be reached, so the internet may have been out. Your saved items aren't affected. It will be tried again."]]);
    await check("2027-01-12T12:20:00Z"); expect(await told()).toHaveLength(1);
    works(...ids); await check("2027-01-12T13:10:00Z"); expect(await told()).toEqual([]);
    // What it found is still there to read, however many times the sources are checked.
    const others = async () => (await api.get("/api/notifications")).items.map((n: any) => n.kind); expect(await others()).toEqual(["matches"]); await check("2027-01-12T18:00:00Z"); expect(await others()).toEqual(["matches"]);
  });
  test("a source that keeps failing doesn't pile up, and working again clears it", async () => {
    const { works, told, check } = await start(), one = [["b couldn't be checked", "Your saved items aren't affected. It will be tried again tomorrow."]];
    works("a", "c", "d", "e"); await check("2027-01-12T12:00:00Z"); expect(await told()).toEqual(one);
    await check("2027-01-13T12:00:00Z"); expect(await told()).toEqual(one);
    works("a", "b", "c", "d", "e"); await check("2027-01-14T12:00:00Z"); expect(await told()).toEqual([]);
  });
  test("checking one source again says nothing about the others", async () => {
    const { works, told, check } = await start(); works("a", "d", "e"); await check("2027-01-12T12:00:00Z"); expect((await told()).map((n: any) => n[0]).sort()).toEqual(["b couldn't be checked", "c couldn't be checked"]);
    works("a", "b", "d", "e"); await check("2027-01-12T12:05:00Z", "b"); expect((await told()).map((n: any) => n[0])).toEqual(["c couldn't be checked"]);
  });
  test("one you dismissed doesn't come back the same day", async () => {
    const { api, works, told, check } = await start(); works("a"); await check("2027-01-12T12:00:00Z");
    const [n] = (await api.get("/api/notifications")).items.filter((n: any) => n.kind === "sync"); await api.post("/api/notifications", { ids: [n.id], action: "dismiss" }); expect(await told()).toEqual([]);
    await check("2027-01-12T18:00:00Z"); expect(await told()).toEqual([]);
  });
});

test("recommendations leave out mismatches and label unknowns", async () => {
  const { ctx, a } = await setup();
  ingest(ctx, a, [
    item(), item({ externalId: "2", organization: "PhdCo", url: "https://jobs.lever.co/p/1", degrees: ["PhD"], description: "" }), item({ externalId: "3", organization: "Late", url: "https://jobs.lever.co/l/1", deadline: "2027-01-02" }),
    item({ externalId: "4", organization: "Vague", url: "https://jobs.lever.co/v/1", description: "", availability: "open", category: "software", title: "Software Intern" }),
  ], true);
  const w = worthApplying(ctx);
  expect(w.map((m) => [m.organization, m.state])).toEqual([["Acme", "confirmed"], ["Vague", "check_first"]]);
  expect(w[0]!.reason).toMatch(/first- and second-years.*machine learning/i);
  expect(w[1]!.checks.join()).toMatch(/couldn't be read/);
});

test("watched pages report real changes once", async () => {
  const { ctx, api, pages } = await setup(), url = "https://lab.example.edu/apply";
  pages.set(url, "<p>Applications are currently closed.</p>");
  const { id } = await api.post("/api/quick-add", { text: url, status: "watching" });
  await checkWatched(ctx); await checkWatched(ctx);
  expect((await api.get("/api/notifications")).items).toHaveLength(0);
  pages.set(url, "<p>Applications are now open.</p>");
  await checkWatched(ctx); await checkWatched(ctx);
  const n = (await api.get("/api/notifications")).items;
  expect(n).toHaveLength(1);
  expect(n[0].title).toMatch(/may be open now/);
  expect((await api.get(`/api/opportunities/${id}`)).status).toBe("watching");
});

test("MathPrograms and Greenhouse adapters read their formats", async () => {
  const { ctx, pages } = await setup();
  pages.set("https://www.mathprograms.org/db/programs", `<div><h3 class="x1"><a>Example College</a></h3><ol class="sp5 ldt"><li>[<a href="/db/programs/9" id="k9">REU27</a>] <span id="j9">Combinatorics REU</span> <span>(deadline 2027/02/15 11:59PM)</span></li><li>[<a href="/db/programs/8">OLD26</a>] <span id="j8">Past REU</span> (deadline 2026/02/15)</li></ol></div>`);
  expect((await ADAPTERS.mathprograms!.fetch(ctx, {}, DEFAULTS.profile)).items).toMatchObject([{ title: "Combinatorics REU", organization: "Example College", deadline: "2027-02-15", season: "Summer 2027", category: "reu" }]);
  pages.set("https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true", JSON.stringify({ jobs: [{ id: 5, title: "Software Intern, Summer 2027", company_name: "Acme", absolute_url: "https://acme.example/jobs?gh_jid=5", location: { name: "NYC" } }, { id: 6, title: "Internal Tools Lead", absolute_url: "x", location: {} }] }));
  expect((await ADAPTERS.greenhouse!.fetch(ctx, { board: "acme" }, DEFAULTS.profile)).items).toMatchObject([{ externalId: "5", season: "Summer 2027", url: "https://boards.greenhouse.io/acme/jobs/5" }]);
});

describe("reading text", () => {
  test("dates are never guessed", () => {
    expect(parseDate("Jan 15, 2027")).toMatchObject({ date: "2027-01-15", ambiguous: null });
    expect(parseDate("15 March 2027")).toMatchObject({ date: "2027-03-15" });
    expect(parseDate("January 15")).toMatchObject({ date: null, ambiguous: "No year given" });
    expect(parseDate("3/4/2027")).toMatchObject({ date: "2027-03-04", ambiguous: "Read as month/day" });
    expect(parseDate("February 2027")).toMatchObject({ date: "2027-02-01", precision: "month" });
    expect(parseDate("2027-02")).toMatchObject({ date: "2027-02-01", precision: "month" }); expect(parseDate("2026-27")).toBeNull(); expect(parseDate("Requisition 2027-02 in Boston")).toBeNull();
    expect(parseDate("Feb 30, 2027")).toBeNull();
    expect(findDates("Applications open on December 1, 2026. The deadline is February 1, 2027.").dates.map((d) => [d.type, d.date])).toEqual([["deadline", "2027-02-01"], ["opening", "2026-12-01"]]);
  });
  test("eligibility follows the stated rules", () => {
    const p = { ...DEFAULTS.profile, year: "first-year" as const, graduation: "2030-05" };
    expect(checkEligibility("Open to first-years and sophomores.", [], p).state).toBe("eligible");
    expect(checkEligibility("Applicants must be rising seniors.", [], p).state).toBe("ineligible");
    expect(checkEligibility("Must be graduating between December 2027 and June 2028.", [], p)).toMatchObject({ state: "ineligible" });
    expect(checkEligibility("Expected graduation in Spring 2030.", [], p).state).toBe("eligible");
    expect(checkEligibility("We build tools for senior engineers.", [], p).state).toBe("uncertain");
    expect(checkEligibility("Open to first-years. Limited to US citizens or permanent residents.", [], p).state).toBe("uncertain");
    expect(checkEligibility("Open to first-years. Limited to US citizens or permanent residents.", [], { ...p, workAuth: "us_citizen" }).state).toBe("eligible");
    expect(checkEligibility("", ["PhD"], p).state).toBe("ineligible");
  });
});

test("only public addresses can be fetched, and robots rules are followed", () => {
  for (const ip of ["127.0.0.1", "10.0.0.1", "169.254.169.254", "192.168.1.1", "::1", "::ffff:127.0.0.1", "fd00::1", "100.64.0.1", "0.0.0.0"]) expect(isPublicIp(ip), ip).toBe(false);
  expect(isPublicIp("93.184.216.34")).toBe(true);
  for (const u of ["file:///etc/passwd", "http://localhost/", "http://127.1/", "http://2130706433/", "http://[::1]/", "https://a:b@example.com/", "http://example.com:8080/", "http://printer.local/"]) expect(() => checkUrl(u), u).toThrow();
  const r = parseRobots("User-agent: *\nDisallow: /search\nAllow: /search/about$\nUser-agent: other\nDisallow: /");
  expect([robotsAllows(r, "/search?q=1"), robotsAllows(r, "/search/about"), robotsAllows(r, "/jobs")]).toEqual([false, true, true]);
});

test("graduate-only and new-graduate titles are screened out for a first-year", async () => {
  const { checkEligibility } = await import("../server/text.ts"), p = { ...DEFAULTS.profile, year: "first-year" as const };
  expect(checkEligibility("Research Scientist Intern - PhD. Work on vision.", [], p).state).toBe("ineligible");
  expect(checkEligibility("Software Engineer - New Grad (2027 Start). Python.", [], p).state).toBe("ineligible");
  expect(checkEligibility("Undergraduate Research Intern. Work with graduate students.", [], p).state).toBe("uncertain");
  expect(checkEligibility("Junior Web Developer Intern - Student Worker. JavaScript.", [], p)).toMatchObject({ state: "uncertain", checks: ["Class-year requirements aren't stated"] });
  expect(checkEligibility("Software Engineer - New Grad. Python.", [], DEFAULTS.profile).checks).toContain("Full-time role for new graduates");
});

test("scheduled work waits for setup, so the first day's check isn't spent on an empty tracker", async () => {
  const { tick } = await import("../server/scheduler.ts"), { ctx } = makeCtx("2027-01-11T15:00:00Z");
  await tick(ctx);
  expect(all(ctx.db, "SELECT * FROM runs")).toEqual([]);
  let woke = 0; ctx.kick = () => { woke++; };
  await client(ctx); // makes the account
  expect(woke).toBe(1);
  await tick(ctx);
  expect(all(ctx.db, "SELECT kind FROM runs").map((r) => r.kind).sort()).toEqual(["discovery", "reminders"]);
});
