import { describe, expect, test } from "vitest";
import { client, makeCtx } from "./helpers.ts";
import { all, insert, one, run } from "../server/db.ts";
import { DEFAULT_SOURCES, catchUp, discoverList, ingest, rescore, worthApplying } from "../server/discovery.ts";
import { commit, guessMapping, preview, storeImport } from "../server/importer.ts";
import { ADAPTERS, type RawItem } from "../server/sources/index.ts";
import { audienceOf, helpIn, isAbroad, signalsOf, standingOf } from "../server/signals.ts";
import { sameProgram } from "../server/normalize.ts";
import { DEFAULTS, saveSettings } from "../server/settings.ts";
import { checkEligibility } from "../server/text.ts";

const day = "2027-01-05";
const item = (o: Partial<RawItem>): RawItem => ({ externalId: o.title ?? "1", title: "Software Intern", organization: "Acme", url: `https://example.org/jobs/${encodeURIComponent(`${o.organization} ${o.title}`)}`, category: "software", type: "role", season: "Summer 2027", availability: "open", ...o });
const setup = async (profile = {}) => {
  const m = makeCtx(), api = await client(m.ctx);
  run(m.ctx.db, "DELETE FROM sources");
  saveSettings(m.ctx.db, { profile: { ...DEFAULTS.profile, year: "first-year", graduation: "2030-05", ...profile } });
  insert(m.ctx.db, "sources", { id: "s", kind: "rss", label: "s", config: "{}", created_at: "2027" });
  const load = (...items: Partial<RawItem>[]) => { ingest(m.ctx, one(m.ctx.db, "SELECT * FROM sources WHERE id='s'")!, items.map(item), false); rescore(m.ctx); };
  return { ...m, api, load };
};

