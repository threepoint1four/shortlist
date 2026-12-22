import { describe, expect, test } from "vitest";
import { client, makeCtx } from "./helpers.ts";
import { all, insert, one } from "../server/db.ts";
import { discoverList, ingest, rescore, worthApplying } from "../server/discovery.ts";
import { payIn } from "../server/extract.ts";
import { commit, guessMapping, parseCsv, storeImport } from "../server/importer.ts";
import { outOfReach } from "../server/signals.ts";
import { DEFAULTS, saveSettings } from "../server/settings.ts";
import type { RawItem } from "../server/sources/index.ts";
import { checkEligibility } from "../server/text.ts";

const today = "2027-01-11", profile = { ...DEFAULTS.profile, year: "first-year" as const, graduation: "2030-05", interests: ["machine learning"] };
const item = (o: Partial<RawItem>): RawItem => ({ externalId: `${o.organization} ${o.title}`, title: "Software Engineer Intern", organization: "Acme", url: `https://example.org/jobs/${encodeURIComponent(`${o.organization} ${o.title}`)}`, category: "software", type: "role", season: "Summer 2027", availability: "open", ...o });
const setup = async () => {
  const m = makeCtx(), api = await client(m.ctx), { db } = m.ctx;
  saveSettings(db, { profile });
  insert(db, "sources", { id: "s", kind: "rss", label: "s", config: "{}", created_at: "2027" });
  const load = (...items: Partial<RawItem>[]) => { ingest(m.ctx, one(db, "SELECT * FROM sources WHERE id='s'")!, items.map(item), false); rescore(m.ctx); };
  const add = async (text: string, more: object = {}) => { const { id } = await api.post("/api/quick-add", { text }); await api.patch(`/api/opportunities/${id}`, { url: "https://example.org/x", ...more }); return id as string; };
  const found = (title: string) => one(db, "SELECT * FROM discoveries WHERE title=?", title)!, lanes = async () => Object.fromEntries((await api.get("/api/opportunities?groupBy=lane&per=50")).groups.map((g: any) => [g.key, g.items.map((i: any) => i.title)]));
  return { ...m, db, api, load, add, found, lanes, bulk: (action: string, ids: string[], more: object = {}) => api.post("/api/bulk", { ids, action, ...more }) };
};

describe("marking things applied", () => {
  test("from the list, with today's date, and Undo puts it back", async () => {
    const { api, add, bulk, lanes } = await setup(), id = await add("Data Intern at Northwind", { availability: "open" });
    expect((await lanes()).apply).toEqual(["Data Intern"]);
    const { undoId } = await bulk("status", [id], { status: "applied", appliedOn: today });
    expect(await api.get(`/api/opportunities/${id}`)).toMatchObject({ status: "applied", appliedOn: today, lane: "waiting" });
    await api.post(`/api/undo/${undoId}`);
    expect(await api.get(`/api/opportunities/${id}`)).toMatchObject({ status: "saved", appliedOn: null, lane: "apply" });
  });
  test("straight from Discover, which logs it once and takes it out", async () => {
    const { ctx, api, load, found } = await setup(); load({ title: "ML Intern", organization: "Ramp" });
    const r = await api.post(`/api/discover/${found("ML Intern").id}`, { action: "applied" });
    expect(await api.get(`/api/opportunities/${r.opportunityId}`)).toMatchObject({ title: "ML Intern", organization: "Ramp", status: "applied", appliedOn: today });
    expect(discoverList(ctx, {}).total).toBe(0); load({ title: "ML Intern", organization: "Ramp" }); expect(discoverList(ctx, {}).total).toBe(0);
    await api.post(`/api/undo/${r.undoId}`);
    expect(discoverList(ctx, {}).total).toBe(1); expect((await api.get("/api/opportunities")).total).toBe(0);
  });
  test("something already on your list is updated, not copied", async () => {
    const { api, load, add, found } = await setup(); load({ title: "ML Intern", organization: "Ramp" }); const id = await add("ML Intern at Ramp", { season: "Summer 2027" });
    const r = await api.post(`/api/discover/${found("ML Intern").id}`, { action: "applied" });
    expect(r.opportunityId).toBe(id); expect((await api.get("/api/opportunities")).total).toBe(1); expect((await api.get(`/api/opportunities/${id}`)).status).toBe("applied");
  });
});

