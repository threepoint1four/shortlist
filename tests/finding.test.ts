import { beforeEach, describe, expect, test } from "vitest";
import { one, run } from "../server/db.ts";
import { actOnDiscovery, discoverList, ingest, rescore } from "../server/discovery.ts";
import { createOpp } from "../server/opps.ts";
import type { RawItem } from "../server/sources/index.ts";
import { makeCtx } from "./helpers.ts";

let m: ReturnType<typeof makeCtx>, seq = 0;
const load = (items: Partial<RawItem>[]) => { ingest(m.ctx, one(m.ctx.db, "SELECT * FROM sources WHERE id='s1'")!, items.map((i) => ({ externalId: `x${++seq}`, title: "Data Intern", organization: "Acme", url: `https://jobs.example.com/${seq}`, category: "software", type: "role", season: "Summer 2027", availability: "open", ...i }) as RawItem), false); rescore(m.ctx); };
const list = (q = {}) => discoverList(m.ctx, { view: "all", limit: 100, ...q }), orgs = (q = {}) => list(q).items.map((x) => x.organization).sort();
beforeEach(() => { m = makeCtx(); run(m.ctx.db, "INSERT INTO sources (id, kind, label, config, enabled, created_at) VALUES ('s1','simplify','Test list','{}',1,'2027-01-01')"); });

describe("searching Discover also searches your list", () => {
  test("shows what you've saved and applied to, and where each stands", () => {
    load([{ organization: "Tesla", title: "Cell Data Intern" }, { organization: "Tesla", title: "Fleet Data Intern" }, { organization: "Ramp" }]);
    createOpp(m.ctx, { title: "Autopilot Intern", organization: "Tesla", status: "applied", appliedOn: "2027-01-05" }); createOpp(m.ctx, { title: "Battery Intern", organization: "Tesla", status: "rejected" }); actOnDiscovery(m.ctx, one(m.ctx.db, "SELECT id FROM discoveries WHERE title='Cell Data Intern'")!.id, "shortlist");
    const r = list({ q: "tesla" }); expect(r.items.map((x) => x.title)).toEqual(["Fleet Data Intern"]); expect(r.mine!.total).toBe(3);
    expect(Object.fromEntries(r.mine!.items.map((x) => [x.title, [x.mark, x.label, x.appliedOn]]))).toEqual({ "Autopilot Intern": ["applied", "Applied", "2027-01-05"], "Cell Data Intern": ["saved", "Saved", null], "Battery Intern": ["done", "Rejected", null] });
    expect(list().mine).toBeUndefined();
  });
  test("words in any order find listings too, and symbols are taken literally", () => {
    load([{ organization: "Palantir", title: "Software Engineer Intern" }]); expect(orgs({ q: "palantir software" })).toEqual(["Palantir"]); expect(orgs({ q: "software palantir" })).toEqual(["Palantir"]); expect(orgs({ q: "%" })).toEqual([]);
  });
  test("deleted items aren't shown as yours", () => { const x = createOpp(m.ctx, { title: "Autopilot Intern", organization: "Tesla" }); run(m.ctx.db, "UPDATE opportunities SET archived_at='2027-01-11' WHERE id=?", x); expect(list({ q: "tesla" }).mine!.total).toBe(0); });
});

describe("Closing soon and New since your last visit", () => {
  test("closing soon means a known deadline within three weeks, soonest first", () => {
    load([{ organization: "Later", deadline: "2027-03-20" }, { organization: "Third week", deadline: "2027-01-30" }, { organization: "Tomorrow", deadline: "2027-01-12" }, { organization: "Unknown" }]);
    expect(list({ soon: "1" }).items.map((x) => x.organization)).toEqual(["Tomorrow", "Third week"]); expect(list().soon).toBe(2);
  });
  test("new means found since you were last here", () => {
    m.clock.now = new Date("2027-01-08T12:00:00Z"); load([{ organization: "Old" }]); m.clock.now = new Date("2027-01-11T12:00:00Z"); load([{ organization: "Fresh" }]); m.clock.now = new Date("2027-01-11T18:00:00Z");
    const since = "2027-01-10T09:00:00.000Z"; expect(orgs({ since, fresh: "1" })).toEqual(["Fresh"]); expect(list({ since })).toMatchObject({ fresh: 1, since }); expect(list({ since }).items.filter((x) => x.isNew).map((x) => x.organization)).toEqual(["Fresh"]);
    expect(list({ since: "2027-01-11T15:00:00.000Z" }).fresh).toBe(0); expect(list({ since: "x' OR 1" }).since).toBe("2027-01-10T18:00:00.000Z"); // not a time, so the last day stands in
  });
  test("on the first day nothing is called new", () => { load([{ organization: "A" }, { organization: "B" }]); expect(list()).toMatchObject({ since: null, fresh: 0 }); expect(list().items.some((x) => x.isNew)).toBe(false); });
  test("a listing you just saved keeps its place under either filter", () => {
    load([{ organization: "Tomorrow", deadline: "2027-01-12" }, { organization: "Third week", deadline: "2027-01-30" }]); const x = one(m.ctx.db, "SELECT id FROM discoveries WHERE organization='Tomorrow'")!.id; actOnDiscovery(m.ctx, x, "shortlist");
    expect(list({ soon: "1", keep: x }).items.map((i) => [i.organization, i.mark])).toEqual([["Tomorrow", "saved"], ["Third week", undefined]]);
  });
});