describe("reading a listing", () => {
  test("class year comes from the posting's own words", () => {
    const cases: [string, string, string][] = [
      ["First-Year Insight Program", "", "under"], ["Discovery Days", "For first- and second-year undergraduates.", "under"], ["Launch Week", "Open to underclassmen.", "under"],
      ["Research Program", "Open to first-years, sophomores, and juniors.", "open"], ["Summer Program", "All undergraduates are welcome.", "open"], ["Engineer Intern", "Applicants should be graduating December 2027 or later.", "open"],
      ["Scholars", "Open to sophomores only.", "soph"], ["Fellows", "Must have sophomore standing or above.", ""], ["Intern", "In your first year on the team you will ship a lot.", ""],
      ["Intern", "Open to juniors and seniors.", ""], ["REU", "Preference for first-years.", "open"], ["Program", "Students in their first 1-2 years of university.", "under"],
    ];
    for (const [title, text, want] of cases) expect(audienceOf(title, text, day), `${title} ${text}`).toBe(want);
  });
  test("travel, housing and moving help count only when they're offered", () => {
    expect(helpIn("We provide a housing stipend and cover travel to San Francisco.")).toEqual(["travel", "housing"]);
    expect(helpIn("We cover housing and travel. You will cover distributed systems for travel startups.")).toEqual(["travel", "housing"]);
    expect(helpIn("Relocation assistance is available.")).toEqual(["relocation"]);
    expect(helpIn("We do not offer relocation assistance. Housing is not provided.")).toEqual([]);
    expect(helpIn("Interns arrange their own housing and transportation.")).toEqual([]);
    expect(helpIn("You will build travel booking software. Some travel is required.")).toEqual([]);
    expect(helpIn("", "$7,000 + housing + travel")).toEqual(["travel", "housing"]);
  });
  test("names match whole companies, not lookalikes", () => {
    expect([standingOf("Jane Street"), standingOf("Stanford CS"), standingOf("University of California-Berkeley"), standingOf("Harvey")]).toEqual([2, 2, 2, 2]);
    expect([standingOf("Harvey Norman"), standingOf("Sierra Nevada Corp"), standingOf("Citadel Military College of South Carolina"), standingOf("Columbia Sportswear"), standingOf("Acme")]).toEqual([0, 0, 0, 0, 0]);
    const s = (organization: string, text = "") => signalsOf({ title: "Intern", organization, text, location: "San Francisco, CA", compensation: "" }, day).traits;
    expect(s("Ramp")).toEqual(["startup", "sf"]);
    expect(s("Tinyco", "We are an early-stage startup.")).toEqual(["startup", "sf"]);
    expect(s("Stripe", "Millions of startups use us.")).toEqual(["sf"]);
    expect([isAbroad("London, UK"), isAbroad("San Francisco, CA; London, UK"), isAbroad("Remote")]).toEqual([true, false, false]);
  });
  test("eligibility handles split years, earlier editions, and campus-only programs", () => {
    const p = { ...DEFAULTS.profile, year: "first-year" as const, graduation: "2030-05", school: "Lakemont College" };
    expect(checkEligibility("Program. For first- and second-year students.", [], p).state).toBe("eligible");
    expect(checkEligibility("Program. The 2026 edition took students graduating December 2027 to June 2029.", [], p).state).toBe("uncertain");
    expect(checkEligibility("Program. Open to undergraduates not graduating before Dec 1, 2027.", [], p).state).toBe("eligible");
    expect(checkEligibility("Grant. Current first-years at Hartwell only.", [], p, "Hartwell College")).toMatchObject({ state: "ineligible", notes: ["Open to first-years", "Limited to Hartwell students"] });
    expect(checkEligibility("Insight Days. First-year students residing in Europe.", [], p).checks).toContain("For students in Europe");
  });
  test("two names for one program are recognized, and other cities and roles aren't merged", () => {
    const o = (organization: string, title: string) => ({ organization, title });
    expect(sameProgram(o("Kestrel", "First-Year Trading Program (FYTP)"), o("Kestrel", "FYTP, First-Year Trading, New York (2027)"))).toBe(true);
    expect(sameProgram(o("Kestrel", "Discover Kestrel (US)"), o("Kestrel / Kestrel Securities", "Discover, U.S. (2027)"))).toBe(true);
    expect(sameProgram(o("Kestrel", "Discover Kestrel (US)"), o("Kestrel Securities", "Discover, Hong Kong (2027)"))).toBe(false);
    expect(sameProgram(o("Kestrel", "Software Engineering Intern"), o("Kestrel", "Software Engineering Intern, Mobile"))).toBe(false);
    expect(sameProgram(o("Kestrel", "Discover"), o("Marlowe", "Discover"))).toBe(false);
  });
});

describe("what comes first", () => {
  test("well-known, startup and first-year listings lead, and side roles and far-away ones trail", async () => {
    const { ctx, load } = await setup();
    load({ title: "Software Intern", organization: "Acme" }, { title: "Software Intern", organization: "Stripe" }, { title: "Sales Operations Intern", organization: "Stripe" }, { title: "Software Intern", organization: "Faraway", location: "London, UK" },
      { title: "Software Intern", organization: "Tinyco", location: "San Francisco, CA", description: "We are a seed-stage company. We cover housing and travel." }, { title: "Insight Days", organization: "Kestrel", category: "quant", description: "For first-years and sophomores only." });
    const order = discoverList(ctx, {}).items.map((m) => `${m.organization} ${m.title}`), at = (s: string) => order.indexOf(s);
    expect(at("Stripe Software Intern")).toBeLessThan(at("Acme Software Intern"));
    expect(at("Tinyco Software Intern")).toBeLessThan(at("Acme Software Intern"));
    expect(at("Kestrel Insight Days")).toBeLessThan(at("Acme Software Intern"));
    expect(at("Faraway Software Intern")).toBeGreaterThan(at("Acme Software Intern"));
    expect(at("Stripe Sales Operations Intern")).toBeGreaterThan(at("Acme Software Intern"));
    expect(discoverList(ctx, {}).items.find((m) => m.organization === "Tinyco")!.reason).toMatch(/^Startup that helps with travel and housing\./);
  });
  test("one company can't fill the top of the page", async () => {
    const { ctx, load } = await setup();
    load(...["Web", "Mobile", "Data", "Cloud", "Search"].map((t) => ({ title: `Software Intern, ${t}`, organization: "Stripe" })), { title: "Software Intern", organization: "Coinbase" });
    expect(discoverList(ctx, {}).items.slice(0, 3).map((m) => m.organization)).toContain("Coinbase");
  });
  test("being ineligible outweighs a famous name", async () => {
    const { ctx, load } = await setup();
    load({ title: "Software Intern", organization: "Stripe", description: "Must be graduating between December 2027 and June 2028." }, { title: "Software Intern", organization: "Acme" });
    expect(discoverList(ctx, {}).items.map((m) => m.organization)).toEqual(["Acme"]);
  });
  test("Home always has room for a startup", async () => {
    const { ctx, load } = await setup();
    load(...(["software", "ai_ml", "quant", "math", "research"] as const).map((category, i) => ({ title: `First-Year Program ${i}`, organization: ["Google", "Nvidia", "Jane Street", "Princeton", "Stanford"][i], category, description: "For first-years only. Travel is covered." })), { title: "Software Intern", organization: "Tinyco", description: "We are an early-stage startup." });
    expect(worthApplying(ctx).map((m) => m.organization)).toContain("Tinyco");
  });
});

