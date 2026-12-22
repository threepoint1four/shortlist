import { beforeEach, describe, expect, test } from "vitest";
import { all, one, run } from "../server/db.ts";
import { actOnDiscovery, checkWatched, discoverList, ingest, rescore } from "../server/discovery.ts";
import { undated } from "../server/later.ts";
import { listNotifications, runReminders } from "../server/notify.ts";
import { loadItems, undo } from "../server/opps.ts";
import { DEFAULTS, saveSettings } from "../server/settings.ts";
import { checkEligibility } from "../server/text.ts";
import type { RawItem } from "../server/sources/index.ts";
import type { Profile } from "../shared/model.ts";
import { makeCtx } from "./helpers.ts";

const FIRST: Profile = { ...DEFAULTS.profile, year: "first-year", graduation: "2030-05" }, DAY = "2027-01-11";
let m: ReturnType<typeof makeCtx>, seq = 0;
const source = () => one(m.ctx.db, "SELECT * FROM sources WHERE id='s1'")!;
const load = (items: Partial<RawItem>[], complete = false) => { ingest(m.ctx, source(), items.map((i) => ({ externalId: i.externalId ?? `x${++seq}`, title: "Software Engineer Intern", organization: "Palantir", url: `https://boards.greenhouse.io/acme/jobs/${900000 + ++seq}`, category: "software", type: "role", season: "Summer 2027", availability: "open", description: "You will build tools with Python.", ...i }) as RawItem), complete); rescore(m.ctx); };
const list = (q = {}) => discoverList(m.ctx, { view: "early", limit: 100, ...q }), id = (org: string) => one(m.ctx.db, "SELECT id FROM discoveries WHERE organization=? ORDER BY rowid DESC", org)!.id as string;
const WANTS = { description: "You will build tools with Python. Must be planning on graduating in 2028." };
beforeEach(() => { m = makeCtx(); run(m.ctx.db, "INSERT INTO sources (id, kind, label, config, enabled, created_at) VALUES ('s1','simplify','Test list','{}',1,'2027-01-01')"); saveSettings(m.ctx.db, { profile: FIRST }); });

describe("how many years until you'd fit", () => {
  const wait = (text: string, p = FIRST, degrees: string[] = []) => checkEligibility(`Software Engineer Intern. ${text}`, degrees, p, "", DAY).wait;
  test.each([
    ["Must be planning on graduating in 2028.", 2], ["You will graduate in fall 2027 or spring 2028 with a degree in CS", 2], ["Graduating between December 2026 and Summer 2028.", 2], ["Pursuing a Bachelor's degree and graduating by June 2028", 2],
    ["Rising senior or recent graduate in Computer Science or a related field;", 2], ["Five Rings LINK 2027 (Current sophomores (students in their second year of university))", 1], ["Please note we are unable to accept applications from first-year undergraduate students", 1],
  ])("%s", (text, years) => { expect(wait(text)).toBe(years); expect(wait(text, { ...FIRST, graduation: "" })).toBe(years); });
  test.each(["Currently pursuing a PhD in Computer Science.", "Must be graduating in 2028. Currently pursuing a Master's degree or PhD.", "Open to first-years.", "We build tools."])("not a matter of time: %s", (text) => expect(wait(text)).toBe(0));
  test("not giving your date doesn't count against a preferred one", () => { saveSettings(m.ctx.db, { profile: { ...DEFAULTS.profile } }); load([{ description: "Graduation: December 2027 is preferred." }]); expect(list({ view: "all" }).items[0]).toMatchObject({ weak: "" }); saveSettings(m.ctx.db, { profile: FIRST }); rescore(m.ctx); expect(list({ view: "all" }).items[0]).toMatchObject({ weak: "Prefers graduation December 2027" }); });
  test("a year's difference only counts once you've given your graduation date", () => { const t = "Students graduating between Fall 2028 and Summer 2029"; expect(wait(t)).toBe(1); expect(wait(t, { ...FIRST, graduation: "" })).toBe(0); }); // a first-year might finish early
  test("a graduation date they'd like is only something to check", () => { const e = checkEligibility("Data Intern. Pursuing a degree in Computer Science. Graduation: December 2027 is preferred.", [], FIRST, "", DAY); expect(e).toMatchObject({ state: "uncertain", checks: ["Prefers graduation December 2027"], wait: 0 }); expect(checkEligibility("Data Intern. Must graduate by June 2028. Python preferred.", [], FIRST, "", DAY).state).toBe("ineligible"); });
  test("a posting you've outgrown isn't something to wait for", () => { expect(wait("Open to freshmen only.", { ...FIRST, year: "junior", graduation: "2028-05" })).toBe(0); expect(wait("Graduating in 2030.", { ...FIRST, year: "junior", graduation: "2028-05" })).toBe(0); });
  test("a job site's stray degree tag means nothing", () => { expect(checkEligibility("Software Engineer Intern. Build tools.", ["Incomplete"], FIRST, "", DAY).state).toBe("uncertain"); });
});