describe("deleting", () => {
  test("takes it off every page, keeps it on Deleted, and can be undone or restored", async () => {
    const { api, add, bulk } = await setup(), id = await add("Data Intern at Northwind", { availability: "open", priority: "starred" });
    const { undoId } = await bulk("archive", [id]);
    expect((await api.get("/api/opportunities")).total).toBe(0); expect((await api.get("/api/home")).worth).toEqual([]); expect((await api.get("/api/queue")).items).toEqual([]);
    expect((await api.get("/api/opportunities?archived=1")).total).toBe(1);
    await api.post(`/api/undo/${undoId}`); expect((await api.get("/api/opportunities")).total).toBe(1);
    await bulk("archive", [id]); await bulk("restore", [id]); expect((await api.get("/api/opportunities")).total).toBe(1);
    expect((await api.get(`/api/opportunities/${id}`)).history.map((h: any) => h.text)).toEqual(expect.arrayContaining(["Deleted", "Restored"]));
  });
  test("forever only works on things already deleted", async () => {
    const { api, add, bulk } = await setup(), keep = await add("Keep Me"), drop = await add("Drop Me");
    expect((await api.call("POST", "/api/bulk", { ids: [keep], action: "purge" })).status).toBe(400);
    await bulk("archive", [drop]); expect(await bulk("purge", [keep, drop])).toMatchObject({ deleted: 1 });
    expect((await api.get("/api/opportunities")).total).toBe(1); expect((await api.get("/api/opportunities?archived=1")).total).toBe(0);
  });
  test("a deleted item doesn't come back through Discover", async () => {
    const { ctx, load, add, bulk } = await setup(), id = await add("ML Intern at Ramp", { season: "Summer 2027", url: "https://example.org/other" }); await bulk("archive", [id]);
    load({ title: "ML Intern", organization: "Ramp" }, { title: "ML Intern, Payments", organization: "Ramp" });
    expect(discoverList(ctx, {}).items.map((m) => m.title)).not.toContain("ML Intern"); expect(worthApplying(ctx, 9).map((m) => m.title)).not.toContain("ML Intern");
  });
  test("a deleted item doesn't come back when the spreadsheet is imported again", async () => {
    const { ctx, api, bulk } = await setup(), t = parseCsv("Name,Company,Season,Link\nLab Program,Lakemont,Summer 2027,https://example.org/lab\nData Intern,Northwind,Summer 2027,https://example.org/data\n"), load = () => { const i = storeImport(ctx, "tracker.csv", [{ name: "tracker", rows: t }]); return commit(ctx, i.id, [{ name: "tracker", rows: t }].map(guessMapping), {}); };
    expect(load()).toMatchObject({ created: 2 }); const { groups } = await api.get("/api/opportunities?per=50"), id = groups.flatMap((g: any) => g.items).find((i: any) => i.title === "Lab Program").id;
    await bulk("archive", [id]); expect(load()).toMatchObject({ created: 0 });
    expect((await api.get("/api/opportunities")).total).toBe(1); expect((await api.get(`/api/opportunities/${id}`)).archivedAt).toBeTruthy();
  });
  test("hiding a company hides what it posts later, and bringing one back brings the company back", async () => {
    const { ctx, api, load, found } = await setup(); load({ title: "A Intern", organization: "Globex" }, { title: "B Intern", organization: "Globex" }, { title: "C Intern", organization: "Initech" });
    await api.post(`/api/discover/${found("A Intern").id}`, { action: "hide_org" }); load({ title: "D Intern", organization: "Globex" });
    expect(discoverList(ctx, {}).items.map((m) => m.title)).toEqual(["C Intern"]);
    await api.post(`/api/discover/${found("B Intern").id}`, { action: "restore" }); load({ title: "E Intern", organization: "Globex" });
    expect(discoverList(ctx, {}).items.map((m) => m.title).sort()).toEqual(expect.arrayContaining(["A Intern", "B Intern", "C Intern", "E Intern"]));
  });
});