test("Discover filters by class year, startups, Bay Area and help, alone or together", async () => {
  const { ctx, api, load } = await setup();
  load({ title: "Insight Days", organization: "A", description: "For first-years and sophomores only." }, { title: "Scholars", organization: "B", description: "Open to rising juniors, meaning current sophomores." }, { title: "Program", organization: "C", description: "All undergraduates are welcome." },
    { title: "Intern", organization: "Tinyco", location: "San Francisco, CA", description: "We are an early-stage startup. Housing is provided." }, { title: "Intern", organization: "Otherco", location: "Oakland, CA" });
  const orgs = async (q: string) => (await api.get(`/api/discover?${q}`)).items.map((m: any) => m.organization).sort();
  expect(await orgs("audience=under")).toEqual(["A", "B"]);
  expect(await orgs("audience=first")).toEqual(["A", "C"]);
  expect(await orgs("area=sf")).toEqual(["Otherco", "Tinyco"]);
  expect(await orgs("area=sf,help")).toEqual(["Tinyco"]);
  expect(await orgs("category=startup")).toEqual(["Tinyco"]);
  expect(await orgs("audience=x'%20OR%201=1--&area=nope")).toHaveLength(5);
  expect((await api.get("/api/discover?audience=under")).counts).toEqual({ software: 2 });
  expect(discoverList(ctx, { audience: "under", limit: 1 }).total).toBe(2);
});

test("your own list puts strong fits first, keeps your class-year choice, and filters the same way", async () => {
  const { api } = await setup();
  const add = async (title: string, organization: string, more = {}) => { const { id } = await api.post("/api/quick-add", { text: title, organization, force: true }); await api.patch(`/api/opportunities/${id}`, { status: "interested", ...more }); return id; };
  await add("Software Intern", "Acme"); const top = await add("Insight Program", "Jane Street", { eligibility: "Open to first-years and sophomores." }); await add("Old Idea", "Acme Two", { priority: "low" });
  const titles = async (q = "") => (await api.get(`/api/opportunities?groupBy=stage${q}`)).groups.flatMap((g: any) => g.items.map((i: any) => i.title));
  expect(await titles("&sort=action")).toEqual(["Insight Program", "Software Intern", "Old Idea"]);
  expect(await titles("&audience=under")).toEqual(["Insight Program"]);
  await api.patch(`/api/opportunities/${top}`, { audience: "" });
  await api.patch(`/api/opportunities/${top}`, { notes: "still mine" });
  expect(await titles("&audience=under")).toEqual([]);
  await expect(api.patch(`/api/opportunities/${top}`, { audience: "everyone" })).rejects.toThrow(/class year/);
});