test.each([["Software Engineer Intern - Summer 2027", "Software Engineer Intern"], ["LINK 2027: Software Development Intensive Program", "LINK: Software Development Intensive Program"], ["Developer Productivity Intern [Summer 2027]", "Developer Productivity Intern"], ["2027 Launchpad — Quant Trading Program, Chicago", "Launchpad — Quant Trading Program, Chicago"], ["Discovery — Capital Markets (2027)", "Discovery — Capital Markets"], ["Data Intern (Summer 2027) - NYC", "Data Intern - NYC"], ["Summer 2027", "Summer 2027"], ["Class of 2029 Program", "Class of 2029 Program"], ["Data Intern", "Data Intern"]])("this year's date comes off the name: %s", (a, b) => expect(undated(a)).toBe(b));

describe("the Too early list", () => {
  test("holds good roles you'll grow into, by year, and nothing else", () => {
    load([WANTS, { organization: "Five Rings", title: "LINK Software Program", description: "Current sophomores (students in their second year of university)" }, { organization: "Meta", description: "Currently pursuing a PhD in Computer Science." }, { organization: "Ramp" }, { organization: "Oldco", description: "Graduating seniors only. Graduating by May 2027." }]);
    const r = list(); expect(r.items.map((x) => [x.organization, x.early!.season])).toEqual([["Five Rings", "Summer 2028"], ["Palantir", "Summer 2029"]]); expect(r.items[1]!.early!.back).toBe("2028-08-01"); expect(r.items[1]!.reason).toContain("Asks for graduation 2028");
    expect(list({ view: "all" }).items.map((x) => x.organization)).toEqual(["Ramp"]); expect(list({ view: "all" }).early).toBe(2); expect(list({ view: "all", q: "palantir" }).early).toBe(1);
  });
  test("keeps them after the posting comes down", () => {
    load([{ ...WANTS, externalId: "p" }, { organization: "Ramp", externalId: "r" }], true); load([{ organization: "Ramp", externalId: "r" }], true); expect(one(m.ctx.db, "SELECT state FROM discoveries WHERE organization='Palantir'")!.state).toBe("gone"); expect(list().items).toMatchObject([{ organization: "Palantir", closed: true }]);
  });
  test("a long feed doesn't crowd them out", () => { load([...Array.from({ length: 320 }, (_, i) => ({ organization: `Company ${i}`, title: "Machine Learning Intern", category: "ai_ml" as const })), WANTS]); expect(list().items.map((x) => x.organization)).toEqual(["Palantir"]); });
  test("needs your class year", () => { saveSettings(m.ctx.db, { profile: { ...DEFAULTS.profile } }); load([WANTS]); expect(list().total).toBe(0); });
});