describe("leaving out what isn't realistic", () => {
  const reach = (title: string, more: object = {}) => outOfReach({ title, location: "New York, NY", season: "Summer 2027", category: "software", type: "role", audience: "", ...more }, profile);
  test("roles for other levels, fields, seasons and countries", () => {
    for (const t of ["Research Scientist Intern, Speech", "Machine Learning PhD Intern", "MBA Intern", "AI/ML Resident", "Software Engineer, New Grad"]) expect(reach(t), t).toMatch(/PhD or master/);
    for (const t of ["Mechanical Engineering Intern", "Battery Intern", "Product Design Intern", "Analog IC Intern"]) expect(reach(t), t).toBe("Outside your field");
    for (const t of ["Software Engineer Intern - Winter 2027", "Software Co-op", "Year at Acme"]) expect(reach(t, { season: "" }), t).toBe("Not a summer role");
    expect(reach("Software Intern", { location: "London, UK" })).toBe("Outside the US");
  });
  test("keeps roles that only sound like those", () => {
    for (const t of ["Software Engineer Intern, BS/MS/PhD", "Software Engineer Intern - Summer or Winter", "Master Data Management Intern", "Residential Software Intern", "Hardware Machine Learning Intern", "Software Quality Tools Intern, Software Engineer"]) expect(reach(t), t).toBe("");
    expect(reach("Fall Insight Day", { audience: "under", season: "Fall 2027" })).toBe("");
    expect(outOfReach({ title: "Robotics Hardware Intern", location: "", season: "", category: "software", audience: "" }, { ...profile, interests: ["hardware"] })).toBe("");
  });
  test("a program for high schoolers isn't a match, whatever year it asks for", () => {
    expect(checkEligibility("Software Engineer Intern. This role is intended for current high school students graduating in 2027 or later.", [], profile)).toMatchObject({ state: "ineligible", notes: ["For high school students"] });
    expect(checkEligibility("REU in Biology. Open to first-years. Participants also mentor local high school students.", [], profile).state).toBe("eligible");
    expect(checkEligibility("Summer Program. Open to high school seniors and college undergraduates. Open to first-years.", [], profile).state).toBe("eligible");
  });
  test("pay is what the role pays, not what the company raised", () => {
    const cases: [string, string][] = [
      ["We automate how over $275B in spend flows. The monthly rate for this internship is $12,500 + a housing stipend.", "$12,500 per month"], ["Internship\n$55—$55 USD", "$55 per hour"], ["US Hourly Range\n$42—$60 USD", "$42 to $60 per hour"],
      ["Valued at $30 billion. $18,750 Stipend (per month) / $225,000 annually", "$18,750 per month"], ["Housing subsidy of $1,250 per month for those nearby.", ""], ["We raised a $750 million Series D. $200 monthly laundry reimbursement.", ""], ["This is an hourly position with a pay rate of $60 per hour.", "$60 per hour"], ["Salary: $100k-$120k per year", "$100,000 to $120,000 per year"],
    ];
    for (const [text, pay] of cases) expect(payIn(text), text).toBe(pay);
  });
});

describe("best picks", () => {
  const many = () => Array.from({ length: 5 }, (_, n) => ({ title: `Software Engineer Intern ${"ABCDE"[n]}`, organization: "Ramp", location: "San Francisco, CA", description: "Open to first-years. Housing stipend." }));
  test("a few per company, nothing out of reach, and everything else still there", async () => {
    const { ctx, load } = await setup(); load(...many(), { title: "Research Scientist Intern", organization: "Meta" }, { title: "Clerical Intern", organization: "Nobody Inc" });
    const picks = discoverList(ctx, { view: "picks" }); expect(picks.items.map((m) => m.organization)).toEqual(["Ramp", "Ramp", "Ramp"]); expect(picks.total).toBe(3); expect(picks.items.at(-1)!.more).toBe(2);
    const every = discoverList(ctx, { limit: 50 }); expect(every.total).toBe(7); expect(every.items.find((m) => m.organization === "Meta")!.weak).toMatch(/PhD/);
    expect(discoverList(ctx, { q: "clerical" }).total).toBe(1);
  });
  test("the line-up puts near deadlines on your list first and leaves out what isn't open", async () => {
    const { ctx, api, load, add } = await setup(); load(...many());
    const soon = await add("Lab Program at Lakemont", { availability: "open" }); await api.post(`/api/opportunities/${soon}/events`, { type: "deadline", date: "2027-01-14", confirmed: true });
    await add("Later Program at Hartwell", { availability: "upcoming" }); await add("Camp Counselor at Pine Camp", { availability: "open" });
    const q = worthApplying(ctx, 25, true); expect(q.map((m) => m.organization)).toEqual(["Lakemont", "Ramp", "Ramp"]); expect(q[1]!.about).toContain("Housing stipend");
  });
});