test("a missed target steps aside once there's a later one", async () => {
  const { api } = await setup(), { id } = await api.post("/api/quick-add", { text: "Monthly window program", force: true });
  await api.patch(`/api/opportunities/${id}`, { status: "interested" });
  await api.post(`/api/opportunities/${id}/events`, { type: "target", date: "2026-12-01", note: "Apply in the December window" });
  const next = async () => (await api.get("/api/opportunities")).groups.flatMap((g: any) => g.items)[0];
  expect(await next()).toMatchObject({ next: { text: "Apply in the December window" }, nextDate: { date: "2026-12-01", overdue: true } });
  await api.post(`/api/opportunities/${id}/events`, { type: "target", date: "2027-01-13", note: "Apply in the January window" });
  expect(await next()).toMatchObject({ next: { text: "Apply in the January window" }, nextDate: { date: "2027-01-13", overdue: false } });
  expect((await api.get(`/api/opportunities/${id}`)).events).toHaveLength(2);
});

test("the underclassmen list is read by section, with closed and off-topic programs left out", async () => {
  const { ctx, pages } = await setup();
  const row = (s: string, org: string, role: string, extra: string, url: string) => `| ${s} | ${org} | ${role} | ${extra} | <a href="${url}"><img alt="Apply"></a> | Dec 12, 2026 |`;
  pages.set("https://raw.githubusercontent.com/cjxsez/underclassmen-opportunities/main/README.md", ["# List", "<!-- INTERNSHIPS_TABLE_START -->", "| Status | Organization | Role | Location | Application | Date Posted |", "|---|---|---|---|---|---|",
    row("✅ **[OPEN]**", "Kestrel", "First-Year Software Program (First-years only; Travel Covered) — Deadline: January 31, 2027 (11:59 PM ET)", "New York, NY", "https://kestrel.example/apply?a=1&amp;b=2"), row("❌ **[CLOSED]**", "Gone", "Closed Program", "Remote", "https://gone.example/x"), row("✅ **[OPEN]**", "Late", "Old Program — Deadline: January 1, 2027", "Remote", "https://late.example/x"),
    "<!-- INTERNSHIPS_TABLE_END -->", "<!-- PROGRAMS_TABLE_START -->", row("🔜 **[OPENS SOON]**", "Barrow", "First Year Law Insight Scheme", "Law | London", "https://barrow.example/x"), "<!-- PROGRAMS_TABLE_END -->"].join("\n"));
  const { items } = await ADAPTERS.underclass!.fetch(ctx, {}, DEFAULTS.profile);
  expect(items.map((i) => [i.title, i.organization, i.category, i.deadline, i.deadlineConfirmed, i.url])).toEqual([["First-Year Software Program", "Kestrel", "software", "2027-01-31", false, "https://kestrel.example/apply?a=1&b=2"], ["First Year Law Insight Scheme", "Barrow", "other", undefined, false, "https://barrow.example/x"]]);
  pages.set("https://raw.githubusercontent.com/cjxsez/underclassmen-opportunities/main/README.md", "# Moved");
  await expect(ADAPTERS.underclass!.fetch(ctx, {}, DEFAULTS.profile)).rejects.toThrow(/format changed/);
});

test("an update adds new sources once and never brings back one you removed", async () => {
  const { ctx } = await setup();
  run(ctx.db, "DELETE FROM sources"); run(ctx.db, "DELETE FROM settings WHERE key='sources_version'");
  insert(ctx.db, "sources", { id: "old", kind: "greenhouse", label: "My Figma", config: '{"board":"figma"}', created_at: "2026" });
  catchUp(ctx);
  const labels = all(ctx.db, "SELECT label FROM sources").map((s) => s.label);
  expect(labels).toEqual(expect.arrayContaining(["My Figma", "Ramp", "Underclassmen Opportunities"]));
  expect(labels).not.toContain("Figma"); expect(labels).not.toContain("Simplify internship list");
  run(ctx.db, "DELETE FROM sources WHERE label='Ramp'"); catchUp(ctx);
  expect(all(ctx.db, "SELECT label FROM sources").map((s) => s.label)).not.toContain("Ramp");
  expect(new Set(DEFAULT_SOURCES.map((s) => `${s.kind}:${s.config.board ?? ""}`)).size).toBe(DEFAULT_SOURCES.length);
});