describe("being reminded the year you qualify", () => {
  const remind = () => { load([{ ...WANTS, externalId: "p", deadline: "2027-02-01" }]); return actOnDiscovery(m.ctx, id("Palantir"), "later") as { opportunityId: string; undoId: string }; };
  const item = (x: string) => loadItems(m.ctx, "id=?", [x])[0]!, notes = () => listNotifications(m.ctx).items as any[];
  test("goes on your list for the right summer, without this year's deadline", () => {
    const r = remind(), i = item(r.opportunityId); expect(i).toMatchObject({ status: "watching", season: "Summer 2029", availability: "upcoming", snoozedUntil: "2028-08-01", lane: "later", weak: "" });
    expect(all(m.ctx.db, "SELECT type, date FROM events WHERE opportunity_id=?", r.opportunityId)).toEqual([{ type: "target", date: "2028-08-01" }]); expect(list({ keep: id("Palantir") }).items[0]).toMatchObject({ mark: "later" }); expect(list().total).toBe(0);
    undo(m.ctx, r.undoId); expect(list().total).toBe(1); expect(one(m.ctx.db, "SELECT COUNT(*) n FROM opportunities")!.n).toBe(0);
  });
  test("the same role in another city isn't offered again, now or later", () => {
    const city = (externalId: string, location: string) => ({ ...WANTS, externalId, location }); load([city("a", "New York, NY"), city("b", "Seattle, WA")]); expect(list().total).toBe(1); const r = actOnDiscovery(m.ctx, list().items[0]!.id, "later") as { opportunityId: string; undoId: string }; expect(list().total).toBe(0); load([city("c", "Denver, CO")]); expect(list().total).toBe(0);
    run(m.ctx.db, "UPDATE opportunities SET archived_at='2027-01-11' WHERE id=?", r.opportunityId); rescore(m.ctx); expect(list().total).toBe(0); undo(m.ctx, r.undoId); expect(list().total).toBe(1);
  });
  test("this year's posting closing or changing doesn't touch it", async () => {
    const r = remind(); load([{ organization: "Ramp", externalId: "r" }], true); await checkWatched(m.ctx); rescore(m.ctx);
    expect(item(r.opportunityId)).toMatchObject({ availability: "upcoming", lane: "later", weak: "" }); expect(notes()).toEqual([]);
  });
  test("comes back that August, once, even if you open the app late", () => {
    const r = remind(); m.clock.now = new Date("2028-07-20T15:00:00Z"); runReminders(m.ctx); expect(notes().filter((n) => /too early/i.test(n.title))).toEqual([]);
    m.clock.now = new Date("2028-08-19T15:00:00Z"); runReminders(m.ctx); runReminders(m.ctx); expect(notes().filter((n) => /fit/i.test(n.title))).toHaveLength(1); expect(item(r.opportunityId)).toMatchObject({ lane: "apply", next: { text: "Look for the Summer 2029 posting" } });
  });
  test("the new posting takes its place the moment it appears", () => {
    const r = remind(); m.clock.now = new Date("2028-07-10T15:00:00Z"); saveSettings(m.ctx.db, { profile: { ...FIRST, year: "junior" } });
    load([{ externalId: "p29", season: "Summer 2029", description: "You will build tools. Must be planning on graduating in 2030.", url: "https://boards.greenhouse.io/acme/jobs/777777" }]);
    expect(one(m.ctx.db, "SELECT url, availability, snoozed_until, season FROM opportunities WHERE id=?", r.opportunityId)).toEqual({ url: "https://boards.greenhouse.io/acme/jobs/777777", availability: "open", snoozed_until: null, season: "Summer 2029" });
    expect(item(r.opportunityId)).toMatchObject({ lane: "apply", eligibilityState: "eligible" }); expect(notes().filter((n) => /is open again/i.test(n.title))).toHaveLength(1); expect(list({ view: "all" }).total).toBe(0);
  });
  test("a different posting this year isn't mistaken for it", () => { const r = remind(); load([{ externalId: "other", season: "", description: "You will build tools." }]); expect(item(r.opportunityId)).toMatchObject({ lane: "later", availability: "upcoming" }); });
  test("ones you never pressed anything on come back too", () => {
    load([{ ...WANTS, externalId: "p" }, { organization: "Ramp", externalId: "r" }], true); load([{ organization: "Ramp", externalId: "r" }], true); m.clock.now = new Date("2028-08-19T15:00:00Z"); saveSettings(m.ctx.db, { profile: { ...FIRST, year: "junior" } }); rescore(m.ctx); runReminders(m.ctx); runReminders(m.ctx);
    expect(notes()).toMatchObject([{ title: "A role you were too early for should fit you now", link: "/discover?view=early" }]); expect(list().items).toMatchObject([{ organization: "Palantir", closed: true, early: { season: "Summer 2029", now: true } }]);
    load([{ season: "Summer 2029", description: "Graduating in 2030." }]); expect(list().total).toBe(0); expect(list({ view: "all" }).items[0]).toMatchObject({ organization: "Palantir", eligibility: "eligible" }); // the new posting speaks for itself
  });
  test("August of a new school year asks you to update your class year, once", () => {
    runReminders(m.ctx); expect(notes()).toEqual([]); m.clock.now = new Date("2027-08-20T15:00:00Z"); runReminders(m.ctx); runReminders(m.ctx); expect(notes()).toMatchObject([{ title: "Are you a sophomore now?", link: "/settings/profile" }]);
  });
});