describe("the deadline on something you've saved", () => {
  const dated = async (...dates: object[]) => {
    const m = await setup(), id = await m.add("Lab Program at Lakemont", { availability: "open" }); await m.bulk("status", [id], { status: "interested" }); for (const d of dates) await m.api.post(`/api/opportunities/${id}/events`, d);
    return { ...m, id, match: () => worthApplying(m.ctx, 25, true).find((x) => x.id === id), item: () => m.api.get(`/api/opportunities/${id}`) };
  };
  test("counts even when another date comes first", async () => {
    const { match } = await dated({ type: "recommendation", date: "2027-01-14" }, { type: "deadline", date: "2027-01-25", confirmed: false });
    expect(match()!.deadline).toEqual({ date: "2027-01-25", confirmed: false }); expect(match()!.checks).toContain("Deadline isn't confirmed"); expect(match()!.checks).not.toContain("No deadline recorded");
  });
  test("still brings it to the top of the line-up, and to Home three weeks ahead", async () => {
    const { ctx, api, id, add, bulk } = await dated({ type: "recommendation", date: "2027-01-14" }, { type: "deadline", date: "2027-01-25" }), other = await add("Math Program at Hartwell", { availability: "open" }); await bulk("status", [other], { status: "interested" });
    await api.post(`/api/opportunities/${other}/events`, { type: "deadline", date: "2027-01-29" });
    expect(worthApplying(ctx, 25, true).map((m) => m.organization)).toEqual(["Lakemont", "Hartwell"]); const todo = async () => (await api.get("/api/home")).nextUp.map((i: any) => i.id); expect(await todo()).toContain(id);
    const early = await add("Topology Program at Ostrava", { availability: "open" }); await bulk("status", [early], { status: "interested" }); await api.post(`/api/opportunities/${early}/events`, { type: "deadline", date: "2027-02-02" }); expect(await todo()).not.toContain(early); // 22 days away
  });
  test("known only by its month, it isn't over until the month is, and no day is made up", async () => {
    const { ctx, clock, id, api, bulk, match, item } = await dated({ type: "deadline", date: "2027-01-01", precision: "month", confirmed: true }), home = () => worthApplying(ctx).map((m) => m.id);
    expect(await item()).toMatchObject({ weak: "", lane: "apply" }); expect(match()).toMatchObject({ deadline: { date: "2027-01-01", confirmed: true, precision: "month" }, state: "check_first" }); expect(match()!.checks).toContain("Only the month of the deadline is known"); expect(home()).toContain(id);
    await api.patch(`/api/opportunities/${id}`, { availability: "unknown" }); expect((await item()).lane).toBe("apply");
    const file = String((await api.call("GET", "/api/export/opportunities.csv")).json), window = async () => (await api.get("/api/opportunities?groupBy=deadline&per=50")).groups.find((g: any) => g.items.length).label; expect.soft(file).toContain(",2027-01,"); expect.soft(await window()).toBe("Next 30 days");
    const fresh = await setup(), tables = [{ name: "list", rows: parseCsv(file) }]; commit(fresh.ctx, storeImport(fresh.ctx, "list.csv", tables).id, tables.map(guessMapping), {}); expect(all(fresh.db, "SELECT type, date, precision FROM events")).toEqual([{ type: "deadline", date: "2027-01-01", precision: "month" }]);
    clock.now = new Date("2027-01-31T15:00:00Z"); expect.soft(await window()).toBe("Next 7 days"); expect((await item()).weak).toBe(""); expect(match()).toBeDefined();
    clock.now = new Date("2027-02-01T15:00:00Z"); expect((await item()).weak).toBe("The deadline has passed"); expect(match()).toBeUndefined();
    await bulk("priority", [id], { priority: "starred" }); await api.patch(`/api/opportunities/${id}`, { availability: "open" }); expect(await item()).toMatchObject({ weak: "", lane: "apply" }); expect(match()).toBeUndefined();
  });
});

describe("what's probably not worth it on your own list", () => {
  test("gets a reason, and starring or planning to apply always wins", async () => {
    const { api, add, bulk, lanes } = await setup();
    const camp = await add("Camp Counselor at Pine Camp", { availability: "open" }), webinar = await add("Insight Webinar at Acme", { availability: "open", compensation: "Free (virtual)" });
    await add("Freshman Summit at Goldman Sachs", { availability: "open", compensation: "Free", audience: "under" }); await add("Data Intern at Northwind", { availability: "open", compensation: "$40 per hour" });
    const bare = (await api.post("/api/quick-add", { text: "Some Program" })).id;
    let l = await lanes(); expect(l.skip.sort()).toEqual(["Camp Counselor", "Insight Webinar", "Some Program"]); expect(l.apply.sort()).toEqual(["Data Intern", "Freshman Summit"]);
    expect((await Promise.all([camp, webinar, bare].map((id) => api.get(`/api/opportunities/${id}`)))).map((o) => o.weak)).toEqual(["Camp or teaching job", "Online and unpaid", "No link or details saved"]);
    await bulk("priority", [camp], { priority: "starred" }); await bulk("status", [webinar], { status: "planning" });
    l = await lanes(); expect(l.skip).toEqual(["Some Program"]);
  });
  test("nothing you've applied to or started is ever called weak", async () => {
    const { add, bulk, lanes, db } = await setup(), a = await add("Camp Counselor at Pine Camp"), b = await add("Camp Counselor at Lake Camp"); await bulk("status", [a], { status: "applied", appliedOn: today }); await bulk("status", [b], { status: "applying" });
    expect(await lanes()).toEqual({ doing: ["Camp Counselor"], waiting: ["Camp Counselor"] }); expect(all(db, "SELECT 1 FROM opportunities")).toHaveLength(2);
  });
});