describe("importing a hand-kept tracker", () => {
  const c = (v: string, link?: string) => ({ v, ...(link ? { link } : {}), ...(/^(TRUE|FALSE)$/.test(v) ? { bool: v === "TRUE" } : {}) });
  const main = [["Opportunity", "Category", "Deadline / key date", "Status", "Priority", "Freshman-only?", "What it is", "Pay / support", "Location", "Timing & eligibility notes", "Why it fits you", "Program page", "Apply link", "Applied?"].map((v) => c(v)),
    [c("Kestrel \u2014 First-Year Trading Program (FYTP)"), c("Quant & trading"), c("2027-01-31"), c("Applied"), c("Top pick"), c("Yes"), c("Three days of trading games."), c("All travel, housing paid"), c("New York, NY"), c("APPLIED Dec 6, 2026."), c("You like games."), c("Page", "https://kestrel.example/fytp"), c("Apply", "https://kestrel.example/fytp/apply"), c("TRUE")],
    [c("Marlowe \u2014 Early Engineers"), c("Tech / SWE"), c("2027-01-20"), c("Opens soon"), c("Top pick"), c("Yes"), c("A first internship."), c("Paid"), c("Seattle, WA"), c(""), c(""), c("Careers", "https://marlowe.example/students"), c("Not posted yet"), c("FALSE")],
    [c("Marlowe \u2014 Winter Summit"), c("Tech / SWE"), c("2027-04-01"), c("Not posted yet"), c("Worth a shot"), c("No"), c(""), c("Free"), c("Remote"), c("Placeholder date."), c(""), c("Careers", "https://marlowe.example/students"), c("Not posted yet"), c("FALSE")],
    [c("Alder Finch \u2014 Inside Alder"), c("Quant & trading"), c(""), c("Not posted yet"), c("Strong"), c("No"), c(""), c(""), c(""), c("Not open yet."), c(""), c("Page", "https://alder.example/inside"), c("Not posted yet"), c("TRUE")],
    [c("Carlow Mills \u2014 REUSE (Software REU)"), c("Research (external)"), c("2027-01-28"), c("Open now"), c("Strong"), c("No"), c(""), c("$7,000 + housing"), c("Pittsburgh, PA"), c("Must graduate Nov 2027 or later."), c(""), c("Page", "https://carlow.example/reuse"), c("Not posted yet"), c("FALSE")],
    [c("Autumn Open Source"), c("Competitions & remote"), c(""), c("Check site"), c("Worth a shot"), c("No"), c(""), c(""), c(""), c(""), c(""), c(""), c(""), c("FALSE")]];
  const cal = [["Date", "Action", "Opportunity"], ["2026-12-09", "Optional virtual info session", "Carlow REUSE"], ["2027-01-20", "Registration opens", "Marlowe Early Engineers"], ["2027-01-28", "Deadline (2 letters)", "CM REUSE"], ["2027-01-31", "Applied \u2713 \u2014 decisions by Feb 12", "Kestrel FYTP"], ["2027-04-01", "Expected deadline", "Marlowe Winter Summit; Barrow counselor"], ["2027-04-20", "First-round date", "Barrow counselor"]].map((r) => r.map((v) => c(v)));
  const tables = [{ name: "Opportunities", rows: main }, { name: "Deadline calendar", rows: cal }];

  test("splits names, keeps both links, and reads what each date is for", async () => {
    const { ctx } = await setup(), maps = tables.map(guessMapping), rows = preview(ctx, tables, maps, "Summer 2027 Opportunities.xlsx"), by = (t: string) => rows.find((r) => r.kind === "opportunity" && r.title.startsWith(t))!, ev = rows.filter((r) => r.kind === "event");
    expect(maps[0]!.columns).toEqual(["title", "category", "deadline", "status", "priority", "audience", "summary", "pay", "location", "eligibility", "notes", "link", "applyLink", "applied"]);
    expect(maps[1]).toMatchObject({ kind: "calendar", columns: ["date", "eventType", "title"] });
    expect(by("First-Year Trading")).toMatchObject({ organization: "Kestrel", category: "quant", season: "Summer 2027", status: "applied", appliedOn: "2026-12-06", priority: "starred", fields: { audience: "under", url: "https://kestrel.example/fytp", applyUrl: "https://kestrel.example/fytp/apply" } });
    expect(by("Early Engineers")).toMatchObject({ status: "interested", availability: "upcoming", dates: [] }); // the calendar says that date is an opening
    expect(by("Winter Summit")).toMatchObject({ status: "watching", priority: "low", dates: [{ type: "deadline", date: "2027-04-01", confirmed: false }], fields: { tags: ["Worth a shot"] } });
    expect(by("Inside Alder")).toMatchObject({ action: "review", status: "applied" });
    expect(by("Inside Alder").flags.join()).toMatch(/Marked applied, but the status says “Not posted yet”/);
    expect(by("REUSE")).toMatchObject({ category: "reu", availability: "open" });
    expect(by("Autumn")).toMatchObject({ organization: "", flags: [], season: "" });
    expect(ev.map((r) => [r.title, r.match?.title.slice(0, 12) ?? null, r.dates[0]!.type, r.dates[0]!.date, r.dates[0]!.confirmed])).toEqual([
      ["Marlowe Early Engineers", "Early Engine", "opening", "2027-01-20", true], ["CM REUSE", "REUSE (Softw", "deadline", "2027-01-28", true], ["Kestrel FYTP", "First-Year T", "decision", "2027-02-12", false],
      ["Marlowe Winter Summit", "Winter Summi", "deadline", "2027-04-01", false], ["Barrow counselor", null, "deadline", "2027-04-01", false], ["Barrow counselor", null, "deadline", "2027-04-20", true]]);
  });
  test("importing twice changes nothing, and two dates for one new program share it", async () => {
    const { ctx, api, load } = await setup(), maps = tables.map(guessMapping), rows = preview(ctx, tables, maps, "Summer 2027"), choices = Object.fromEntries(rows.filter((r) => r.action === "review").map((r) => [r.key, { action: "create" as const }]));
    load({ title: "FYTP, First-Year Trading, New York (2027)", organization: "Kestrel", category: "quant" });
    const imp = storeImport(ctx, "Summer 2027.xlsx", tables);
    expect(await api.post(`/api/import/${imp.id}/commit`, { mappings: maps, choices })).toMatchObject({ created: 7, unresolved: 0 });
    const count = () => ["opportunities", "events"].map((t) => one(ctx.db, `SELECT COUNT(*) n FROM ${t}`)!.n), before = count();
    expect(one(ctx.db, "SELECT COUNT(*) n FROM events e JOIN opportunities o ON o.id=e.opportunity_id WHERE o.title='Barrow counselor'")!.n).toBe(2);
    expect(commit(ctx, storeImport(ctx, "Summer 2027.xlsx", tables).id, maps, {})).toMatchObject({ created: 0, updated: 0, dates: 0 });
    expect(count()).toEqual(before);
    // What you've already applied to isn't suggested again under another name.
    expect(worthApplying(ctx).map((m) => m.title)).not.toContain("FYTP, First-Year Trading, New York (2027)");
    load({ title: "Software Intern", organization: "Plainco" });
    expect(discoverList(ctx, {}).items.map((m) => m.organization)).toEqual(["Plainco", "Kestrel"]);
    expect(discoverList(ctx, {}).items[1]!.similarTo?.title).toBe("First-Year Trading Program (FYTP)");
    expect((await api.get("/api/opportunities?audience=under")).total).toBe(2);
  });
});
