import { beforeEach, describe, expect, test } from "vitest";
import { actOnDiscovery, discoverList, ingest } from "../server/discovery.ts";
import { one, run } from "../server/db.ts";
import { undo } from "../server/opps.ts";
import { DEFAULTS, saveSettings } from "../server/settings.ts";
import { makeCtx } from "./helpers.ts";
import type { RawItem } from "../server/sources/index.ts";

let ctx: ReturnType<typeof makeCtx>["ctx"], seq = 0;
const load = (items: Partial<RawItem>[]) => { run(ctx.db, "INSERT OR IGNORE INTO sources (id, kind, label, config, enabled, created_at) VALUES ('s1','simplify','Test list','{}',1,'2027-01-01')"); return ingest(ctx, one(ctx.db, "SELECT * FROM sources WHERE id='s1'")!, items.map((i) => ({ externalId: `x${++seq}`, title: "Intern", organization: "Acme", url: `https://jobs.example.com/${seq}`, category: "software", type: "role", season: "Summer 2027", ...i }) as RawItem), false); };
const list = (q = {}) => discoverList(ctx, { view: "all", limit: 100, ...q }), titles = (q = {}) => list(q).items.map((m) => m.title), id = (title: string) => one(ctx.db, "SELECT id FROM discoveries WHERE title=?", title)!.id as string;
beforeEach(() => { ({ ctx } = makeCtx()); });

describe("rows stay where they are while you work through Discover", () => {
  beforeEach(() => { load(Array.from({ length: 70 }, (_, i) => ({ title: `Software Engineer Intern ${String(i).padStart(2, "0")}`, organization: `Company ${i}` }))); });
  test("one request can return a long list", () => { expect(list({ limit: 60 }).items).toHaveLength(60); });
  test.each([["shortlist", "saved"], ["start", "started"], ["applied", "applied"]] as const)("%s marks the row and leaves it in place", (action, mark) => {
    const before = titles(), t = before[33]!, x = id(t);
    actOnDiscovery(ctx, x, action);
    const after = list({ keep: x });
    expect(after.items.map((m) => m.title)).toEqual(before); expect(after.items[33]).toMatchObject({ mark, opportunityId: expect.any(String) }); expect(after.items.filter((m) => m.mark)).toHaveLength(1);
    expect(after).toMatchObject({ total: 70, kept: 1 });
    expect(titles()).toEqual(before.filter((y) => y !== t)); // gone the next time you come here
  });
  test("removing one takes it away, and undo brings a saved one back unmarked", () => {
    const [a, b] = titles(), before = titles();
    actOnDiscovery(ctx, id(a!), "not_relevant"); expect(titles({ keep: id(a!) })).toEqual(before.slice(1));
    const r = actOnDiscovery(ctx, id(b!), "shortlist") as { undoId: string }; undo(ctx, r.undoId);
    const back = list({ keep: id(b!) }).items.find((m) => m.title === b)!; expect(back.mark).toBeFalsy(); expect(back.opportunityId).toBeNull();
  });
  test("kept rows still follow the filters, and made-up ids do nothing", () => {
    const t = titles()[3]!, x = id(t); actOnDiscovery(ctx, x, "shortlist");
    expect(titles({ keep: x, q: "nothing like this" })).toEqual([]); expect(titles({ keep: x, category: "quant" })).toEqual([]);
    expect(list({ keep: `nope,${"x".repeat(80)},' OR 1=1 --` }).total).toBe(69);
    run(ctx.db, "UPDATE opportunities SET archived_at='2027-01-11'"); expect(titles({ keep: x })).not.toContain(t); // deleted from your list since
  });
});

describe("the same job listed twice", () => {
  const twins = [{ title: "Data Engineering Intern", organization: "Tesla", url: "https://boards.greenhouse.io/tesla/jobs/1111111", location: "Palo Alto, CA" }, { title: "Data Engineering Intern", organization: "Tesla", url: "https://boards.greenhouse.io/tesla/jobs/2222222", location: "Austin, TX" }];
  test("Best picks shows it once, Everything shows both", () => {
    load([...twins, { title: "Machine Learning Intern", organization: "Tesla" }]); run(ctx.db, "UPDATE discoveries SET score=60, weak=''");
    expect(list({ view: "picks" }).items.filter((m) => m.title === "Data Engineering Intern")).toHaveLength(1); expect(list({ view: "picks" }).total).toBe(2); expect(titles()).toHaveLength(3);
  });
  test("applying to one says so on the other, and undo clears it", () => {
    load(twins); run(ctx.db, "UPDATE discoveries SET score=60, weak=''");
    const [a, b] = list().items, r = actOnDiscovery(ctx, a!.id, "applied") as { undoId: string };
    expect(list({ keep: a!.id }).items.find((m) => m.id === b!.id)!.similarTo).toMatchObject({ title: "Data Engineering Intern", mark: "applied" });
    expect(list({ view: "picks" }).total).toBe(0);
    undo(ctx, r.undoId); expect(list({ view: "picks" }).total).toBe(1); expect(list().items.every((m) => !m.similarTo?.mark)).toBe(true);
  });
});

test("a posting that couldn't be read says so, and graduate-preferred roles leave Best picks", () => {
  saveSettings(ctx.db, { profile: { ...DEFAULTS.profile, year: "first-year" } });
  load([{ title: "Software Engineer Intern", organization: "Uber" }, { title: "Compiler Engineer Intern", organization: "Samsung", description: "Pursuing Masters or PhD in Computer Science preferred.", degrees: ["Bachelor's", "Master's"] }]);
  expect(list().items.find((m) => m.organization === "Uber")!.checks.join()).toMatch(/couldn't be read/i);
  const r = one(ctx.db, "SELECT weak, eligibility FROM discoveries WHERE organization='Samsung'")!; expect(r).toMatchObject({ weak: "Prefers graduate students", eligibility: "uncertain" });
});
